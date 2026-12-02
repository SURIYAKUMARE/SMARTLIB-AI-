import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  FieldProvenance,
  MetadataSource,
  NormalizedBookMetadata,
  ProviderStatus,
  SourceReference,
} from "@/types";
import {
  canUseProviderWithinBudget,
  getLibraryAiPolicy,
  getServerAiConfig,
  logProviderUsage,
} from "@/lib/ai/config";
import { generateFieldLevelQueries } from "@/services/searchQueryGenerator";
import { lookupGoogleBooksByIsbn, searchGoogleBooks } from "@/services/googleBooksService";
import { lookupOpenLibraryByIsbn, searchOpenLibrary } from "@/services/openLibraryService";
import { lookupInternetArchiveByIsbn, searchInternetArchive } from "@/services/internetArchiveService";
import {
  lookupCrossrefByIsbn,
  lookupLibraryOfCongressByIsbn,
  searchCrossref,
} from "@/services/libraryCatalogService";
import { applyPermanentCorrectionMemory } from "@/services/correctionMemoryService";
import { METADATA_EXTRACTION_VERSION } from "@/lib/metadata/fieldGuards";
import { lookupWorldCatByIsbn } from "@/services/worldCatService";
import { lookupIsbndbByIsbn } from "@/services/isbndbService";
import { searchBooksWithGoogleSearch } from "@/services/googleSearchService";
import { researchBookWithGemini } from "@/services/geminiResearchService";
import { researchBookWithOpenAI } from "@/services/openAIResearchService";
import {
  aggregateDiscoveryMetadata,
  type ProvenanceCandidate,
} from "@/services/metadataMergeService";
import {
  evaluateEditionMatch,
  verifyBarcodeCandidate,
  type CapturedBookReference,
} from "@/services/metadataVerifier";

export interface FieldResearchRequest {
  isbn13?: string | null;
  isbn10?: string | null;
  title?: string | null;
  subtitle?: string | null;
  authors?: string[];
  publisherName?: string | null;
  publisherYear?: string | null;
  publisherPlace?: string | null;
  edition?: string | null;
  volume?: string | null;
  pageCount?: number | null;
  subjectName?: string | null;
  missingFields: string[];
  deepMode?: boolean;
  existingMetadata?: NormalizedBookMetadata | null;
  supabase?: SupabaseClient | null;
  actorId?: string | null;
  signal?: AbortSignal;
}

export interface FieldResearchResponse {
  foundNewFields: boolean;
  mergedMetadata: NormalizedBookMetadata | null;
  fieldProvenance: Record<string, FieldProvenance>;
  sourceReferences: SourceReference[];
  queriesExecuted: string[];
  providerStatuses: ProviderStatus[];
  rejectedMismatches: Array<{ source: MetadataSource; reason: string }>;
  warnings: string[];
}

/**
 * Targeted field-level research engine (Section 2):
 * Continues searching missing bibliographic fields (Year, Place, Page Count, Edition, Volume, Subject)
 * within configurable request/time budgets and merges ONLY same-edition verified candidates.
 */
