import type { NormalizedBookMetadata, SourceReference } from "@/types";
import { extractYear, matchesQueriedIsbn, normalizeTextList } from "@/lib/metadata/normalize";
import { sanitizeUntrustedText } from "@/services/metadataVerifier";

export interface WorldCatLookupResult {
  status: "found" | "partial_match" | "not_found" | "unavailable" | "api_error" | "skipped";
  metadata: NormalizedBookMetadata | null;
  sourceReferences: SourceReference[];
  error?: string;
}

interface WorldCatBibRecord {
  title?: string;
  creator?: string;
  publisher?: string;
  date?: string;
  isbn?: string[];
  edition?: string;
  language?: string;
  oclcNumber?: string;
  subjects?: string[];
}

/**
 * Optional configurable OCLC WorldCat Metadata/Search API adapter (`WORLDCAT_API_KEY`).
 * Uses authorized OCLC Metadata/Discovery endpoint when configured and reports `unavailable`
 * cleanly when no OCLC token/WSKey is provided.
 */
export async function lookupWorldCatByIsbn(
  isbn13: string,
  isbn10: string | null = null,
  signal?: AbortSignal
): Promise<WorldCatLookupResult> {
  const enabled = !["0", "false", "no"].includes(
    (process.env.ENABLE_WORLDCAT ?? "true").trim().toLowerCase()
  );
  const apiKey = process.env.WORLDCAT_API_KEY?.trim();

  if (!enabled) {
    return { status: "skipped", metadata: null, sourceReferences: [], error: "WorldCat disabled." };
  }
  if (!apiKey) {
    return {
      status: "unavailable",
      metadata: null,
      sourceReferences: [],
      error: "WORLDCAT_API_KEY is not configured.",
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    if (signal) signal.addEventListener("abort", () => controller.abort(), { once: true });

    const url = `https://americas.discovery.api.oclc.org/worldcat/search/v2/bibs?q=bn:${encodeURIComponent(
      isbn13
    )}&limit=3`;
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      signal: controller.signal,
      cache: "no-store",
    });
    clearTimeout(timer);

    if (res.status === 401 || res.status === 403 || res.status === 429) {
      return {
        status: "api_error",
        metadata: null,
        sourceReferences: [],
        error: `WorldCat returned HTTP ${res.status}`,
      };
    }
    if (!res.ok) {
      return { status: "not_found", metadata: null, sourceReferences: [] };
    }

    const body = (await res.json()) as {
      bibRecords?: Array<{
        identifier?: { oclcNumber?: string; isbns?: string[] };
        title?: { mainTitles?: Array<{ text?: string }> };
        contributor?: { creators?: Array<{ firstName?: { text?: string }; secondName?: { text?: string } }> };
        publisher?: { publisherName?: { text?: string }; publicationPlace?: string };
        date?: { publicationDate?: string };
        edition?: { statement?: string };
        subjects?: Array<{ subjectName?: { text?: string } }>;
      }>;
    };

    const rec = body.bibRecords?.[0];
    if (!rec) return { status: "not_found", metadata: null, sourceReferences: [] };

    const isbns = rec.identifier?.isbns ?? [];
    if (isbns.length > 0 && !matchesQueriedIsbn(isbn13, isbn10, isbns)) {
      return { status: "not_found", metadata: null, sourceReferences: [] };
    }

    const mapped: WorldCatBibRecord = {
      title: rec.title?.mainTitles?.[0]?.text,
      creator: rec.contributor?.creators
        ?.map((c) => `${c.firstName?.text ?? ""} ${c.secondName?.text ?? ""}`.trim())
        .filter(Boolean)
        .join(", "),
      publisher: rec.publisher?.publisherName?.text,
      date: rec.date?.publicationDate,
      edition: rec.edition?.statement,
      oclcNumber: rec.identifier?.oclcNumber,
      subjects: rec.subjects?.map((s) => s.subjectName?.text ?? "").filter(Boolean),
    };

    const cleanTitle = sanitizeUntrustedText(mapped.title, 350);
    if (!cleanTitle) return { status: "not_found", metadata: null, sourceReferences: [] };

    const authors = normalizeTextList(mapped.creator ? mapped.creator.split(",") : []);
    const publisherName = sanitizeUntrustedText(mapped.publisher, 200);
    const publisherPlace = sanitizeUntrustedText(rec.publisher?.publicationPlace, 120);
    const publisherYear = extractYear(mapped.date);
    const edition = sanitizeUntrustedText(mapped.edition, 100);
    const subjects = normalizeTextList(mapped.subjects);
    const sourceUrl = mapped.oclcNumber
      ? `https://www.worldcat.org/oclc/${encodeURIComponent(mapped.oclcNumber)}`
      : `https://www.worldcat.org/isbn/${encodeURIComponent(isbn13)}`;

    const fieldSources: Record<string, "worldcat"> = { title: "worldcat" };
    if (authors.length > 0) fieldSources.authors = "worldcat";
    if (publisherName) fieldSources.publisher_name = "worldcat";
    if (publisherPlace) fieldSources.publisher_place = "worldcat";
    if (publisherYear) fieldSources.publisher_year = "worldcat";
    if (edition) fieldSources.edition = "worldcat";
    if (subjects.length > 0) {
      fieldSources.subjects = "worldcat";
      fieldSources.keywords = "worldcat";
    }

    const ref: SourceReference = {
      provider: "worldcat",
      label: "OCLC WorldCat",
      url: sourceUrl,
      title: cleanTitle,
      retrievedAt: new Date().toISOString(),
    };

    return {
      status: publisherName && publisherYear ? "found" : "partial_match",
      metadata: {
        isbn_13: isbn13,
        isbn_10: isbn10,
        title: cleanTitle,
        subtitle: null,
        authors,
        page_count: null,
        edition,
        volume: null,
        publisher_name: publisherName,
        publisher_year: publisherYear,
        publisher_place: publisherPlace,
        subjects,
        keywords: subjects,
        description: null,
        language: null,
        cover_url: null,
        metadata_source: "worldcat",
        field_sources: fieldSources,
        conflicts: [],
        sourceUrls: [ref],
      },
      sourceReferences: [ref],
    };
  } catch (err) {
    return {
      status: "api_error",
      metadata: null,
      sourceReferences: [],
      error: err instanceof Error ? err.message : "WorldCat lookup failed",
    };
  }
}
