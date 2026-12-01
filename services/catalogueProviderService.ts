import type { NormalizedBookMetadata, ProviderStatus, SourceReference } from "@/types";
import { getServerAiConfig } from "@/lib/ai/config";
import { extractYear, matchesQueriedIsbn, normalizeTextList } from "@/lib/metadata/normalize";
import { lookupInternetArchiveByIsbn } from "@/services/internetArchiveService";
import {
  lookupCrossrefByIsbn,
  lookupLibraryOfCongressByIsbn,
} from "@/services/libraryCatalogService";
import { lookupWorldCatByIsbn } from "@/services/worldCatService";
import { lookupIsbndbByIsbn } from "@/services/isbndbService";
import { sanitizeUntrustedText, verifyBarcodeCandidate } from "@/services/metadataVerifier";
import { registerBookProviderAdapter } from "@/services/providers/providerAdapter";

export interface AdditionalCatalogueCandidate {
  metadata: NormalizedBookMetadata;
  sourceUrl?: string;
  evidence: string;
  isVerifiedSource: boolean;
}

export interface AdditionalCataloguesResult {
  candidates: AdditionalCatalogueCandidate[];
  providerStatuses: ProviderStatus[];
  sourceReferences: SourceReference[];
  foundAny: boolean;
  warnings: string[];
}

/**
 * Optional institutional INFLIBNET IndCat JSON/SRU adapter (`INFLIBNET_INDCAT_ENDPOINT`).
 * Only queries authorized configured endpoints — never scrapes gated portals or fabricates results.
 */
export async function lookupIndCatByIsbn(
  isbn13: string,
  isbn10: string | null = null,
  signal?: AbortSignal
): Promise<{
  status: "found" | "not_found" | "unavailable" | "skipped" | "network_error";
  metadata: NormalizedBookMetadata | null;
  sourceUrl?: string;
  error?: string;
}> {
  const cfg = getServerAiConfig();
  if (!cfg.enableIndcat) {
    return { status: "skipped", metadata: null, error: "INFLIBNET IndCat disabled." };
  }
  if (!cfg.indcatEndpoint) {
    return {
      status: "unavailable",
      metadata: null,
      error: "INFLIBNET_INDCAT_ENDPOINT is not configured.",
    };
  }

  try {
    const endpoint = new URL(cfg.indcatEndpoint);
    endpoint.searchParams.set("isbn", isbn13);
    const res = await fetch(endpoint.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: signal ?? AbortSignal.timeout(5500),
      cache: "no-store",
    });
    if (!res.ok) {
      return { status: "not_found", metadata: null, error: `IndCat HTTP ${res.status}` };
    }
    const body = (await res.json()) as {
      title?: string;
      authors?: string[];
      publisher?: string;
      year?: string;
      place?: string;
      edition?: string;
      pages?: number;
      isbns?: string[];
      subjects?: string[];
      recordUrl?: string;
    };
    const title = sanitizeUntrustedText(body.title, 350);
    if (!title) return { status: "not_found", metadata: null };
    if (body.isbns?.length && !matchesQueriedIsbn(isbn13, isbn10, body.isbns)) {
      return { status: "not_found", metadata: null };
    }

    const authors = normalizeTextList(
      (body.authors ?? []).map((a) => sanitizeUntrustedText(a, 120) ?? "").filter(Boolean)
    );
    const subjects = normalizeTextList(
      (body.subjects ?? []).map((s) => sanitizeUntrustedText(s, 100) ?? "").filter(Boolean)
    );
    const meta: NormalizedBookMetadata = {
      isbn_13: isbn13,
      isbn_10: isbn10,
      title,
      subtitle: null,
      authors,
      page_count: typeof body.pages === "number" && body.pages > 0 ? body.pages : null,
      edition: sanitizeUntrustedText(body.edition, 100),
      volume: null,
      publisher_name: sanitizeUntrustedText(body.publisher, 200),
      publisher_year: extractYear(body.year),
      publisher_place: sanitizeUntrustedText(body.place, 120),
      subjects,
      keywords: subjects,
      description: null,
      language: null,
      cover_url: null,
      metadata_source: "inflibnet_indcat",
      field_sources: {
        title: "inflibnet_indcat",
        ...(authors.length ? { authors: "inflibnet_indcat" } : {}),
        ...(body.publisher ? { publisher_name: "inflibnet_indcat" } : {}),
      },
      conflicts: [],
    };
    return {
      status: "found",
      metadata: meta,
      sourceUrl: body.recordUrl || `https://indcat.inflibnet.ac.in/`,
    };
  } catch (err) {
    return {
      status: "network_error",
      metadata: null,
      error: err instanceof Error ? err.message : "IndCat request failed",
    };
  }
}

