import type { NormalizedBookMetadata } from "@/types";
import {
  extractYear,
  matchesQueriedIsbn,
  normalizeTextList,
  sanitizeCoverUrl,
} from "@/lib/metadata/normalize";
import { normalizeIsbn } from "@/services/isbnNormalizer";

export interface OpenLibraryFetchResult {
  found: boolean;
  metadata: NormalizedBookMetadata | null;
  rawPayload?: unknown;
  error?: string;
  status: "found" | "not_found" | "quota_exceeded" | "network_error";
}

interface OpenLibraryDataEntry {
  title?: string;
  subtitle?: string;
  authors?: Array<{ name?: string }>;
  publishers?: Array<{ name?: string }>;
  publish_places?: Array<{ name?: string }>;
  publish_date?: string;
  number_of_pages?: number;
  subjects?: Array<{ name?: string }>;
  identifiers?: {
    isbn_10?: string[];
    isbn_13?: string[];
  };
  cover?: {
    large?: string;
    medium?: string;
    small?: string;
  };
}

interface OpenLibraryEditionJson {
  title?: string;
  subtitle?: string;
  edition_name?: string;
  publishers?: string[];
  publish_places?: string[];
  publish_date?: string;
  number_of_pages?: number;
  isbn_10?: string[];
  isbn_13?: string[];
  subjects?: string[];
  covers?: number[];
  authors?: Array<{ key?: string }>;
  works?: Array<{ key?: string }>;
}

interface OpenLibraryAuthorJson {
  name?: string;
  personal_name?: string;
}

interface OpenLibraryWorkJson {
  subjects?: string[];
  description?: string | { value?: string };
}

async function fetchJsonSafe<T>(url: string, timeoutMs = 6000): Promise<{
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}> {
  for (let attempt = 0; attempt <= 1; attempt++) {
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
      if (response.status === 429 || response.status >= 500) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
      }
      if (!response.ok) {
        return { ok: false, status: response.status };
      }
      const data = (await response.json()) as T;
      return { ok: true, status: response.status, data };
    } catch (err) {
      if (attempt === 1) {
        return {
          ok: false,
          status: 0,
          error: err instanceof Error ? err.message : "Open Library network error",
        };
      }
      await new Promise((r) => setTimeout(r, 350));
    }
  }
  return { ok: false, status: 0, error: "Open Library request failed" };
}

/**
 * Fetches verified edition metadata from Open Library Books Data API,
 * Edition ISBN endpoints (both ISBN-13 & ISBN-10), Author endpoints, and Work endpoints.
 */
