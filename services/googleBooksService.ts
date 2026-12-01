import type { NormalizedBookMetadata, ProviderErrorCategory } from "@/types";
import { cleanEnvKey } from "@/lib/ai/config";
import { sanitizeAuthorCandidates } from "@/lib/metadata/fieldGuards";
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
  httpStatus?: number;
  errorCategory?: ProviderErrorCategory;
  status:
    | "found"
    | "not_found"
    | "invalid_request"
    | "auth_error"
    | "quota_exceeded"
    | "network_error"
    | "server_error";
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

  const publisherName = info.publisher?.trim() || null;
  const authors = sanitizeAuthorCandidates(info.authors ?? [], { publisherName }).authors;
  const categories = normalizeTextList(info.categories);
  const publisherYear = extractYear(info.publishedDate);
  const pageCount =
    typeof info.pageCount === "number" && info.pageCount > 0 ? info.pageCount : null;
  const coverUrl = sanitizeCoverUrl(
    info.imageLinks?.thumbnail ?? info.imageLinks?.smallThumbnail ?? null
  );

  // Extract explicit edition label only if clearly present in subtitle or title parenthetical
  let edition: string | null = null;
  const edFromSubtitle = (info.subtitle ?? "").match(
    /\b((?:\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth|revised)\s+edition)\b/i
  );
  const edFromTitleSuffix = info.title.match(
    /(?:\(|,\s*)((?:\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth|revised)\s+edition)\)?\s*$/i
  );
  if (edFromSubtitle?.[1]) {
    edition = edFromSubtitle[1].trim();
  } else if (edFromTitleSuffix?.[1]) {
    edition = edFromTitleSuffix[1].trim();
  }

  const fieldSources: Record<string, "google_books"> = {
    title: "google_books",
  };
  if (info.subtitle) fieldSources.subtitle = "google_books";
  if (authors.length > 0) fieldSources.authors = "google_books";
  if (publisherName) fieldSources.publisher_name = "google_books";
  if (publisherYear) fieldSources.publisher_year = "google_books";
  if (edition) fieldSources.edition = "google_books";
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
    edition,
    volume: null,
    publisher_name: publisherName,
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

interface GoogleApiErrorBody {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    errors?: Array<{ reason?: string; message?: string }>;
    details?: Array<{ reason?: string }>;
  };
}

function redactUrlSecrets(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.searchParams.has("key")) u.searchParams.set("key", "[REDACTED]");
    return u.toString();
  } catch {
    return rawUrl.replace(/key=[^&\s]+/gi, "key=[REDACTED]");
  }
}

