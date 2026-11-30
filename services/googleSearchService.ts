import type { NormalizedBookMetadata, SourceReference } from "@/types";
import { getServerAiConfig } from "@/lib/ai/config";
import { extractYear, matchesQueriedIsbn, normalizeTextList } from "@/lib/metadata/normalize";
import { normalizeIsbn } from "@/services/isbnValidator";
import { sanitizeUntrustedText } from "@/services/metadataVerifier";

export interface GoogleSearchItem {
  title: string;
  link: string;
  snippet: string;
  displayLink?: string;
}

export interface GoogleSearchProviderResult {
  status: "found" | "partial_match" | "not_found" | "unavailable" | "api_error" | "skipped";
  metadata: NormalizedBookMetadata | null;
  candidates: NormalizedBookMetadata[];
  items: GoogleSearchItem[];
  sourceReferences: SourceReference[];
  error?: string;
}

const ANTI_BOT_INDICATORS = [
  /captcha/i,
  /cf-turnstile/i,
  /verify\s+you\s+are\s+human/i,
  /access\s+denied/i,
  /unusual\s+traffic/i,
];

function extractMetaTag(html: string, nameOrProp: string): string | null {
  const rx = new RegExp(
    `<meta[^>]+(?:name|property)=["']${nameOrProp}["'][^>]+content=["']([^"']+)["']`,
    "i"
  );
  const m = html.match(rx);
  if (m?.[1]) return sanitizeUntrustedText(m[1], 300);
  const rxRev = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["']${nameOrProp}["']`,
    "i"
  );
  const mRev = html.match(rxRev);
  return mRev?.[1] ? sanitizeUntrustedText(mRev[1], 300) : null;
}

function parseJsonLdBook(html: string): Partial<{
  title: string;
  authors: string[];
  publisher: string;
  year: string;
  edition: string;
  isbn: string;
  pages: number;
}> | null {
  const matches = html.matchAll(
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  );
  for (const m of matches) {
    try {
      const parsed = JSON.parse(m[1].trim()) as Record<string, unknown> | Array<Record<string, unknown>>;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const obj of list) {
        const typ = String(obj["@type"] ?? "");
        if (!/Book|Product|PublicationVolume/i.test(typ)) continue;
        const name = sanitizeUntrustedText(String(obj.name ?? ""), 250);
        const authorRaw = obj.author;
        const authors: string[] = [];
        if (Array.isArray(authorRaw)) {
          for (const a of authorRaw) {
            const nm =
              typeof a === "string"
                ? a
                : typeof a === "object" && a
                  ? String((a as Record<string, unknown>).name ?? "")
                  : "";
            const clean = sanitizeUntrustedText(nm, 120);
            if (clean) authors.push(clean);
          }
        } else if (typeof authorRaw === "object" && authorRaw) {
          const clean = sanitizeUntrustedText(
            String((authorRaw as Record<string, unknown>).name ?? ""),
            120
          );
          if (clean) authors.push(clean);
        } else if (typeof authorRaw === "string") {
          const clean = sanitizeUntrustedText(authorRaw, 120);
          if (clean) authors.push(clean);
        }
        const pubRaw = obj.publisher;
        const publisher =
          typeof pubRaw === "object" && pubRaw
            ? sanitizeUntrustedText(String((pubRaw as Record<string, unknown>).name ?? ""), 150)
            : sanitizeUntrustedText(typeof pubRaw === "string" ? pubRaw : "", 150);
        const isbn = sanitizeUntrustedText(String(obj.isbn ?? ""), 32);
        const pagesNum = Number(obj.numberOfPages ?? 0);
        const year = extractYear(String(obj.datePublished ?? obj.copyrightYear ?? ""));
        const edition = sanitizeUntrustedText(String(obj.bookEdition ?? ""), 80);

        if (name || isbn) {
          return {
            title: name ?? undefined,
            authors,
            publisher: publisher ?? undefined,
            year: year ?? undefined,
            edition: edition ?? undefined,
            isbn: isbn ?? undefined,
            pages: Number.isInteger(pagesNum) && pagesNum > 0 ? pagesNum : undefined,
          };
        }
      }
    } catch {
      // Ignore malformed third-party JSON-LD blocks
    }
  }
  return null;
}