export async function lookupOpenLibraryByIsbn(
  isbn13: string,
  isbn10: string | null = null
): Promise<OpenLibraryFetchResult> {
  const candidates = isbn10 ? [isbn13, isbn10] : [isbn13];
  const bibkeys = candidates.map((c) => `ISBN:${c}`).join(",");
  const booksApiUrl = `https://openlibrary.org/api/books?bibkeys=${encodeURIComponent(bibkeys)}&jscmd=data&format=json`;
  const edition13Url = `https://openlibrary.org/isbn/${encodeURIComponent(isbn13)}.json`;

  const [booksResp, edition13Resp, edition10Resp] = await Promise.all([
    fetchJsonSafe<Record<string, OpenLibraryDataEntry>>(booksApiUrl),
    fetchJsonSafe<OpenLibraryEditionJson>(edition13Url),
    isbn10
      ? fetchJsonSafe<OpenLibraryEditionJson>(
          `https://openlibrary.org/isbn/${encodeURIComponent(isbn10)}.json`
        )
      : Promise.resolve({ ok: false, status: 404 } as {
          ok: boolean;
          status: number;
          data?: OpenLibraryEditionJson;
          error?: string;
        }),
  ]);

  if (!booksResp.ok && !edition13Resp.ok && !edition10Resp.ok) {
    if (
      booksResp.status === 429 ||
      edition13Resp.status === 429 ||
      edition10Resp.status === 429
    ) {
      return {
        found: false,
        metadata: null,
        status: "quota_exceeded",
        error: "Open Library rate limit exceeded.",
      };
    }
    if (booksResp.error || edition13Resp.error) {
      return {
        found: false,
        metadata: null,
        status: "network_error",
        error: booksResp.error ?? edition13Resp.error,
      };
    }
    return { found: false, metadata: null, status: "not_found" };
  }

  let dataEntry: OpenLibraryDataEntry | undefined;
  if (booksResp.ok && booksResp.data) {
    for (const key of candidates.map((c) => `ISBN:${c}`)) {
      if (booksResp.data[key]) {
        dataEntry = booksResp.data[key];
        break;
      }
    }
  }

  const editionEntry =
    (edition13Resp.ok ? edition13Resp.data : undefined) ??
    (edition10Resp.ok ? edition10Resp.data : undefined);

  if (!dataEntry && !editionEntry) {
    return { found: false, metadata: null, status: "not_found" };
  }

  // Strict ISBN verification against returned identifiers
  const returnedIsbns = [
    ...(dataEntry?.identifiers?.isbn_13 ?? []),
    ...(dataEntry?.identifiers?.isbn_10 ?? []),
    ...(editionEntry?.isbn_13 ?? []),
    ...(editionEntry?.isbn_10 ?? []),
  ];

  if (returnedIsbns.length > 0 && !matchesQueriedIsbn(isbn13, isbn10, returnedIsbns)) {
    return { found: false, metadata: null, status: "not_found" };
  }

  const title = dataEntry?.title?.trim() || editionEntry?.title?.trim();
  if (!title) {
    return { found: false, metadata: null, status: "not_found" };
  }

  const subtitle = dataEntry?.subtitle?.trim() || editionEntry?.subtitle?.trim() || null;
  let authors = normalizeTextList(dataEntry?.authors?.map((a) => a.name));

  // Resolve author names via Open Library /authors/OL...A.json when edition endpoint has keys without names
  if (authors.length === 0 && editionEntry?.authors?.length) {
    const authorPromises = editionEntry.authors
      .slice(0, 5)
      .map((a) => a.key)
      .filter((k): k is string => Boolean(k && k.startsWith("/authors/")))
      .map((key) =>
        fetchJsonSafe<OpenLibraryAuthorJson>(`https://openlibrary.org${key}.json`, 4000)
      );
    const authorResps = await Promise.all(authorPromises);
    authors = normalizeTextList(
      authorResps.map((r) => (r.ok ? r.data?.name ?? r.data?.personal_name : undefined))
    );
  }

  let workSubjects: string[] = [];
  let workDescription: string | null = null;
  if (editionEntry?.works?.[0]?.key && editionEntry.works[0].key.startsWith("/works/")) {
    const workResp = await fetchJsonSafe<OpenLibraryWorkJson>(
      `https://openlibrary.org${editionEntry.works[0].key}.json`,
      4000
    );
    if (workResp.ok && workResp.data) {
      workSubjects = workResp.data.subjects ?? [];
      if (typeof workResp.data.description === "string") {
        workDescription = workResp.data.description;
      } else if (workResp.data.description?.value) {
        workDescription = workResp.data.description.value;
      }
    }
  }

  const publisherName =
    dataEntry?.publishers?.[0]?.name?.trim() || editionEntry?.publishers?.[0]?.trim() || null;
  const publisherPlace =
    dataEntry?.publish_places?.[0]?.name?.trim() || editionEntry?.publish_places?.[0]?.trim() || null;
  const publisherYear = extractYear(dataEntry?.publish_date ?? editionEntry?.publish_date);
  const rawPages = dataEntry?.number_of_pages ?? editionEntry?.number_of_pages ?? null;
  const pageCount = typeof rawPages === "number" && rawPages > 0 ? rawPages : null;
  const edition = editionEntry?.edition_name?.trim() || null;

  const subjects = normalizeTextList([
    ...(dataEntry?.subjects?.map((s) => s.name) ?? []),
    ...(editionEntry?.subjects ?? []),
    ...workSubjects.slice(0, 6),
  ]);

  let coverUrl = sanitizeCoverUrl(
    dataEntry?.cover?.large ?? dataEntry?.cover?.medium ?? dataEntry?.cover?.small ?? null
  );
  if (!coverUrl && editionEntry?.covers && editionEntry.covers.length > 0 && editionEntry.covers[0] > 0) {
    coverUrl = `https://covers.openlibrary.org/b/id/${editionEntry.covers[0]}-L.jpg`;
  }

  const fieldSources: Record<string, "open_library"> = {
    title: "open_library",
  };
  if (subtitle) fieldSources.subtitle = "open_library";
  if (authors.length > 0) fieldSources.authors = "open_library";
  if (publisherName) fieldSources.publisher_name = "open_library";
  if (publisherYear) fieldSources.publisher_year = "open_library";
  if (publisherPlace) fieldSources.publisher_place = "open_library";
  if (pageCount) fieldSources.page_count = "open_library";
  if (edition) fieldSources.edition = "open_library";
  if (subjects.length > 0) {
    fieldSources.subjects = "open_library";
    fieldSources.keywords = "open_library";
  }
  if (coverUrl) fieldSources.cover_url = "open_library";

  return {
    found: true,
    status: "found",
    rawPayload: { dataEntry, editionEntry },
    metadata: {
      isbn_13: isbn13,
      isbn_10: isbn10,
      title,
      subtitle,
      authors,
      page_count: pageCount,
      edition,
      volume: null,
      publisher_name: publisherName,
      publisher_year: publisherYear,
      publisher_place: publisherPlace,
      subjects,
      keywords: subjects,
      description: workDescription?.trim() || null,
      language: null,
      cover_url: coverUrl,
      metadata_source: "open_library",
      field_sources: fieldSources,
      conflicts: [],
    },
  };
}