// Register core pluggable additional catalogue adapters cleanly
registerBookProviderAdapter({
  id: "library_of_congress",
  label: "Library of Congress",
  billable: false,
  isConfigured: () => true,
  lookupByIsbn: async (ctx) => {
    const r = await lookupLibraryOfCongressByIsbn(ctx.isbn13 ?? "", ctx.isbn10 ?? null);
    return {
      provider: "library_of_congress",
      label: "Library of Congress",
      status: r.found ? "found" : r.status === "network_error" ? "api_error" : "not_found",
      metadata: r.metadata,
      sourceReferences: r.metadata
        ? [{ provider: "library_of_congress", label: "Library of Congress", url: `https://www.loc.gov/books/?q=${ctx.isbn13 ?? ""}`, retrievedAt: new Date().toISOString() }]
        : [],
      error: r.error,
    };
  },
});

registerBookProviderAdapter({
  id: "worldcat",
  label: "OCLC WorldCat",
  billable: false,
  isConfigured: () => Boolean(getServerAiConfig().worldcatApiKey),
  lookupByIsbn: async (ctx) => {
    const r = await lookupWorldCatByIsbn(ctx.isbn13 ?? "", ctx.isbn10 ?? null, ctx.signal);
    return {
      provider: "worldcat",
      label: "OCLC WorldCat",
      status: r.status,
      metadata: r.metadata,
      sourceReferences: r.sourceReferences,
      error: r.error,
    };
  },
});

registerBookProviderAdapter({
  id: "isbndb",
  label: "ISBNdb",
  billable: true,
  isConfigured: () => Boolean(getServerAiConfig().enableIsbndb && getServerAiConfig().isbndbApiKey),
  lookupByIsbn: async (ctx) => {
    const r = await lookupIsbndbByIsbn(ctx.isbn13 ?? "", ctx.isbn10 ?? null, ctx.signal);
    return {
      provider: "isbndb",
      label: "ISBNdb",
      status: r.status,
      metadata: r.metadata,
      sourceReferences: r.sourceReferences,
      error: r.error,
    };
  },
});

/**
 * Coordinates authorized additional library, national, and academic catalogues:
 * Library of Congress, Crossref Publishers, Internet Archive, WorldCat, optional INFLIBNET IndCat,
 * and optional ISBNdb (when approved in Advanced AI Mode).
 */