/**
 * Permitted, non-evasive metadata reader for public search result pages (JSON-LD & citation tags).
 * Immediately aborts and skips any URL gated by auth, rate limit, CAPTCHA, or bot protection.
 */
async function fetchPublicPageMetadata(
  url: string,
  signal?: AbortSignal
): Promise<{
  title?: string;
  authors?: string[];
  publisher?: string;
  year?: string;
  edition?: string;
  isbn?: string;
  pages?: number;
} | null> {
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    if (signal) {
      signal.addEventListener("abort", () => controller.abort(), { once: true });
    }

    const res = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "User-Agent": "SmartLibAI-LibraryCatalogBot/1.0",
      },
      signal: controller.signal,
      redirect: "follow",
      cache: "no-store",
    });
    clearTimeout(timeout);

    if (!res.ok) return null; // Never bypass 401/403/429
    const ctype = res.headers.get("content-type") ?? "";
    if (!ctype.includes("text/html")) return null;

    const html = (await res.text()).slice(0, 120_000);
    if (ANTI_BOT_INDICATORS.some((rx) => rx.test(html))) {
      return null; // Respect anti-bot / CAPTCHA gates without retrying or bypassing
    }

    const ld = parseJsonLdBook(html);
    const metaTitle =
      ld?.title ?? extractMetaTag(html, "citation_title") ?? extractMetaTag(html, "og:title");
    const metaAuthor = extractMetaTag(html, "citation_author") ?? extractMetaTag(html, "author");
    const metaPub = extractMetaTag(html, "citation_publisher") ?? extractMetaTag(html, "publisher");
    const metaYear = extractYear(
      extractMetaTag(html, "citation_publication_date") ?? ld?.year ?? ""
    );
    const metaIsbn =
      ld?.isbn ?? extractMetaTag(html, "citation_isbn") ?? extractMetaTag(html, "books:isbn");

    if (!metaTitle && !metaIsbn) return null;
    return {
      title: metaTitle ?? undefined,
      authors: ld?.authors?.length ? ld.authors : metaAuthor ? [metaAuthor] : [],
      publisher: ld?.publisher ?? metaPub ?? undefined,
      year: ld?.year ?? metaYear ?? undefined,
      edition: ld?.edition ?? undefined,
      isbn: metaIsbn ?? undefined,
      pages: ld?.pages,
    };
  } catch {
    return null;
  }
}