/**
 * Searches Open Library by title, author, publisher, ISBN, edition, or general query.
 */
export async function searchOpenLibrary(
  query: string,
  searchType: "title" | "author" | "publisher" | "isbn" | "edition" | "general" = "general",
  filters?: { title?: string; author?: string; publisher?: string; edition?: string }
): Promise<{ results: NormalizedBookMetadata[]; error?: string }> {
  const trimmed = query.trim();
  const hasStructured = Boolean(filters?.title?.trim() || filters?.author?.trim());
  if (!trimmed && !hasStructured) return { results: [] };

  const url = new URL("https://openlibrary.org/search.json");
  if (hasStructured) {
    if (filters?.title?.trim()) url.searchParams.set("title", filters.title.trim());
    if (filters?.author?.trim()) url.searchParams.set("author", filters.author.trim());
    if (filters?.publisher?.trim()) url.searchParams.set("publisher", filters.publisher.trim());
  } else if (searchType === "title") {
    url.searchParams.set("title", trimmed);
  } else if (searchType === "author") {
    url.searchParams.set("author", trimmed);
  } else if (searchType === "publisher") {
    url.searchParams.set("publisher", trimmed);
  } else if (searchType === "isbn") {
    url.searchParams.set("isbn", trimmed.replace(/[^0-9Xx]/g, ""));
  } else {
    url.searchParams.set("q", trimmed);
  }
  url.searchParams.set("limit", "10");

  interface SearchDoc {
    title?: string;
    subtitle?: string;
    author_name?: string[];
    publisher?: string[];
    first_publish_year?: number;
    number_of_pages_median?: number;
    subject?: string[];
    isbn?: string[];
    cover_i?: number;
  }

  const resp = await fetchJsonSafe<{ docs?: SearchDoc[] }>(url.toString());
  if (!resp.ok || !resp.data) {
    return { results: [], error: resp.error };
  }

  const results: NormalizedBookMetadata[] = [];
  for (const doc of resp.data.docs ?? []) {
    if (!doc.title) continue;
    let isbn13: string | null = null;
    let isbn10: string | null = null;
    for (const raw of doc.isbn ?? []) {
      const norm = normalizeIsbn(raw);
      if (norm.isValid) {
        isbn13 = isbn13 ?? norm.isbn13;
        isbn10 = isbn10 ?? norm.isbn10;
        if (isbn13) break;
      }
    }

    const coverUrl =
      doc.cover_i && doc.cover_i > 0
        ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`
        : null;

    results.push({
      isbn_13: isbn13,
      isbn_10: isbn10,
      title: doc.title.trim(),
      subtitle: doc.subtitle?.trim() || null,
      authors: normalizeTextList(doc.author_name),
      page_count: doc.number_of_pages_median ?? null,
      edition: null,
      volume: null,
      publisher_name: doc.publisher?.[0]?.trim() || null,
      // Work-level search.json only carries first_publish_year across all editions;
      // keep edition year null until exact edition /isbn/{isbn}.json is verified.
      publisher_year: null,
      publisher_place: null,
      subjects: normalizeTextList(doc.subject?.slice(0, 6)),
      keywords: normalizeTextList(doc.subject?.slice(0, 6)),
      description: null,
      language: null,
      cover_url: coverUrl,
      metadata_source: "open_library",
      field_sources: { title: "open_library" },
      conflicts: [],
    });
  }

  return { results };
}
