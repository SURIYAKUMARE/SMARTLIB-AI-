import type { NormalizedBookMetadata } from "@/types";
import {
  extractYear,
  matchesQueriedIsbn,
  normalizeTextList,
  sanitizeCoverUrl,
} from "@/lib/metadata/normalize";
import { normalizeIsbn } from "@/services/isbnNormalizer";

export interface CatalogProviderResult {
  found: boolean;
  metadata: NormalizedBookMetadata | null;
  rawPayload?: unknown;
  error?: string;
  status: "found" | "not_found" | "quota_exceeded" | "network_error";
}

interface CrossrefAuthor {
  given?: string;
  family?: string;
  name?: string;
}

interface CrossrefWorkItem {
  title?: string[];
  subtitle?: string[];
  author?: CrossrefAuthor[];
  publisher?: string;
  "publisher-location"?: string;
  "published-print"?: { "date-parts"?: number[][] };
  "published-online"?: { "date-parts"?: number[][] };
  subject?: string[];
  ISBN?: string[];
  "edition-number"?: string;
  volume?: string;
  language?: string;
}

interface LocResultItem {
  title?: string;
  contributor?: string[];
  date?: string;
  subject?: string[];
  number_isbn?: string[];
  shelf_id?: string;
  image_url?: string[];
  item?: {
    call_number?: string[];
    created_published?: string[];
    subjects?: string[];
    title?: string;
  };
}

async function fetchCatalogJson<T>(url: string, timeoutMs = 6000): Promise<{
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}> {
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "SmartLibAI/1.0 (College Library Cataloging)",
      },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, status: res.status };
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : "Catalogue network error",
    };
  }
}

function mapCrossrefWork(
  work: CrossrefWorkItem,
  fallbackIsbn13?: string | null,
  fallbackIsbn10?: string | null
): NormalizedBookMetadata | null {
  const title = work.title?.[0]?.trim();
  if (!title) return null;

  let isbn13 = fallbackIsbn13 ?? null;
  let isbn10 = fallbackIsbn10 ?? null;
  for (const raw of work.ISBN ?? []) {
    const norm = normalizeIsbn(raw);
    if (norm.isValid) {
      isbn13 = isbn13 ?? norm.isbn13;
      isbn10 = isbn10 ?? norm.isbn10;
    }
  }

  const authors = normalizeTextList(
    (work.author ?? []).map((a) =>
      a.name ? a.name : [a.given, a.family].filter(Boolean).join(" ")
    )
  );
  const yearParts =
    work["published-print"]?.["date-parts"]?.[0] ??
    work["published-online"]?.["date-parts"]?.[0];
  const publisherYear = yearParts?.[0] ? String(yearParts[0]) : null;
  const subjects = normalizeTextList(work.subject);

  const fieldSources: Record<string, "crossref"> = { title: "crossref" };
  if (work.subtitle?.[0]) fieldSources.subtitle = "crossref";
  if (authors.length > 0) fieldSources.authors = "crossref";
  if (work.publisher) fieldSources.publisher_name = "crossref";
  if (publisherYear) fieldSources.publisher_year = "crossref";
  if (work["publisher-location"]) fieldSources.publisher_place = "crossref";
  if (work["edition-number"]) fieldSources.edition = "crossref";
  if (work.volume) fieldSources.volume = "crossref";
  if (subjects.length > 0) {
    fieldSources.subjects = "crossref";
    fieldSources.keywords = "crossref";
  }

  return {
    isbn_13: isbn13,
    isbn_10: isbn10,
    title,
    subtitle: work.subtitle?.[0]?.trim() || null,
    authors,
    page_count: null,
    edition: work["edition-number"]?.trim() || null,
    volume: work.volume?.trim() || null,
    publisher_name: work.publisher?.trim() || null,
    publisher_year: publisherYear,
    publisher_place: work["publisher-location"]?.trim() || null,
    subjects,
    keywords: subjects,
    description: null,
    language: work.language?.trim() || null,
    cover_url: null,
    metadata_source: "crossref",
    field_sources: fieldSources,
    conflicts: [],
  };
}

/**
 * Queries Crossref Books/Works API (major academic & technical publishers: IEEE, Springer, Wiley, Elsevier, etc.).
 */
export async function lookupCrossrefByIsbn(
  isbn13: string,
  isbn10: string | null = null
): Promise<CatalogProviderResult> {
  const url = `https://api.crossref.org/works?filter=isbn:${encodeURIComponent(isbn13)}&rows=5`;
  const resp = await fetchCatalogJson<{
    message?: { items?: CrossrefWorkItem[] };
  }>(url);

  if (!resp.ok) {
    if (resp.status === 429) {
      return {
        found: false,
        metadata: null,
        status: "quota_exceeded",
        error: "Crossref API rate limit exceeded.",
      };
    }
    if (resp.status === 0) {
      return {
        found: false,
        metadata: null,
        status: "network_error",
        error: resp.error,
      };
    }
    return { found: false, metadata: null, status: "not_found" };
  }

  const items = resp.data?.message?.items ?? [];
  const exact = items.find((w) => matchesQueriedIsbn(isbn13, isbn10, w.ISBN ?? []));
  if (!exact) return { found: false, metadata: null, status: "not_found" };

  const mapped = mapCrossrefWork(exact, isbn13, isbn10);
  if (!mapped) return { found: false, metadata: null, status: "not_found" };

  return {
    found: true,
    status: "found",
    metadata: mapped,
    rawPayload: exact,
  };
}