export async function researchMissingBookFields(
  req: FieldResearchRequest
): Promise<FieldResearchResponse> {
  const cfg = getServerAiConfig();
  const policy = await getLibraryAiPolicy(req.supabase);
  const queries = generateFieldLevelQueries({
    isbn13: req.isbn13,
    title: req.title,
    author: req.authors?.[0],
    publisher: req.publisherName,
    edition: req.edition,
    missingFields: req.missingFields,
  }).slice(0, cfg.maxFieldResearchQueries);

  const deadlineController = new AbortController();
  const timer = setTimeout(() => deadlineController.abort(), cfg.researchTimeoutMs);
  if (req.signal) {
    if (req.signal.aborted) deadlineController.abort();
    req.signal.addEventListener("abort", () => deadlineController.abort(), { once: true });
  }

  const capturedRef: CapturedBookReference = {
    title: req.title,
    authors: req.authors,
    publisher: req.publisherName,
    edition: req.edition,
    year: req.publisherYear,
    isbn13: req.isbn13,
  };

  const accepted: ProvenanceCandidate[] = [];
  if (req.existingMetadata) {
    accepted.push({
      metadata: req.existingMetadata,
      evidence: "Existing loaded book metadata",
      isVerifiedSource: req.existingMetadata.metadata_source === "local_db",
    });
  }

  const providerStatuses: ProviderStatus[] = [];
  const rejectedMismatches: Array<{ source: MetadataSource; reason: string }> = [];
  const warnings: string[] = [];

  const acceptSameEdition = (
    candMeta: NormalizedBookMetadata | null | undefined,
    sourceUrl?: string,
    evidence?: string,
    isVerifiedSource = false
  ) => {
    if (!candMeta || !candMeta.title?.trim()) return;
    if (req.isbn13) {
      const isbnCheck = verifyBarcodeCandidate(
        candMeta,
        req.isbn13,
        req.isbn10,
        candMeta.metadata_source === "gemini_research" ||
          candMeta.metadata_source === "openai_research",
        candMeta.sourceUrls
      );
      if (!isbnCheck.accepted) {
        rejectedMismatches.push({
          source: candMeta.metadata_source,
          reason: isbnCheck.reason ?? "ISBN mismatch",
        });
        return;
      }
    }

    if (req.title?.trim()) {
      const edCheck = evaluateEditionMatch(candMeta, capturedRef, sourceUrl);
      if (edCheck.verdict === "edition_mismatch") {
        rejectedMismatches.push({
          source: candMeta.metadata_source,
          reason: edCheck.mismatchReasons.join("; ") || "Different edition rejected",
        });
        return;
      }
    }

    accepted.push({
      metadata: candMeta,
      sourceUrl: sourceUrl ?? candMeta.sourceUrls?.[0]?.url,
      evidence: evidence ?? candMeta.description ?? undefined,
      isVerifiedSource,
    });
  };

  try {
    // 1. Free catalogue & bibliographic enrichment (ISBN + targeted field queries)
    if (req.isbn13 && !deadlineController.signal.aborted) {
      const [gb, ol, loc, cr, ia, wc] = await Promise.all([
        lookupGoogleBooksByIsbn(req.isbn13, req.isbn10 ?? null),
        lookupOpenLibraryByIsbn(req.isbn13, req.isbn10 ?? null),
        lookupLibraryOfCongressByIsbn(req.isbn13, req.isbn10 ?? null),
        lookupCrossrefByIsbn(req.isbn13, req.isbn10 ?? null),
        lookupInternetArchiveByIsbn(req.isbn13, req.isbn10 ?? null),
        lookupWorldCatByIsbn(req.isbn13, req.isbn10 ?? null, deadlineController.signal),
      ]);

      acceptSameEdition(gb.metadata, `https://books.google.com/books?vid=ISBN${req.isbn13}`);
      acceptSameEdition(ol.metadata, `https://openlibrary.org/isbn/${req.isbn13}`, undefined, true);
      acceptSameEdition(loc.metadata, `https://www.loc.gov/books/?q=${req.isbn13}`, undefined, true);
      acceptSameEdition(cr.metadata, `https://api.crossref.org/works?filter=isbn:${req.isbn13}`);
      acceptSameEdition(ia.metadata, `https://archive.org/search?query=isbn:${req.isbn13}`);
      acceptSameEdition(wc.metadata, wc.sourceReferences[0]?.url, "OCLC WorldCat", true);

      providerStatuses.push(
        { provider: "google_books", label: "Google Books", status: gb.status, message: gb.error },
        { provider: "open_library", label: "Open Library", status: ol.status, message: ol.error },
        { provider: "library_of_congress", label: "Library of Congress", status: loc.status },
        { provider: "crossref", label: "Crossref", status: cr.status },
        { provider: "internet_archive", label: "Internet Archive", status: ia.status },
        {
          provider: "worldcat",
          label: "OCLC WorldCat",
          status:
            wc.status === "unavailable" || wc.status === "skipped"
              ? "skipped"
              : wc.status === "api_error"
                ? "network_error"
                : wc.status === "found" || wc.status === "partial_match"
                  ? "found"
                  : "not_found",
          message: wc.error,
        }
      );

      // Optional paid ISBNdb lookup if approved in Advanced AI Mode
      const isbndbBudget = await canUseProviderWithinBudget({
        provider: "isbndb",
        billable: true,
        policy,
        supabase: req.supabase,
      });
      if (isbndbBudget.allowed) {
        const isbndb = await lookupIsbndbByIsbn(
          req.isbn13,
          req.isbn10 ?? null,
          deadlineController.signal
        );
        acceptSameEdition(isbndb.metadata, isbndb.sourceReferences[0]?.url, "ISBNdb record");
        void logProviderUsage({
          provider: "isbndb",
          mode: policy.mode,
          operation: "field_research",
          querySummary: req.isbn13,
          status: isbndb.status,
          billable: true,
          actorId: req.actorId,
          supabase: req.supabase,
        });
      }
    } else if ((req.title || req.authors?.length || queries[0]) && !deadlineController.signal.aborted) {
      const textQuery =
        [req.title, req.authors?.[0]].filter(Boolean).join(" ").trim() || queries[0] || "";
      const filters = {
        title: req.title ?? undefined,
        author: req.authors?.[0] ?? undefined,
        publisher: req.publisherName ?? undefined,
        edition: req.edition ?? undefined,
      };
      const [gbTxt, olTxt, crTxt, iaTxt] = await Promise.all([
        searchGoogleBooks(textQuery, "general", filters),
        searchOpenLibrary(textQuery, "general", filters),
        searchCrossref(textQuery, "general"),
        searchInternetArchive(textQuery, "general"),
      ]);
      for (const item of [
        ...gbTxt.results,
        ...olTxt.results,
        ...crTxt.results,
        ...iaTxt.results,
      ]) {
        acceptSameEdition(item);
      }
    }

    // 2. Targeted Google Search & Grounded AI Research for remaining missing fields
    if (!deadlineController.signal.aborted && req.missingFields.length > 0) {
      if (cfg.enableGoogleSearch && cfg.googleSearchApiKey && cfg.googleSearchEngineId) {
        const gsBudget = await canUseProviderWithinBudget({
          provider: "google_search",
          billable: true,
          policy,
          supabase: req.supabase,
        });
        if (gsBudget.allowed) {
          const gsRes = await searchBooksWithGoogleSearch({
            queries: queries.slice(0, 2),
            queriedIsbn13: req.isbn13,
            queriedIsbn10: req.isbn10,
            signal: deadlineController.signal,
          });
          for (const c of gsRes.candidates) {
            acceptSameEdition(c, c.sourceUrls?.[0]?.url, c.sourceUrls?.[0]?.snippet);
          }
          void logProviderUsage({
            provider: "google_search",
            mode: policy.mode,
            operation: "field_research",
            querySummary: queries[0] ?? req.title ?? "",
            status: gsRes.status,
            billable: true,
            actorId: req.actorId,
            supabase: req.supabase,
          });
        }
      }

      if (cfg.enableGeminiSearch && cfg.geminiApiKey && !deadlineController.signal.aborted) {
        const gemBudget = await canUseProviderWithinBudget({
          provider: "gemini_research",
          billable: false,
          policy,
          supabase: req.supabase,
        });
        if (gemBudget.allowed) {
          const gemRes = await researchBookWithGemini({
            isbn13: req.isbn13,
            isbn10: req.isbn10,
            knownTitle: req.title,
            knownAuthor: req.authors?.[0],
            knownPublisher: req.publisherName,
            knownEdition: req.edition,
            missingFields: req.missingFields,
            queries,
            signal: deadlineController.signal,
            quotaContext: { supabase: req.supabase, mode: policy.mode },
          });
          acceptSameEdition(
            gemRes.metadata,
            gemRes.sourceReferences[0]?.url,
            gemRes.metadata?.description ?? "Gemini Google Search Grounding"
          );
          if (gemRes.error && (gemRes.status === "api_error" || gemRes.httpStatus === 429)) warnings.push(gemRes.error);
          if (gemRes.status !== "skipped") void logProviderUsage({
            provider: "gemini_research",
            mode: policy.mode,
            operation: "field_research",
            querySummary: queries[0] ?? req.title ?? "",
            status: gemRes.status,
            billable: false,
            actorId: req.actorId,
            supabase: req.supabase,
          });
        }
      }

      if (
        (req.deepMode || req.missingFields.length > 0) &&
        cfg.enableOpenaiSearch &&
        cfg.openaiApiKey &&
        !deadlineController.signal.aborted
      ) {
        const oaiBudget = await canUseProviderWithinBudget({
          provider: "openai_research",
          billable: true,
          policy,
          supabase: req.supabase,
        });
        if (oaiBudget.allowed) {
          const oaiRes = await researchBookWithOpenAI({
            isbn13: req.isbn13,
            isbn10: req.isbn10,
            knownTitle: req.title,
            knownAuthor: req.authors?.[0],
            knownPublisher: req.publisherName,
            knownEdition: req.edition,
            missingFields: req.missingFields,
            queries,
            signal: deadlineController.signal,
          });
          acceptSameEdition(
            oaiRes.metadata,
            oaiRes.sourceReferences[0]?.url,
            oaiRes.metadata?.description ?? "OpenAI Responses web_search"
          );
          if (oaiRes.error && oaiRes.status === "api_error") warnings.push(oaiRes.error);
          void logProviderUsage({
            provider: "openai_research",
            mode: policy.mode,
            operation: "field_research",
            querySummary: queries[0] ?? req.title ?? "",
            status: oaiRes.status,
            billable: true,
            actorId: req.actorId,
            supabase: req.supabase,
          });
        }
      }
    }
  } finally {
    clearTimeout(timer);
  }

  const aggregated = aggregateDiscoveryMetadata(accepted);
  let finalMerged = aggregated.metadata;
  if (finalMerged) {
    const { metadata: corrected } = await applyPermanentCorrectionMemory({
      metadata: finalMerged,
      isbn13: finalMerged.isbn_13 ?? req.isbn13,
      edition: finalMerged.edition ?? req.edition,
      supabase: req.supabase,
    });
    finalMerged = {
      ...corrected,
      extractionVersion: corrected.extractionVersion ?? METADATA_EXTRACTION_VERSION,
    };
  }
  return {
    foundNewFields: accepted.length > (req.existingMetadata ? 1 : 0),
    mergedMetadata: finalMerged,
    fieldProvenance: finalMerged?.fieldProvenance ?? aggregated.fieldProvenance,
    sourceReferences: aggregated.sourceReferences,
    queriesExecuted: queries,
    providerStatuses,
    rejectedMismatches,
    warnings,
  };
}