function parseSnippetFallback(
  item: GoogleSearchItem,
  queriedIsbn13?: string | null,
  queriedIsbn10?: string | null
): NormalizedBookMetadata | null {
  const combined = `${item.title} ${item.snippet}`;
  const normFromSnippet = combined.match(/\b(97[89][-\s]?(?:\d[-\s]?){10})\b/);
  const rawIsbn = normFromSnippet?.[1] ? normalizeIsbn(normFromSnippet[1]) : null;
  const resolvedIsbn13 = rawIsbn?.isValid ? rawIsbn.isbn13 : null;

  if (queriedIsbn13 && resolvedIsbn13 && !matchesQueriedIsbn(queriedIsbn13, queriedIsbn10 ?? null, [resolvedIsbn13])) {
    return null;
  }

  const year = extractYear(combined);
  const authorMatch = item.snippet.match(/\bby\s+([A-Z][a-zA-Z.\s,]{2,60}?)(?:\.|;|\(|-\s|$)/);
  const authors = normalizeTextList(authorMatch?.[1] ? authorMatch[1].split(/,|&/) : []);
  const pubMatch = item.snippet.match(/\bPublisher\s*[:\-]\s*([^.;\n(]{2,60})/i);
  const publisherName = pubMatch?.[1] ? sanitizeUntrustedText(pubMatch[1], 120) : null;
  const editionMatch = item.snippet.match(/\b(\d+(?:st|nd|rd|th)\s+Ed(?:ition)?|Revised\s+Edition)\b/i);
  const edition = editionMatch?.[1] ?? null;

  // Strip site/publisher suffix like " - Amazon.in", " | Flipkart", " - Scholar Press"
  let strippedTitle = item.title.replace(
    /\s*[-|–]\s*(?:Amazon\.[a-z.]+|Flipkart|Google Books|Internet Archive|Goodreads|Springer|Pearson|Wiley).*$/i,
    ""
  );
  if (publisherName) {
    const escapedPub = publisherName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    strippedTitle = strippedTitle.replace(new RegExp(`\\s*[-|–]\\s*${escapedPub}.*$`, "i"), "");
  }
  const cleanTitle = sanitizeUntrustedText(strippedTitle, 250);
  if (!cleanTitle) return null;

  const fieldSources: Record<string, "google_search"> = { title: "google_search" };
  if (authors.length > 0) fieldSources.authors = "google_search";
  if (publisherName) fieldSources.publisher_name = "google_search";
  if (year) fieldSources.publisher_year = "google_search";
  if (edition) fieldSources.edition = "google_search";

  return {
    isbn_13: resolvedIsbn13 ?? queriedIsbn13 ?? null,
    isbn_10: rawIsbn?.isbn10 ?? queriedIsbn10 ?? null,
    title: cleanTitle,
    subtitle: null,
    authors,
    page_count: null,
    edition,
    volume: null,
    publisher_name: publisherName,
    publisher_year: year,
    publisher_place: null,
    subjects: [],
    keywords: [],
    description: sanitizeUntrustedText(item.snippet, 300),
    language: null,
    cover_url: null,
    metadata_source: "google_search",
    field_sources: fieldSources,
    conflicts: [],
  };
}

/**
 * Executes Level 3 / Secondary Web Search via authorized Google Custom Search JSON API
 * across queries, inspects public structured metadata when permitted, and retains URLs.
 */
export async function searchBooksWithGoogleSearch(options: {
  queries: string[];
  queriedIsbn13?: string | null;
  queriedIsbn10?: string | null;
  signal?: AbortSignal;
}): Promise<GoogleSearchProviderResult> {
  const cfg = getServerAiConfig();
  if (!cfg.enableGoogleSearch) {
    return {
      status: "skipped",
      metadata: null,
      candidates: [],
      items: [],
      sourceReferences: [],
      error: "ENABLE_GOOGLE_SEARCH is set to false.",
    };
  }

  if (!cfg.googleSearchApiKey || !cfg.googleSearchEngineId) {
    return {
      status: "unavailable",
      metadata: null,
      candidates: [],
      items: [],
      sourceReferences: [],
      error:
        "Google Custom Search API credentials (GOOGLE_SEARCH_API_KEY / GOOGLE_SEARCH_ENGINE_ID) are not configured; relying on Gemini Search Grounding where enabled.",
    };
  }

  const allItems: GoogleSearchItem[] = [];
  const candidates: NormalizedBookMetadata[] = [];
  const sourceReferences: SourceReference[] = [];
  const seenUrls = new Set<string>();

  for (const query of options.queries.slice(0, 3)) {
    if (options.signal?.aborted) break;

    const url = new URL("https://www.googleapis.com/customsearch/v1");
    url.searchParams.set("key", cfg.googleSearchApiKey);
    url.searchParams.set("cx", cfg.googleSearchEngineId);
    url.searchParams.set("q", query);
    url.searchParams.set("num", "5");

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      if (options.signal) {
        options.signal.addEventListener("abort", () => controller.abort(), { once: true });
      }

      const res = await fetch(url.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
        cache: "no-store",
      });
      clearTimeout(timer);

      if (res.status === 401 || res.status === 403 || res.status === 429) {
        return {
          status: "api_error",
          metadata: null,
          candidates,
          items: allItems,
          sourceReferences,
          error: `Google Custom Search returned HTTP ${res.status}.`,
        };
      }
      if (!res.ok) continue;

      const body = (await res.json()) as {
        items?: Array<{ title?: string; link?: string; snippet?: string; displayLink?: string }>;
      };

      for (const rawItem of body.items ?? []) {
        const link = rawItem.link?.trim() ?? "";
        if (!link || seenUrls.has(link)) continue;
        seenUrls.add(link);

        const cleanItem: GoogleSearchItem = {
          title: sanitizeUntrustedText(rawItem.title ?? "", 220) ?? "",
          link,
          snippet: sanitizeUntrustedText(rawItem.snippet ?? "", 320) ?? "",
          displayLink: rawItem.displayLink,
        };
        if (!cleanItem.title) continue;
        allItems.push(cleanItem);

        // Try permitted public metadata extraction on top results first, fallback to snippet
        let mapped: NormalizedBookMetadata | null = null;
        if (candidates.length < 3) {
          const ld = await fetchPublicPageMetadata(link, options.signal);
          if (ld?.title) {
            const normIsbn = ld.isbn ? normalizeIsbn(ld.isbn) : null;
            const candidateIsbn = normIsbn?.isValid ? normIsbn.isbn13 : null;
            if (
              !options.queriedIsbn13 ||
              !candidateIsbn ||
              matchesQueriedIsbn(options.queriedIsbn13, options.queriedIsbn10 ?? null, [candidateIsbn])
            ) {
              const authors = normalizeTextList(ld.authors);
              const fieldSources: Record<string, "google_search"> = { title: "google_search" };
              if (authors.length) fieldSources.authors = "google_search";
              if (ld.publisher) fieldSources.publisher_name = "google_search";
              if (ld.year) fieldSources.publisher_year = "google_search";
              if (ld.edition) fieldSources.edition = "google_search";
              if (ld.pages) fieldSources.page_count = "google_search";

              mapped = {
                isbn_13: candidateIsbn ?? options.queriedIsbn13 ?? null,
                isbn_10: normIsbn?.isbn10 ?? options.queriedIsbn10 ?? null,
                title: ld.title,
                subtitle: null,
                authors,
                page_count: ld.pages ?? null,
                edition: ld.edition ?? null,
                volume: null,
                publisher_name: ld.publisher ?? null,
                publisher_year: ld.year ?? null,
                publisher_place: null,
                subjects: [],
                keywords: [],
                description: cleanItem.snippet || null,
                language: null,
                cover_url: null,
                metadata_source: "google_search",
                field_sources: fieldSources,
                conflicts: [],
              };
            }
          }
        }

        if (!mapped) {
          mapped = parseSnippetFallback(cleanItem, options.queriedIsbn13, options.queriedIsbn10);
        }

        if (mapped) {
          mapped.sourceUrls = [
            {
              provider: "google_search",
              label: cleanItem.displayLink || "Google Search",
              url: cleanItem.link,
              title: cleanItem.title,
              snippet: cleanItem.snippet,
              retrievedAt: new Date().toISOString(),
            },
          ];
          candidates.push(mapped);
          sourceReferences.push(...mapped.sourceUrls);
        }
      }

      if (candidates.length >= 3) break;
    } catch (err) {
      if (options.signal?.aborted) break;
      return {
        status: "api_error",
        metadata: candidates[0] ?? null,
        candidates,
        items: allItems,
        sourceReferences,
        error: err instanceof Error ? err.message : "Google Search network failure",
      };
    }
  }

  if (candidates.length === 0) {
    return {
      status: "not_found",
      metadata: null,
      candidates: [],
      items: allItems,
      sourceReferences,
    };
  }

  const best = candidates[0];
  const isComplete = Boolean(best.title && best.authors.length > 0 && best.publisher_name);
  return {
    status: isComplete ? "found" : "partial_match",
    metadata: best,
    candidates,
    items: allItems,
    sourceReferences,
  };
}
