import type { NormalizedBookMetadata } from "@/types";
import {
  extractYear,
  matchesQueriedIsbn,
  normalizeTextList,
  sanitizeCoverUrl,
} from "@/lib/metadata/normalize";
import { normalizeIsbn } from "@/services/isbnNormalizer";

export interface GoogleBooksFetchResult {
  found: boolean;
  metadata: NormalizedBookMetadata | null;
  rawPayload?: unknown;
  error?: string;
  rateLimited?: boolean;
}

interface GoogleVolumeItem {
  id?: string;
  volumeInfo?: {
    title?: string;
    subtitle?: string;
    authors?: string[];
    publisher?: string;
    publishedDate?: string;
    description?: string;
    pageCount?: number;
    categories?: string[];
    language?: string;
    imageLinks?: {
      thumbnail?: string;
      smallThumbnail?: string;
    };
    industryIdentifiers?: Array<{
      type?: string;
      identifier?: string;
    }>;
  };
}

async function fetchWithRetry(
  url: string,
  timeoutMs = 6000,
  maxRetries = 1
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
      if (response.status === 429 || response.status >= 500) {
        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
          continue;
        }
      }
      return response;
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Google Books request failed");
}

function mapGoogleVolumeToMetadata(
  item: GoogleVolumeItem,
  fallbackIsbn13?: string | null,
  fallbackIsbn10?: string | null
): NormalizedBookMetadata | null {
  const info = item.volumeInfo;
  if (!info?.title) return null;

  const identifiers = info.industryIdentifiers ?? [];
  const rawIsbn13 = identifiers.find((id) => id.type === "ISBN_13")?.identifier;
  const rawIsbn10 = identifiers.find((id) => id.type === "ISBN_10")?.identifier;

  const parsed13 = rawIsbn13 ? normalizeIsbn(rawIsbn13) : null;
  const parsed10 = rawIsbn10 ? normalizeIsbn(rawIsbn10) : null;

  const isbn13 =
    (parsed13?.isValid ? parsed13.isbn13 : null) ??
    (parsed10?.isValid ? parsed10.isbn13 : null) ??
    fallbackIsbn13 ??
    null;
  const isbn10 =
    (parsed10?.isValid ? parsed10.isbn10 : null) ??
    (parsed13?.isValid ? parsed13.isbn10 : null) ??
    fallbackIsbn10 ??
    null;

  const authors = normalizeTextList(info.authors);
  const categories = normalizeTextList(info.categories);
  const publisherYear = extractYear(info.publishedDate);
  const pageCount =
    typeof info.pageCount === "number" && info.pageCount > 0 ? info.pageCount : null;
  const coverUrl = sanitizeCoverUrl(
    info.imageLinks?.thumbnail ?? info.imageLinks?.smallThumbnail ?? null
  );

  const fieldSources: Record<string, "google_books"> = {
    title: "google_books",
  };
  if (info.subtitle) fieldSources.subtitle = "google_books";
  if (authors.length > 0) fieldSources.authors = "google_books";
  if (info.publisher) fieldSources.publisher_name = "google_books";
  if (publisherYear) fieldSources.publisher_year = "google_books";
  if (pageCount) fieldSources.page_count = "google_books";
  if (categories.length > 0) {
    fieldSources.subjects = "google_books";
    fieldSources.keywords = "google_books";
  }
  if (coverUrl) fieldSources.cover_url = "google_books";

  return {
    isbn_13: isbn13,
    isbn_10: isbn10,
    title: info.title.trim(),
    subtitle: info.subtitle?.trim() || null,
    authors,
    page_count: pageCount,
    edition: null,
    volume: null,
    publisher_name: info.publisher?.trim() || null,
    publisher_year: publisherYear,
    publisher_place: null,
    subjects: categories,
    keywords: categories,
    description: info.description?.trim() || null,
    language: info.language?.trim() || null,
    cover_url: coverUrl,
    metadata_source: "google_books",
    field_sources: fieldSources,
    conflicts: [],
  };
}