export async function searchAdditionalCatalogues(options: {
  isbn13: string;
  isbn10: string | null;
  includeIsbndb?: boolean;
  signal?: AbortSignal;
}): Promise<AdditionalCataloguesResult> {
  const { isbn13, isbn10, signal } = options;
  const candidates: AdditionalCatalogueCandidate[] = [];
  const providerStatuses: ProviderStatus[] = [];
  const sourceReferences: SourceReference[] = [];
  const warnings: string[] = [];

  const [iaRes, locRes, crRes, wcRes, indcatRes, isbndbRes] = await Promise.all([
    lookupInternetArchiveByIsbn(isbn13, isbn10),
    lookupLibraryOfCongressByIsbn(isbn13, isbn10),
    lookupCrossrefByIsbn(isbn13, isbn10),
    lookupWorldCatByIsbn(isbn13, isbn10, signal),
    lookupIndCatByIsbn(isbn13, isbn10, signal),
    options.includeIsbndb
      ? lookupIsbndbByIsbn(isbn13, isbn10, signal)
      : Promise.resolve({
          status: "skipped" as const,
          metadata: null,
          sourceReferences: [] as SourceReference[],
          error: undefined as string | undefined,
        }),
  ]);

  if (locRes.found && locRes.metadata && verifyBarcodeCandidate(locRes.metadata, isbn13, isbn10).accepted) {
    const url = `https://www.loc.gov/books/?q=${isbn13}`;
    candidates.push({ metadata: locRes.metadata, sourceUrl: url, evidence: "Library of Congress catalogue record", isVerifiedSource: true });
    sourceReferences.push({ provider: "library_of_congress", label: "Library of Congress", url, title: locRes.metadata.title, retrievedAt: new Date().toISOString() });
  }
  providerStatuses.push({ provider: "library_of_congress", label: "Library of Congress", status: locRes.status, message: locRes.error });

  if (crRes.found && crRes.metadata && verifyBarcodeCandidate(crRes.metadata, isbn13, isbn10).accepted) {
    const url = `https://api.crossref.org/works?filter=isbn:${isbn13}`;
    candidates.push({ metadata: crRes.metadata, sourceUrl: url, evidence: "Crossref publisher metadata", isVerifiedSource: true });
    sourceReferences.push({ provider: "crossref", label: "Crossref Publishers", url, title: crRes.metadata.title, retrievedAt: new Date().toISOString() });
  }
  providerStatuses.push({ provider: "crossref", label: "Crossref Publishers", status: crRes.status, message: crRes.error });

  if (iaRes.found && iaRes.metadata && verifyBarcodeCandidate(iaRes.metadata, isbn13, isbn10).accepted) {
    const url = `https://archive.org/search?query=isbn:${isbn13}`;
    candidates.push({ metadata: iaRes.metadata, sourceUrl: url, evidence: "Internet Archive catalogue metadata", isVerifiedSource: true });
    sourceReferences.push({ provider: "internet_archive", label: "Internet Archive", url, title: iaRes.metadata.title, retrievedAt: new Date().toISOString() });
  }
  providerStatuses.push({ provider: "internet_archive", label: "Internet Archive", status: iaRes.status, message: iaRes.error });

  if ((wcRes.status === "found" || wcRes.status === "partial_match") && wcRes.metadata && verifyBarcodeCandidate(wcRes.metadata, isbn13, isbn10).accepted) {
    const url = wcRes.sourceReferences[0]?.url;
    candidates.push({ metadata: wcRes.metadata, sourceUrl: url, evidence: "OCLC WorldCat bibliographic record", isVerifiedSource: true });
    sourceReferences.push(...wcRes.sourceReferences);
  }
  providerStatuses.push({
    provider: "worldcat",
    label: "OCLC WorldCat",
    status: wcRes.status === "found" || wcRes.status === "partial_match" ? "found" : wcRes.status === "unavailable" || wcRes.status === "skipped" ? "skipped" : wcRes.status === "api_error" ? "network_error" : "not_found",
    message: wcRes.error,
  });

  if (indcatRes.status === "found" && indcatRes.metadata && verifyBarcodeCandidate(indcatRes.metadata, isbn13, isbn10).accepted) {
    candidates.push({ metadata: indcatRes.metadata, sourceUrl: indcatRes.sourceUrl, evidence: "INFLIBNET IndCat union catalogue", isVerifiedSource: true });
    sourceReferences.push({ provider: "inflibnet_indcat", label: "INFLIBNET IndCat", url: indcatRes.sourceUrl, title: indcatRes.metadata.title, retrievedAt: new Date().toISOString() });
  }
  providerStatuses.push({
    provider: "inflibnet_indcat",
    label: "INFLIBNET IndCat",
    status: indcatRes.status === "found" ? "found" : indcatRes.status === "unavailable" || indcatRes.status === "skipped" ? "skipped" : indcatRes.status,
    message: indcatRes.error,
  });

  if (options.includeIsbndb) {
    if ((isbndbRes.status === "found" || isbndbRes.status === "partial_match") && isbndbRes.metadata && verifyBarcodeCandidate(isbndbRes.metadata, isbn13, isbn10).accepted) {
      candidates.push({ metadata: isbndbRes.metadata, sourceUrl: isbndbRes.sourceReferences[0]?.url, evidence: "ISBNdb bibliographic record", isVerifiedSource: false });
      sourceReferences.push(...isbndbRes.sourceReferences);
    }
    providerStatuses.push({
      provider: "isbndb",
      label: "ISBNdb",
      status: isbndbRes.status === "found" || isbndbRes.status === "partial_match" ? "found" : isbndbRes.status === "unavailable" || isbndbRes.status === "skipped" ? "skipped" : isbndbRes.status === "api_error" ? "network_error" : "not_found",
      message: isbndbRes.error,
    });
  }

  return {
    candidates,
    providerStatuses,
    sourceReferences,
    foundAny: candidates.length > 0,
    warnings,
  };
}
