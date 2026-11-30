import type { NormalizedBookMetadata } from "@/types";
import {
  extractYear,
  matchesQueriedIsbn,
  normalizeTextList,
  sanitizeCoverUrl,
} from "@/lib/metadata/normalize";
import { normalizeIsbn } from "@/services/isbnNormalizer";

export interface InternetArchiveFetchResult {
  found: boolean;
  metadata: NormalizedBookMetadata | null;
  rawPayload?: unknown;
  error?: string;
  status: "found" | "not_found" | "quota_exceeded" | "network_error";
}

interface ArchiveSearchDoc {
  identifier?: string;
  title?: string;
  creator?: string | string[];
  publisher?: string | string[];
  date?: string;
  subject?: string | string[];
  language?: string | string[];
  description?: string | string[];
  isbn?: string | string[];
}

interface ArchiveItemMetadataResponse {
  metadata?: {
    identifier?: string;
    title?: string;
    subtitle?: string;
    creator?: string | string[];
    publisher?: string | string[];
    date?: string;
    publish_place?: string | string[];
    edition?: string;
    volume?: string;
    isbn?: string | string[];
    subject?: string | string[];
    language?: string | string[];
    description?: string | string[];
    imagecount?: number | string;
    pages?: number | string;
  };
}

function toStringArray(val?: string | string[]): string[] {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

async function fetchArchiveJson<T>(url: string, timeoutMs = 6500): Promise<{
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}> {
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) {
      return { ok: false, status: res.status };
    }
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : "Internet Archive network error",
    };
  }
}

export async function lookupInternetArchiveByIsbn(
  isbn13: string,
  isbn10: string | null = null
): Promise<InternetArchiveFetchResult> {
  const isbnQuery = isbn10 ? `isbn:(${isbn13} OR ${isbn10})` : `isbn:${isbn13}`;
  const url = new URL("https://archive.org/advancedsearch.php");
  url.searchParams.set("q", `${isbnQuery} AND mediatype:texts`);
  for (const field of [
    "identifier",
    "title",
    "creator",
    "publisher",
    "date",
    "subject",
    "language",
    "description",
    "isbn",
  ]) {
    url.searchParams.append("fl[]", field);
  }
  url.searchParams.set("rows", "5");
  url.searchParams.set("output", "json");

  const searchRes = await fetchArchiveJson<{
    response?: { docs?: ArchiveSearchDoc[] };
  }>(url.toString());

  if (!searchRes.ok) {
    if (searchRes.status === 429) {
      return {
        found: false,
        metadata: null,
        status: "quota_exceeded",
        error: "Internet Archive rate limit exceeded.",
      };
    }
    if (searchRes.status === 0) {
      return {
        found: false,
        metadata: null,
        status: "network_error",
        error: searchRes.error ?? "Internet Archive network error",
      };
    }
    return { found: false, metadata: null, status: "not_found" };
  }

  const docs = searchRes.data?.response?.docs ?? [];
  const exactDoc = docs.find((doc) => {
    const isbns = toStringArray(doc.isbn);
    return isbns.length > 0 && matchesQueriedIsbn(isbn13, isbn10, isbns);
  });

  if (!exactDoc?.title || !exactDoc.identifier) {
    return { found: false, metadata: null, status: "not_found" };
  }

  // Fetch item metadata endpoint for richer edition/publisher/page details
  const detailRes = await fetchArchiveJson<ArchiveItemMetadataResponse>(
    `https://archive.org/metadata/${encodeURIComponent(exactDoc.identifier)}/metadata`,
    4500
  );
  const meta = detailRes.ok ? detailRes.data?.metadata : undefined;

  const title = (meta?.title ?? exactDoc.title).trim();
  const subtitle = meta?.subtitle?.trim() || null;
  const authors = normalizeTextList(toStringArray(meta?.creator ?? exactDoc.creator));
  const publisherName =
    toStringArray(meta?.publisher ?? exactDoc.publisher)[0]?.trim() || null;
  const publisherPlace = toStringArray(meta?.publish_place)[0]?.trim() || null;
  const publisherYear = extractYear(meta?.date ?? exactDoc.date);
  const edition = meta?.edition?.trim() || null;
  const volume = meta?.volume?.trim() || null;
  const rawPageNum = Number(meta?.pages ?? meta?.imagecount ?? 0);
  const pageCount = Number.isInteger(rawPageNum) && rawPageNum > 0 ? rawPageNum : null;
  const subjects = normalizeTextList(
    toStringArray(meta?.subject ?? exactDoc.subject).slice(0, 8)
  );
  const description = toStringArray(meta?.description ?? exactDoc.description)[0]?.trim() || null;
  const language = toStringArray(meta?.language ?? exactDoc.language)[0]?.trim() || null;
  const coverUrl = sanitizeCoverUrl(
    `https://archive.org/services/img/${encodeURIComponent(exactDoc.identifier)}`
  );

  const fieldSources: Record<string, "internet_archive"> = {
    title: "internet_archive",
  };
  if (subtitle) fieldSources.subtitle = "internet_archive";
  if (authors.length > 0) fieldSources.authors = "internet_archive";
  if (publisherName) fieldSources.publisher_name = "internet_archive";
  if (publisherYear) fieldSources.publisher_year = "internet_archive";
  if (publisherPlace) fieldSources.publisher_place = "internet_archive";
  if (edition) fieldSources.edition = "internet_archive";
  if (volume) fieldSources.volume = "internet_archive";
  if (pageCount) fieldSources.page_count = "internet_archive";
  if (subjects.length > 0) {
    fieldSources.subjects = "internet_archive";
    fieldSources.keywords = "internet_archive";
  }
  if (coverUrl) fieldSources.cover_url = "internet_archive";

  return {
    found: true,
    status: "found",
    rawPayload: { exactDoc, meta },
    metadata: {
      isbn_13: isbn13,
      isbn_10: isbn10,
      title,
      subtitle,
      authors,
      page_count: pageCount,
      edition,
      volume,
      publisher_name: publisherName,
      publisher_year: publisherYear,
      publisher_place: publisherPlace,
      subjects,
      keywords: subjects,
      description,
      language,
      cover_url: coverUrl,
      metadata_source: "internet_archive",
      field_sources: fieldSources,
      conflicts: [],
    },
  };
}