/**
 * Queries Library of Congress Books JSON catalogue API by ISBN.
 */
export async function lookupLibraryOfCongressByIsbn(
  isbn13: string,
  isbn10: string | null = null
): Promise<CatalogProviderResult> {
  const url = `https://www.loc.gov/books/?q=${encodeURIComponent(isbn13)}&fo=json`;
  const resp = await fetchCatalogJson<{ results?: LocResultItem[] }>(url);

  if (!resp.ok) {
    if (resp.status === 429) {
      return {
        found: false,
        metadata: null,
        status: "quota_exceeded",
        error: "Library of Congress API rate limit exceeded.",
      };
    }
    if (resp.status === 0) {
      return {
        found: false,
        metadata: null,
        status: "network_error",
        error: resp.error,
      };
    }
    return { found: false, metadata: null, status: "not_found" };
  }

  const results = resp.data?.results ?? [];
  const exact = results.find(
    (item) =>
      Array.isArray(item.number_isbn) &&
      matchesQueriedIsbn(isbn13, isbn10, item.number_isbn)
  );
  if (!exact) return { found: false, metadata: null, status: "not_found" };

  const rawTitle = (exact.item?.title ?? exact.title ?? "").trim().replace(/\s*\/\s*$/, "");
  if (!rawTitle) return { found: false, metadata: null, status: "not_found" };

  const authors = normalizeTextList(exact.contributor);
  const subjects = normalizeTextList(exact.item?.subjects ?? exact.subject);
  const publisherYear = extractYear(exact.date);
  const createdPub = exact.item?.created_published?.[0] ?? "";
  let publisherPlace: string | null = null;
  let publisherName: string | null = null;

  if (createdPub) {
    const colonMatch = createdPub.match(/^([^:]+):\s*([^,;]+)/);
    if (colonMatch) {
      publisherPlace = colonMatch[1].trim() || null;
      publisherName = colonMatch[2].trim() || null;
    }
  }

  const coverUrl = sanitizeCoverUrl(exact.image_url?.[0] ?? null);

  const fieldSources: Record<string, "library_of_congress"> = {
    title: "library_of_congress",
  };
  if (authors.length > 0) fieldSources.authors = "library_of_congress";
  if (publisherName) fieldSources.publisher_name = "library_of_congress";
  if (publisherYear) fieldSources.publisher_year = "library_of_congress";
  if (publisherPlace) fieldSources.publisher_place = "library_of_congress";
  if (subjects.length > 0) {
    fieldSources.subjects = "library_of_congress";
    fieldSources.keywords = "library_of_congress";
  }
  if (coverUrl) fieldSources.cover_url = "library_of_congress";

  return {
    found: true,
    status: "found",
    rawPayload: exact,
    metadata: {
      isbn_13: isbn13,
      isbn_10: isbn10,
      title: rawTitle,
      subtitle: null,
      authors,
      page_count: null,
      edition: null,
      volume: null,
      publisher_name: publisherName,
      publisher_year: publisherYear,
      publisher_place: publisherPlace,
      subjects,
      keywords: subjects,
      description: null,
      language: null,
      cover_url: coverUrl,
      metadata_source: "library_of_congress",
      field_sources: fieldSources,
      conflicts: [],
    },
  };
}

export async function searchCrossref(
  query: string,
  searchType: "title" | "author" | "publisher" | "isbn" | "edition" | "general" = "general"
): Promise<{ results: NormalizedBookMetadata[]; error?: string }> {
  const trimmed = query.trim();
  if (!trimmed) return { results: [] };

  const url = new URL("https://api.crossref.org/works");
  if (searchType === "isbn") {
    url.searchParams.set("filter", `isbn:${trimmed.replace(/[^0-9Xx]/g, "")}`);
  } else if (searchType === "title") {
    url.searchParams.set("query.title", trimmed);
    url.searchParams.set("filter", "type:book");
  } else if (searchType === "author") {
    url.searchParams.set("query.author", trimmed);
    url.searchParams.set("filter", "type:book");
  } else {
    url.searchParams.set("query", trimmed);
    url.searchParams.set("filter", "type:book");
  }
  url.searchParams.set("rows", "6");

  const resp = await fetchCatalogJson<{
    message?: { items?: CrossrefWorkItem[] };
  }>(url.toString());
  if (!resp.ok || !resp.data) {
    return { results: [], error: resp.error };
  }

  const results = (resp.data.message?.items ?? [])
    .map((item) => mapCrossrefWork(item))
    .filter((x): x is NormalizedBookMetadata => x !== null);

  return { results };
}