async function classifyGoogleBooksHttpError(
  response: Response,
  requestUrl: string
): Promise<GoogleBooksFetchResult> {
  const httpStatus = response.status;
  let body: GoogleApiErrorBody | null = null;
  let rawText = "";
  try {
    rawText = await response.text();
    body = JSON.parse(rawText) as GoogleApiErrorBody;
  } catch {
    // Non-JSON error body
  }

  const googleMsg = body?.error?.message?.trim() || "";
  const reasonList = [
    ...(body?.error?.errors ?? []).map((e) => e.reason ?? ""),
    ...(body?.error?.details ?? []).map((d) => d.reason ?? ""),
    body?.error?.status ?? "",
  ].filter(Boolean);
  const reasonStr = reasonList.join(", ");

  // Safe server-side diagnostic log (API keys always stripped; omit routine 404 misses)
  if (httpStatus !== 404) {
    console.error(
      `[SmartLib][GoogleBooks] HTTP ${httpStatus} on ${redactUrlSecrets(requestUrl)} | reasons=${reasonStr || "none"} | msg=${googleMsg || rawText.slice(0, 180)}`
    );
  }

  const looksLikeBadKey =
    /API_KEY_INVALID|keyInvalid|API key not valid|invalid_argument/i.test(
      `${reasonStr} ${googleMsg}`
    ) || (httpStatus === 400 && /api\s*key/i.test(googleMsg));

  if (httpStatus === 400) {
    return {
      found: false,
      metadata: null,
      httpStatus,
      errorCategory: looksLikeBadKey ? "auth_error" : "invalid_request",
      status: looksLikeBadKey ? "auth_error" : "invalid_request",
      error: looksLikeBadKey
        ? `Google Books API key rejected (HTTP 400${googleMsg ? `: ${googleMsg}` : ""}). Check GOOGLE_BOOKS_API_KEY configuration.`
        : `Google Books API HTTP 400 (Invalid request or configuration)${googleMsg ? `: ${googleMsg}` : "."}`,
    };
  }

  if (httpStatus === 401) {
    return {
      found: false,
      metadata: null,
      httpStatus,
      errorCategory: "auth_error",
      status: "auth_error",
      error: `Google Books API HTTP 401 (Authentication failure)${googleMsg ? `: ${googleMsg}` : "."}`,
    };
  }

  if (httpStatus === 403) {
    const isQuota403 = /rateLimitExceeded|dailyLimitExceeded|userRateLimitExceeded|RESOURCE_EXHAUSTED/i.test(
      reasonStr
    );
    return {
      found: false,
      metadata: null,
      httpStatus,
      rateLimited: isQuota403,
      errorCategory: "permission_or_quota",
      status: isQuota403 ? "quota_exceeded" : "auth_error",
      error: `Google Books API HTTP 403 (Permission or quota issue)${googleMsg ? `: ${googleMsg}` : "."}`,
    };
  }

  if (httpStatus === 429) {
    return {
      found: false,
      metadata: null,
      httpStatus,
      rateLimited: true,
      errorCategory: "rate_limit",
      status: "quota_exceeded",
      error: `Google Books API HTTP 429 (quota/rate limit exceeded)${googleMsg ? `: ${googleMsg}` : "."}`,
    };
  }

  if (httpStatus >= 500) {
    return {
      found: false,
      metadata: null,
      httpStatus,
      errorCategory: "server_error",
      status: "server_error",
      error: `Google Books API HTTP ${httpStatus} (Provider server error)${googleMsg ? `: ${googleMsg}` : "."}`,
    };
  }

  return {
    found: false,
    metadata: null,
    httpStatus,
    errorCategory: "network_error",
    status: "network_error",
    error: `Google Books API returned HTTP ${httpStatus}${googleMsg ? `: ${googleMsg}` : ""}`,
  };
}