/**
 * Fetches verified edition metadata from Google Books API by ISBN-13 / ISBN-10.
 * Server-side only; optionally attaches GOOGLE_BOOKS_API_KEY if present.
 */
export async function lookupGoogleBooksByIsbn(
  isbn13: string,
  isbn10: string | null = null
): Promise<GoogleBooksFetchResult> {
  const apiKey = process.env.GOOGLE_BOOKS_API_KEY?.trim();
  const queries = isbn10 ? [isbn13, isbn10] : [isbn13];

  for (const queryIsbn of queries) {
    const url = new URL("https://www.googleapis.com/books/v1/volumes");
    url.searchParams.set("q", `isbn:${queryIsbn}`);
    url.searchParams.set("maxResults", "5");
    if (apiKey) {
      url.searchParams.set("key", apiKey);
    }

    try {
      const response = await fetchWithRetry(url.toString());
      if (response.status === 429) {
        return {
          found: false,
          metadata: null,
          rateLimited: true,
          error: "Google Books API quota/rate limit exceeded.",
        };
      }
      if (response.status === 401 || response.status === 403) {
        return {
          found: false,
          metadata: null,
          error: "Google Books API key authentication failed or quota exceeded.",
        };
      }
      if (!response.ok) {
        return {
          found: false,
          metadata: null,
          error: `Google Books API returned HTTP ${response.status}`,
        };
      }

      const data = (await response.json()) as { items?: GoogleVolumeItem[] };
      const items = data.items ?? [];
      if (items.length === 0) continue;

      // Strict ISBN verification: only accept a volume whose industryIdentifiers match queried ISBN
      const exactMatch = items.find((item) => {
        const ids = (item.volumeInfo?.industryIdentifiers ?? []).map((x) => x.identifier);
        return matchesQueriedIsbn(isbn13, isbn10, ids);
      });

      if (!exactMatch) continue;

      const mapped = mapGoogleVolumeToMetadata(exactMatch, isbn13, isbn10);
      if (mapped) {
        return {
          found: true,
          metadata: mapped,
          rawPayload: exactMatch,
        };
      }
    } catch (err) {
      return {
        found: false,
        metadata: null,
        error: err instanceof Error ? err.message : "Network error calling Google Books API",
      };
    }
  }

  return { found: false, metadata: null };
}

/**
 * Searches Google Books by title or author when an ISBN barcode is not found.
 */
export async function searchGoogleBooks(
  query: string,
  searchType: "title" | "author" | "general" = "general"
): Promise<{ results: NormalizedBookMetadata[]; error?: string }> {
  const trimmed = query.trim();
  if (!trimmed) return { results: [] };

  const prefix =
    searchType === "title"
      ? `intitle:${trimmed}`
      : searchType === "author"
        ? `inauthor:${trimmed}`
        : trimmed;

  const url = new URL("https://www.googleapis.com/books/v1/volumes");
  url.searchParams.set("q", prefix);
  url.searchParams.set("maxResults", "10");

  const apiKey = process.env.GOOGLE_BOOKS_API_KEY?.trim();
  if (apiKey) {
    url.searchParams.set("key", apiKey);
  }

  try {
    const response = await fetchWithRetry(url.toString());
    if (!response.ok) {
      return {
        results: [],
        error:
          response.status === 429
            ? "Google Books API rate limit reached."
            : `Google Books search returned HTTP ${response.status}`,
      };
    }

    const data = (await response.json()) as { items?: GoogleVolumeItem[] };
    const mapped = (data.items ?? [])
      .map((item) => mapGoogleVolumeToMetadata(item))
      .filter((x): x is NormalizedBookMetadata => x !== null);

    return { results: mapped };
  } catch (err) {
    return {
      results: [],
      error: err instanceof Error ? err.message : "Google Books search failed",
    };
  }
}