export async function searchInternetArchive(
  query: string,
  searchType: "title" | "author" | "publisher" | "isbn" | "edition" | "general" = "general"
): Promise<{ results: NormalizedBookMetadata[]; error?: string }> {
  const trimmed = query.trim();
  if (!trimmed) return { results: [] };

  const escaped = trimmed.replace(/"/g, "");
  let q = `(${escaped}) AND mediatype:texts`;
  if (searchType === "title") q = `title:("${escaped}") AND mediatype:texts`;
  else if (searchType === "author") q = `creator:("${escaped}") AND mediatype:texts`;
  else if (searchType === "publisher") q = `publisher:("${escaped}") AND mediatype:texts`;
  else if (searchType === "isbn") q = `isbn:${escaped.replace(/[^0-9Xx]/g, "")} AND mediatype:texts`;

  const url = new URL("https://archive.org/advancedsearch.php");
  url.searchParams.set("q", q);
  for (const field of ["identifier", "title", "creator", "publisher", "date", "subject", "isbn"]) {
    url.searchParams.append("fl[]", field);
  }
  url.searchParams.set("rows", "8");
  url.searchParams.set("output", "json");

  const res = await fetchArchiveJson<{ response?: { docs?: ArchiveSearchDoc[] } }>(url.toString());
  if (!res.ok || !res.data) {
    return { results: [], error: res.error };
  }

  const results: NormalizedBookMetadata[] = [];
  for (const doc of res.data.response?.docs ?? []) {
    if (!doc.title || !doc.identifier) continue;
    let isbn13: string | null = null;
    let isbn10: string | null = null;
    for (const raw of toStringArray(doc.isbn)) {
      const norm = normalizeIsbn(raw);
      if (norm.isValid) {
        isbn13 = isbn13 ?? norm.isbn13;
        isbn10 = isbn10 ?? norm.isbn10;
        if (isbn13) break;
      }
    }

    results.push({
      isbn_13: isbn13,
      isbn_10: isbn10,
      title: doc.title.trim(),
      subtitle: null,
      authors: normalizeTextList(toStringArray(doc.creator)),
      page_count: null,
      edition: null,
      volume: null,
      publisher_name: toStringArray(doc.publisher)[0]?.trim() || null,
      publisher_year: extractYear(doc.date),
      publisher_place: null,
      subjects: normalizeTextList(toStringArray(doc.subject).slice(0, 6)),
      keywords: normalizeTextList(toStringArray(doc.subject).slice(0, 6)),
      description: null,
      language: null,
      cover_url: sanitizeCoverUrl(
        `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`
      ),
      metadata_source: "internet_archive",
      field_sources: { title: "internet_archive" },
      conflicts: [],
    });
  }

  return { results };
}