async function queryGoogleVolumes(
  queryValue: string,
  isbn13: string | null,
  isbn10: string | null,
  apiKey?: string,
  useIsbnPrefix = true
): Promise<GoogleBooksFetchResult> {
  const url = new URL("https://www.googleapis.com/books/v1/volumes");
  const cleanedQ = queryValue.replace(/[^0-9A-Za-zXx\-\s]/g, "").trim();
  url.searchParams.set("q", useIsbnPrefix ? `isbn:${cleanedQ}` : cleanedQ);
  url.searchParams.set("maxResults", "5");
  if (apiKey) {
    url.searchParams.set("key", apiKey);
  }

  try {
    const response = await fetchWithRetry(url.toString());
    if (!response.ok) {
      return await classifyGoogleBooksHttpError(response, url.toString());
    }

    const data = (await response.json()) as { items?: GoogleVolumeItem[] };
    const items = data.items ?? [];
    if (items.length === 0) {
      return { found: false, metadata: null, status: "not_found", httpStatus: 200 };
    }

    // Strict ISBN verification: accept exact queried ISBN when ISBN-13 is valid, or raw digit match
    const matchTarget13 = isbn13 ?? cleanedQ;
    const exactMatch = items.find((item) => {
      const ids = (item.volumeInfo?.industryIdentifiers ?? []).map((x) => x.identifier);
      if (ids.length === 0) return false;
      if (isbn13 && matchesQueriedIsbn(isbn13, isbn10, ids)) return true;
      const cleanedIds = ids
        .filter((x): x is string => Boolean(x))
        .map((x) => x.replace(/[^0-9Xx]/g, "").toUpperCase());
      return cleanedIds.includes(cleanedQ.replace(/[^0-9Xx]/g, "").toUpperCase());
    });

    if (!exactMatch) {
      return { found: false, metadata: null, status: "not_found", httpStatus: 200 };
    }

    const mapped = mapGoogleVolumeToMetadata(exactMatch, matchTarget13, isbn10);
    if (mapped) {
      return {
        found: true,
        metadata: mapped,
        rawPayload: exactMatch,
        status: "found",
        httpStatus: 200,
      };
    }
    return { found: false, metadata: null, status: "not_found", httpStatus: 200 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Network error calling Google Books API";
    console.error(`[SmartLib][GoogleBooks] Network exception: ${msg}`);
    return {
      found: false,
      metadata: null,
      errorCategory: "network_error",
      status: "network_error",
      error: msg,
    };
  }
}

/**
 * Fetches verified edition metadata from Google Books API by ISBN-13 / ISBN-10 / raw barcode.
 * Parses actual Google error JSON payloads, distinguishes HTTP 400/401/403/429/500 vs 0 results,
 * never leaks API keys in logs or client errors, and avoids masking key errors behind keyless 429s.
 */
export async function lookupGoogleBooksByIsbn(
  isbn13: string,
  isbn10: string | null = null,
  options: { rawFallbackDigits?: string | null } = {}
): Promise<GoogleBooksFetchResult> {
  const apiKey = cleanEnvKey(process.env.GOOGLE_BOOKS_API_KEY);
  const queries: Array<{ q: string; usePrefix: boolean; targetIsbn13: string | null }> = [];
  if (isbn13) {
    queries.push({ q: isbn13, usePrefix: true, targetIsbn13: isbn13 });
  }
  if (isbn10) {
    queries.push({ q: isbn10, usePrefix: true, targetIsbn13: isbn13 });
  }
  if (options.rawFallbackDigits) {
    const rawClean = options.rawFallbackDigits.replace(/[^0-9Xx]/g, "");
    if (rawClean && rawClean !== isbn13) {
      queries.push({ q: rawClean, usePrefix: true, targetIsbn13: null });
      queries.push({ q: rawClean, usePrefix: false, targetIsbn13: null });
    }
  }

  let lastWarning: GoogleBooksFetchResult | null = null;

  for (const item of queries) {
    const res = await queryGoogleVolumes(
      item.q,
      item.targetIsbn13,
      isbn10,
      apiKey || undefined,
      item.usePrefix
    );
    if (res.found) return res;

    // If configured key failed auth/config (e.g. HTTP 400/401/403), retry keyless once;
    // if keyless fails (including 429 keyless quota=0), preserve the original key error clearly!
    if ((res.status === "auth_error" || res.status === "invalid_request") && apiKey) {
      lastWarning = res;
      const keyless = await queryGoogleVolumes(
        item.q,
        item.targetIsbn13,
        isbn10,
        undefined,
        item.usePrefix
      );
      if (keyless.found) {
        return {
          ...keyless,
          error: res.error,
        };
      }
      if (keyless.status === "quota_exceeded") {
        return {
          ...res,
          error: `${res.error ?? ""} Keyless fallback also rate-limited (HTTP 429).`.trim(),
        };
      }
      continue;
    }

    if (
      res.status === "quota_exceeded" ||
      res.status === "network_error" ||
      res.status === "server_error" ||
      res.status === "auth_error" ||
      res.status === "invalid_request"
    ) {
      return res;
    }
  }

  return lastWarning ?? { found: false, metadata: null, status: "not_found", httpStatus: 200 };
}

/**
 * Searches Google Books by title, author, publisher, ISBN, edition, or general query.
 */
export async function searchGoogleBooks(
  query: string,
  searchType: "title" | "author" | "publisher" | "isbn" | "edition" | "general" = "general",
  filters?: { title?: string; author?: string; publisher?: string; edition?: string }
): Promise<{ results: NormalizedBookMetadata[]; error?: string }> {
  const trimmed = query.trim();
  const hasStructuredFilters = Boolean(filters?.title?.trim() || filters?.author?.trim());
  if (!trimmed && !hasStructuredFilters) return { results: [] };

  const structuredParts = [
    filters?.title?.trim() ? `intitle:${filters.title.trim()}` : "",
    filters?.author?.trim() ? `inauthor:${filters.author.trim()}` : "",
    filters?.publisher?.trim() ? `inpublisher:${filters.publisher.trim()}` : "",
    filters?.edition?.trim() ? filters.edition.trim() : "",
  ].filter(Boolean);

  const prefix = hasStructuredFilters
    ? structuredParts.join(" ")
    : searchType === "title"
      ? `intitle:${trimmed}`
      : searchType === "author"
        ? `inauthor:${trimmed}`
        : searchType === "publisher"
          ? `inpublisher:${trimmed}`
          : searchType === "isbn"
            ? `isbn:${trimmed.replace(/[^0-9Xx]/g, "")}`
            : trimmed;

  const url = new URL("https://www.googleapis.com/books/v1/volumes");
  url.searchParams.set("q", prefix);
  url.searchParams.set("maxResults", "10");

  const apiKey = cleanEnvKey(process.env.GOOGLE_BOOKS_API_KEY);
  if (apiKey) {
    url.searchParams.set("key", apiKey);
  }

  try {
    let response = await fetchWithRetry(url.toString());
    if ((response.status === 400 || response.status === 401 || response.status === 403) && apiKey) {
      await classifyGoogleBooksHttpError(response.clone(), url.toString());
      url.searchParams.delete("key");
      response = await fetchWithRetry(url.toString());
    }
    if (!response.ok) {
      const parsed = await classifyGoogleBooksHttpError(response, url.toString());
      return {
        results: [],
        error: parsed.error,
      };
    }

    const data = (await response.json()) as { items?: GoogleVolumeItem[] };
    let mapped = (data.items ?? [])
      .map((item) => mapGoogleVolumeToMetadata(item))
      .filter((x): x is NormalizedBookMetadata => x !== null);

    // Fallback to plain keyword query when strict intitle/inauthor operators yield 0 matches
    if (mapped.length === 0 && hasStructuredFilters) {
      const plainQuery = [filters?.title, filters?.author, filters?.edition]
        .filter((s): s is string => Boolean(s?.trim()))
        .join(" ")
        .trim();
      if (plainQuery && plainQuery !== prefix) {
        const fallbackUrl = new URL("https://www.googleapis.com/books/v1/volumes");
        fallbackUrl.searchParams.set("q", plainQuery);
        fallbackUrl.searchParams.set("maxResults", "10");
        if (apiKey) fallbackUrl.searchParams.set("key", apiKey);
        let fbResp = await fetchWithRetry(fallbackUrl.toString());
        if ((fbResp.status === 400 || fbResp.status === 401 || fbResp.status === 403) && apiKey) {
          fallbackUrl.searchParams.delete("key");
          fbResp = await fetchWithRetry(fallbackUrl.toString());
        }
        if (fbResp.ok) {
          const fbData = (await fbResp.json()) as { items?: GoogleVolumeItem[] };
          mapped = (fbData.items ?? [])
            .map((item) => mapGoogleVolumeToMetadata(item))
            .filter((x): x is NormalizedBookMetadata => x !== null);
        }
      }
    }

    return { results: mapped };
  } catch (err) {
    return {
      results: [],
      error: err instanceof Error ? err.message : "Google Books search failed",
    };
  }
}
