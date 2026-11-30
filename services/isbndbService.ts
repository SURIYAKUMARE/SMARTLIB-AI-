import type { NormalizedBookMetadata, SourceReference } from "@/types";
import { extractYear, matchesQueriedIsbn, normalizeTextList } from "@/lib/metadata/normalize";
import { normalizeIsbn } from "@/services/isbnValidator";
import { sanitizeUntrustedText } from "@/services/metadataVerifier";

export interface IsbndbLookupResult {
  status: "found" | "partial_match" | "not_found" | "unavailable" | "api_error" | "skipped";
  metadata: NormalizedBookMetadata | null;
  sourceReferences: SourceReference[];
  error?: string;
}

interface IsbndbBookPayload {
  book?: {
    title?: string;
    title_long?: string;
    isbn?: string;
    isbn13?: string;
    publisher?: string;
    language?: string;
    date_published?: string;
    edition?: string;
    pages?: number;
    authors?: string[];
    subjects?: string[];
    image?: string;
    synopsis?: string;
    binding?: string;
  };
}

/**
 * Optional configurable ISBNdb REST API v2 adapter (`ISBNDB_API_KEY`, `ENABLE_ISBNDB=true`).
 * Gracefully reports `unavailable` or `skipped` when unconfigured so free discovery continues.
 */
export async function lookupIsbndbByIsbn(
  isbn13: string,
  isbn10: string | null = null,
  signal?: AbortSignal
): Promise<IsbndbLookupResult> {
  const apiKey = process.env.ISBNDB_API_KEY?.trim();
  const enabled = ["1", "true", "yes", "on"].includes(
    (process.env.ENABLE_ISBNDB ?? "false").trim().toLowerCase()
  );

  if (!enabled && !apiKey) {
    return { status: "skipped", metadata: null, sourceReferences: [], error: "ISBNdb disabled." };
  }
  if (!apiKey) {
    return {
      status: "unavailable",
      metadata: null,
      sourceReferences: [],
      error: "ISBNDB_API_KEY is not configured.",
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    if (signal) signal.addEventListener("abort", () => controller.abort(), { once: true });

    const res = await fetch(`https://api2.isbndb.com/book/${encodeURIComponent(isbn13)}`, {
      method: "GET",
      headers: {
        Authorization: apiKey,
        Accept: "application/json",
      },
      signal: controller.signal,
      cache: "no-store",
    });
    clearTimeout(timer);

    if (res.status === 404) {
      return { status: "not_found", metadata: null, sourceReferences: [] };
    }
    if (!res.ok) {
      return {
        status: "api_error",
        metadata: null,
        sourceReferences: [],
        error: `ISBNdb returned HTTP ${res.status}`,
      };
    }

    const body = (await res.json()) as IsbndbBookPayload;
    const b = body.book;
    if (!b?.title) {
      return { status: "not_found", metadata: null, sourceReferences: [] };
    }

    const returnedIsbns = [b.isbn13, b.isbn].filter((x): x is string => Boolean(x));
    if (returnedIsbns.length > 0 && !matchesQueriedIsbn(isbn13, isbn10, returnedIsbns)) {
      return { status: "not_found", metadata: null, sourceReferences: [] };
    }

    const norm = b.isbn13 ? normalizeIsbn(b.isbn13) : null;
    const cleanTitle = sanitizeUntrustedText(b.title, 350);
    if (!cleanTitle) return { status: "not_found", metadata: null, sourceReferences: [] };

    const authors = normalizeTextList(b.authors);
    const publisherName = sanitizeUntrustedText(b.publisher, 200);
    const publisherYear = extractYear(b.date_published);
    const edition = sanitizeUntrustedText(b.edition, 100);
    const subjects = normalizeTextList((b.subjects ?? []).slice(0, 6));
    const pageCount = typeof b.pages === "number" && b.pages > 0 ? b.pages : null;
    const sourceUrl = `https://isbndb.com/book/${encodeURIComponent(isbn13)}`;

    const fieldSources: Record<string, "isbndb"> = { title: "isbndb" };
    if (authors.length > 0) fieldSources.authors = "isbndb";
    if (publisherName) fieldSources.publisher_name = "isbndb";
    if (publisherYear) fieldSources.publisher_year = "isbndb";
    if (edition) fieldSources.edition = "isbndb";
    if (pageCount) fieldSources.page_count = "isbndb";
    if (subjects.length > 0) {
      fieldSources.subjects = "isbndb";
      fieldSources.keywords = "isbndb";
    }

    const sourceRef: SourceReference = {
      provider: "isbndb",
      label: "ISBNdb Book Database",
      url: sourceUrl,
      title: cleanTitle,
      retrievedAt: new Date().toISOString(),
    };

    const metadata: NormalizedBookMetadata = {
      isbn_13: norm?.isValid ? norm.isbn13 : isbn13,
      isbn_10: norm?.isValid ? norm.isbn10 : isbn10,
      title: cleanTitle,
      subtitle: null,
      authors,
      page_count: pageCount,
      edition,
      volume: null,
      publisher_name: publisherName,
      publisher_year: publisherYear,
      publisher_place: null,
      subjects,
      keywords: subjects,
      description: sanitizeUntrustedText(b.synopsis, 350),
      language: b.language ?? null,
      cover_url: b.image ?? null,
      metadata_source: "isbndb",
      field_sources: fieldSources,
      conflicts: [],
      sourceUrls: [sourceRef],
    };

    return {
      status: publisherName && pageCount ? "found" : "partial_match",
      metadata,
      sourceReferences: [sourceRef],
    };
  } catch (err) {
    return {
      status: "api_error",
      metadata: null,
      sourceReferences: [],
      error: err instanceof Error ? err.message : "ISBNdb request failed",
    };
  }
}
