import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  BookLookupResponse,
  DiscoverySessionSnapshot,
  DiscoveryStageKey,
  DiscoveryStageStatus,
  FieldProvenance,
  LookupStatus,
  MetadataSource,
  NormalizedBookMetadata,
  ProviderRunState,
  ProviderStatus,
  SecondarySearchCandidate,
  SourceReference,
  TwoPassVerificationReport,
} from "@/types";
import {
  canUseProviderWithinBudget,
  getLibraryAiPolicy,
  getServerAiConfig,
  logProviderUsage,
} from "@/lib/ai/config";
import { lookupBookByBarcode, searchBooksByText } from "@/services/bookLookupService";
import { lookupGoogleBooksByIsbn, searchGoogleBooks } from "@/services/googleBooksService";
import { lookupOpenLibraryByIsbn, searchOpenLibrary } from "@/services/openLibraryService";
import { searchAdditionalCatalogues } from "@/services/catalogueProviderService";
import {
  cancelDurableDiscoveryJob,
  loadDiscoveryJob,
  persistDiscoveryJob,
} from "@/services/discoveryQueueService";
import { researchMissingBookFields } from "@/services/fieldResearchService";
import { searchBooksWithGoogleSearch } from "@/services/googleSearchService";
import { researchBookWithGemini } from "@/services/geminiResearchService";
import { researchBookWithOpenAI } from "@/services/openAIResearchService";
import {
  generateBarcodeSearchQueries,
  generateSecondaryBookQueries,
} from "@/services/searchQueryGenerator";
import {
  aggregateDiscoveryMetadata,
  type ProvenanceCandidate,
} from "@/services/metadataMergeService";
import {
  evaluateEditionMatch,
  verifyBarcodeCandidate,
  type CapturedBookReference,
} from "@/services/metadataVerifier";
import { verifyBookMetadataTwoPass } from "@/services/bookVerificationAgent";
import { applyPermanentCorrectionMemory } from "@/services/correctionMemoryService";
import {
  inspectMetadataAnomalies,
  METADATA_EXTRACTION_VERSION,
} from "@/lib/metadata/fieldGuards";

interface DiscoveryTrackerRecord {
  snapshot: DiscoverySessionSnapshot;
  abortController: AbortController;
}

const discoverySessions = new Map<string, DiscoveryTrackerRecord>();
const MAX_TRACKED_SESSIONS = 200;

function defaultStages(): DiscoveryStageStatus[] {
  return [
    { key: "local_db", label: "Local Database", activeLabel: "Searching", state: "waiting" },
    { key: "google_books", label: "Google Books", activeLabel: "Searching", state: "waiting" },
    { key: "open_library", label: "Open Library", activeLabel: "Searching", state: "waiting" },
    { key: "google_search", label: "Google Search", activeLabel: "Searching", state: "waiting" },
    {
      key: "additional_databases",
      label: "Additional Databases",
      activeLabel: "Searching",
      state: "waiting",
    },
    { key: "gemini_research", label: "Gemini AI", activeLabel: "Researching", state: "waiting" },
    { key: "openai_research", label: "OpenAI", activeLabel: "Researching", state: "waiting" },
    {
      key: "field_research",
      label: "Field-Level Research",
      activeLabel: "Finding missing fields",
      state: "waiting",
    },
    {
      key: "book_photo_scanner",
      label: "Book Photo Scanner",
      activeLabel: "Waiting for images",
      state: "waiting",
    },
    { key: "ocr", label: "OCR", activeLabel: "Extracting information", state: "waiting" },
    {
      key: "secondary_search",
      label: "Secondary Google Search",
      activeLabel: "Researching",
      state: "waiting",
    },
    {
      key: "metadata_verification",
      label: "Metadata Verification",
      activeLabel: "Processing",
      state: "waiting",
    },
    { key: "ready", label: "Book Details Ready", activeLabel: "Ready", state: "waiting" },
  ];
}

function pruneOldSessions(): void {
  if (discoverySessions.size < MAX_TRACKED_SESSIONS) return;
  const oldest = discoverySessions.keys().next().value;
  if (oldest) discoverySessions.delete(oldest);
}

export function createDiscoverySession(
  discoveryId: string,
  barcode: string
): DiscoveryTrackerRecord {
  pruneOldSessions();
  const record: DiscoveryTrackerRecord = {
    abortController: new AbortController(),
    snapshot: {
      discoveryId,
      barcode,
      status: "running",
      stages: defaultStages(),
      updatedAt: new Date().toISOString(),
    },
  };
  discoverySessions.set(discoveryId, record);
  return record;
}

export function getDiscoverySession(discoveryId: string): DiscoverySessionSnapshot | null {
  return discoverySessions.get(discoveryId)?.snapshot ?? null;
}

export async function getDurableDiscoverySession(
  discoveryId: string,
  supabase?: SupabaseClient | null
): Promise<DiscoverySessionSnapshot | null> {
  return discoverySessions.get(discoveryId)?.snapshot ?? (await loadDiscoveryJob(discoveryId, supabase));
}

export async function cancelDiscoverySession(
  discoveryId: string,
  supabase?: SupabaseClient | null
): Promise<boolean> {
  const rec = discoverySessions.get(discoveryId);
  if (rec) {
    rec.abortController.abort();
    rec.snapshot.status = "cancelled";
    rec.snapshot.updatedAt = new Date().toISOString();
  }
  await cancelDurableDiscoveryJob(discoveryId, supabase);
  return Boolean(rec || supabase);
}

function setStageState(
  stages: DiscoveryStageStatus[],
  key: DiscoveryStageKey,
  state: ProviderRunState,
  message?: string,
  sourceUrl?: string
): DiscoveryStageStatus[] {
  const now = new Date().toISOString();
  return stages.map((st) => {
    if (st.key !== key) return st;
    return {
      ...st,
      state,
      message: message ?? st.message,
      sourceUrl: sourceUrl ?? st.sourceUrl,
      startedAt: state === "searching" ? st.startedAt ?? now : st.startedAt,
      completedAt: state !== "searching" && state !== "waiting" ? now : st.completedAt,
    };
  });
}

function computeMissingFields(meta: NormalizedBookMetadata | null): string[] {
  if (!meta) return ["Title", "Authors", "Publisher Name", "Publisher Year", "Page"];
  const missing: string[] = [];
  if (!meta.title?.trim()) missing.push("Title");
  if (!meta.authors || meta.authors.length === 0) missing.push("Authors");
  if (!meta.publisher_name?.trim()) missing.push("Publisher Name");
  if (!meta.publisher_year?.trim()) missing.push("Publisher Year");
  if (!meta.page_count) missing.push("Page");
  return missing;
}

function toProviderStatusValue(
  state: ProviderRunState
): ProviderStatus["status"] {
  if (state === "found" || state === "partial_match") return "found";
  if (state === "api_error") return "network_error";
  if (state === "skipped" || state === "unavailable" || state === "waiting") return "skipped";
  return "not_found";
}

export type DiscoveryProgressCallback = (snapshot: DiscoverySessionSnapshot) => void;

/**
 * Unified Intelligent Multi-Source Book Discovery Engine (Levels 1 → 5).
 */
export async function discoverBookPipeline(options: {
  rawBarcode: string;
  accessionNumber?: string | null;
  hintedFormat?: string | null;
  supabase?: SupabaseClient | null;
  actorId?: string | null;
  discoveryId?: string;
  deepMode?: boolean;
  signal?: AbortSignal;
  onProgress?: DiscoveryProgressCallback;
}): Promise<BookLookupResponse> {
  const discoveryId =
    options.discoveryId ?? `disc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const tracker = createDiscoverySession(discoveryId, options.rawBarcode.trim());
  const externalSignal = options.signal;
  if (externalSignal) {
    if (externalSignal.aborted) tracker.abortController.abort();
    externalSignal.addEventListener("abort", () => tracker.abortController.abort(), {
      once: true,
    });
  }
  const sig = tracker.abortController.signal;

  const emit = (
    key: DiscoveryStageKey,
    state: ProviderRunState,
    message?: string,
    sourceUrl?: string
  ) => {
    tracker.snapshot.stages = setStageState(
      tracker.snapshot.stages,
      key,
      state,
      message,
      sourceUrl
    );
    tracker.snapshot.updatedAt = new Date().toISOString();
    options.onProgress?.({ ...tracker.snapshot, stages: [...tracker.snapshot.stages] });
  };

  const cfg = getServerAiConfig();
  const policy = await getLibraryAiPolicy(options.supabase);
  const warnings: string[] = [];
  const providerStatuses: ProviderStatus[] = [];
  const candidates: ProvenanceCandidate[] = [];

  const finalizeAndPersist = async (
    status: DiscoverySessionSnapshot["status"],
    result: BookLookupResponse,
    errorMessage?: string
  ) => {
    tracker.snapshot.status = status;
    tracker.snapshot.result = result;
    tracker.snapshot.updatedAt = new Date().toISOString();
    await persistDiscoveryJob({
      snapshot: tracker.snapshot,
      accessionNumber: options.accessionNumber,
      operatingMode: policy.mode,
      actorId: options.actorId,
      errorMessage,
      supabase: options.supabase,
    });
    return result;
  };

  void persistDiscoveryJob({
    snapshot: tracker.snapshot,
    accessionNumber: options.accessionNumber,
    operatingMode: policy.mode,
    actorId: options.actorId,
    supabase: options.supabase,
  });

  // =========================================================================
  // LEVEL 1: Local Database (`barcode_mappings`, `books`, `isbn_cache`)
  // =========================================================================
  emit("local_db", "searching", "Checking verified books, barcode mappings & ISBN cache...");
  const level1 = await lookupBookByBarcode(options.rawBarcode, {
    hintedFormat: options.hintedFormat,
    supabase: options.supabase,
    skipExternal: true,
  });

  if (level1.found && level1.metadata) {
    const isComplete = level1.missingFields.length === 0;
    const isVerifiedLocal =
      level1.source === "local_db" || level1.source === "excel_import";
    candidates.push({
      metadata: level1.metadata,
      evidence:
        level1.source === "local_db"
          ? "Verified local library catalogue record"
          : "Cached ISBN metadata record",
      isVerifiedSource: isVerifiedLocal,
    });

    emit(
      "local_db",
      isComplete ? "found" : "partial_match",
      isVerifiedLocal ? "Matched verified record in local database" : "Matched local ISBN cache"
    );

    if ((isVerifiedLocal || isComplete) && !options.deepMode) {
      for (const skipKey of [
        "google_books",
        "open_library",
        "google_search",
        "additional_databases",
        "gemini_research",
        "openai_research",
        "field_research",
        "book_photo_scanner",
        "ocr",
        "secondary_search",
      ] as DiscoveryStageKey[]) {
        emit(skipKey, "skipped", "Resolved in Level 1 local database");
      }
      emit("metadata_verification", "found", "Verified locally without external API calls");
      emit("ready", "found", "Book details populated from local database");

      const agg = aggregateDiscoveryMetadata(candidates);
      const response: BookLookupResponse = {
        ...level1,
        metadata: agg.metadata ?? level1.metadata,
        stages: tracker.snapshot.stages,
        discoveryId,
        discoveryMethod: level1.source,
        requiresPhotoFallback: false,
        sourceReferences: agg.sourceReferences,
        operatingMode: policy.mode,
      };
      return await finalizeAndPersist("completed", response);
    }
  } else {
    emit("local_db", "not_found", "No local catalogue record for scanned barcode");
  }

  // Handle genuinely non-ISBN shelf barcodes cleanly -> Photo Capture Fallback
  if (level1.lookupStatus === "non_isbn_unmapped") {
    for (const skipKey of [
      "google_books",
      "open_library",
      "google_search",
      "additional_databases",
      "gemini_research",
      "openai_research",
    ] as DiscoveryStageKey[]) {
      emit(skipKey, "skipped", "Non-ISBN barcode; use photo capture or title search");
    }
    emit(
      "book_photo_scanner",
      "searching",
      "We could not identify this book using its barcode. Capture the book covers to continue AI research."
    );
    emit("ready", "not_found", "Awaiting photo capture or manual review");

    const fallbackMsg =
      "We could not identify this book using its barcode. Capture the book covers to continue AI research.";
    const resp: BookLookupResponse = {
      ...level1,
      warnings: Array.from(new Set([...(level1.warnings ?? []), fallbackMsg])),
      stages: tracker.snapshot.stages,
      discoveryId,
      discoveryMethod: "photo_fallback_required",
      requiresPhotoFallback: true,
      sourceReferences: [],
      operatingMode: policy.mode,
    };
    return await finalizeAndPersist("needs_photos", resp);
  }

  const isInvalidChecksum = level1.lookupStatus === "invalid_checksum";
  if (isInvalidChecksum) {
    warnings.push(
      level1.warnings?.[0] ??
        `Invalid ISBN checksum on scanned barcode "${options.rawBarcode.trim()}". Original barcode preserved — continuing search using original digits.`
    );
  }

  const rawCleanedDigits = options.rawBarcode.replace(/[^0-9Xx]/g, "");
  const isbn13 = level1.isbn13 ?? rawCleanedDigits;
  const isbn10 = level1.isbn10;

  // =========================================================================
  // LEVEL 2: Google Books & Open Library (+ Additional Library Catalogues)
  // =========================================================================
  if (!sig.aborted) {
    emit("google_books", "searching", `Querying Google Books (${isbn13})...`);
    emit("open_library", "searching", `Querying Open Library (${isbn13})...`);
    emit(
      "additional_databases",
      "searching",
      "Querying Library of Congress, Crossref, Internet Archive, WorldCat & IndCat..."
    );

    const isbndbBudget = await canUseProviderWithinBudget({
      provider: "isbndb",
      billable: true,
      policy,
      supabase: options.supabase,
    });
    const allowIsbndb = Boolean(isbndbBudget.allowed && cfg.enableIsbndb && cfg.isbndbApiKey);

    const [gbRes, olRes, addCatRes] = await Promise.all([
      lookupGoogleBooksByIsbn(isbn13, isbn10, {
        rawFallbackDigits: isInvalidChecksum ? rawCleanedDigits : null,
      }),
      lookupOpenLibraryByIsbn(isbn13, isbn10),
      searchAdditionalCatalogues({
        isbn13,
        isbn10,
        includeIsbndb: allowIsbndb,
        signal: sig,
      }),
    ]);

    void logProviderUsage({
      provider: "google_books",
      mode: policy.mode,
      operation: "isbn_lookup",
      querySummary: isbn13,
      status: gbRes.status,
      billable: false,
      actorId: options.actorId,
      supabase: options.supabase,
    });
    void logProviderUsage({
      provider: "open_library",
      mode: policy.mode,
      operation: "isbn_lookup",
      querySummary: isbn13,
      status: olRes.status,
      billable: false,
      actorId: options.actorId,
      supabase: options.supabase,
    });

    if (gbRes.found && gbRes.metadata) {
      const check = verifyBarcodeCandidate(gbRes.metadata, isbn13, isbn10);
      if (check.accepted) {
        candidates.push({
          metadata: gbRes.metadata,
          sourceUrl: `https://books.google.com/books?vid=ISBN${isbn13}`,
          evidence: `Matched Google Books ISBN ${isbn13}`,
        });
        const miss = computeMissingFields(gbRes.metadata);
        emit(
          "google_books",
          miss.length > 0 ? "partial_match" : "found",
          miss.length > 0 ? `Found with missing: ${miss.join(", ")}` : "Found exact edition"
        );
      } else {
        emit("google_books", "not_found", check.reason);
      }
    } else if (
      gbRes.status === "auth_error" ||
      gbRes.status === "invalid_request" ||
      gbRes.status === "quota_exceeded" ||
      gbRes.status === "network_error" ||
      gbRes.status === "server_error"
    ) {
      emit("google_books", "api_error", gbRes.error);
      if (gbRes.error) warnings.push(gbRes.error);
    } else {
      emit("google_books", "not_found", "No exact ISBN match in Google Books");
    }

    providerStatuses.push({
      provider: "google_books",
      label: "Google Books",
      status: gbRes.status,
      httpStatus: gbRes.httpStatus,
      errorCategory: gbRes.errorCategory,
      message: gbRes.error,
    });

    if (olRes.found && olRes.metadata) {
      const check = verifyBarcodeCandidate(olRes.metadata, isbn13, isbn10);
      if (check.accepted) {
        candidates.push({
          metadata: olRes.metadata,
          sourceUrl: `https://openlibrary.org/isbn/${isbn13}`,
          evidence: `Matched Open Library edition/author endpoint for ${isbn13}`,
          isVerifiedSource: true,
        });
        const miss = computeMissingFields(olRes.metadata);
        emit(
          "open_library",
          miss.length > 0 ? "partial_match" : "found",
          miss.length > 0 ? `Found with missing: ${miss.join(", ")}` : "Found exact edition"
        );
      } else {
        emit("open_library", "not_found", check.reason);
      }
    } else if (olRes.status === "quota_exceeded" || olRes.status === "network_error") {
      emit("open_library", "api_error", olRes.error);
      if (olRes.error) warnings.push(olRes.error);
    } else {
      emit("open_library", "not_found", "No exact ISBN match in Open Library");
    }

    providerStatuses.push({
      provider: "open_library",
      label: "Open Library",
      status: olRes.status,
      message: olRes.error,
    });

    for (const c of addCatRes.candidates) {
      candidates.push(c);
    }
    for (const st of addCatRes.providerStatuses) {
      providerStatuses.push(st);
    }
    emit(
      "additional_databases",
      addCatRes.foundAny ? "found" : "not_found",
      addCatRes.foundAny
        ? `Matched ${addCatRes.candidates.map((c) => c.metadata.metadata_source).join(", ")}`
        : "No exact match across LoC, Crossref, Internet Archive, WorldCat, IndCat"
    );
  }

  let currentAgg = aggregateDiscoveryMetadata(candidates);
  let missingAfterL2 = computeMissingFields(currentAgg.metadata);
  const level2Strong =
    Boolean(currentAgg.metadata?.title) &&
    (currentAgg.metadata?.authors?.length ?? 0) > 0 &&
    Boolean(currentAgg.metadata?.publisher_name) &&
    Boolean(currentAgg.metadata?.publisher_year);

  // =========================================================================
  // LEVEL 3: Google Web Search (Custom Search JSON API if configured)
  // =========================================================================
  if (!sig.aborted && !level2Strong) {
    const queryPack = generateBarcodeSearchQueries(options.rawBarcode, isbn13, isbn10);
    const budget = await canUseProviderWithinBudget({
      provider: "google_search",
      billable: true,
      policy,
      supabase: options.supabase,
    });

    if (!cfg.enableGoogleSearch) {
      emit("google_search", "skipped", "Disabled via ENABLE_GOOGLE_SEARCH=false");
      providerStatuses.push({
        provider: "google_search",
        label: "Google Web Search",
        status: "skipped",
        message: "Disabled via configuration",
      });
    } else if (!(cfg.googleSearchApiKey && cfg.googleSearchEngineId)) {
      emit(
        "google_search",
        "unavailable",
        "Custom Search API not configured; adapting to Gemini Search Grounding"
      );
      providerStatuses.push({
        provider: "google_search",
        label: "Google Web Search",
        status: "skipped",
        message: "GOOGLE_SEARCH_API_KEY / ENGINE_ID unavailable; using Gemini grounding if configured",
      });
    } else if (!budget.allowed) {
      emit("google_search", "skipped", budget.reason);
      providerStatuses.push({
        provider: "google_search",
        label: "Google Web Search",
        status: "skipped",
        message: budget.reason,
      });
    } else {
      emit("google_search", "searching", "Searching publisher, catalogue & distributor pages...");
      const t0 = Date.now();
      const gsRes = await searchBooksWithGoogleSearch({
        queries: queryPack.queries,
        queriedIsbn13: isbn13,
        queriedIsbn10: isbn10,
        signal: sig,
      });

      void logProviderUsage({
        provider: "google_search",
        mode: policy.mode,
        operation: "web_search",
        querySummary: isbn13,
        status: gsRes.status,
        billable: true,
        responseTimeMs: Date.now() - t0,
        actorId: options.actorId,
        supabase: options.supabase,
      });

      if ((gsRes.status === "found" || gsRes.status === "partial_match") && gsRes.metadata) {
        candidates.push({
          metadata: gsRes.metadata,
          sourceUrl: gsRes.sourceReferences[0]?.url,
          evidence: gsRes.sourceReferences[0]?.snippet ?? "Google Web Search listing",
        });
      }
      emit("google_search", gsRes.status, gsRes.error, gsRes.sourceReferences[0]?.url);
      if (gsRes.error && gsRes.status === "api_error") warnings.push(gsRes.error);
      providerStatuses.push({
        provider: "google_search",
        label: "Google Web Search",
        status: toProviderStatusValue(gsRes.status),
        message: gsRes.error,
      });
    }
  } else if (level2Strong) {
    emit("google_search", "skipped", "Complete verified metadata found in Level 2");
  }

  currentAgg = aggregateDiscoveryMetadata(candidates);
  missingAfterL2 = computeMissingFields(currentAgg.metadata);
  const level3Strong =
    missingAfterL2.length === 0 &&
    Boolean(currentAgg.metadata?.title) &&
    (currentAgg.metadata?.authors?.length ?? 0) > 0 &&
    Boolean(currentAgg.metadata?.publisher_name);

  // =========================================================================
  // LEVEL 4: Gemini AI Research with Google Search Grounding
  // =========================================================================
  if (!sig.aborted && !level3Strong) {
    const budget = await canUseProviderWithinBudget({
      provider: "gemini_research",
      billable: false,
      policy,
      supabase: options.supabase,
    });

    if (!cfg.enableGeminiSearch) {
      emit("gemini_research", "skipped", "Disabled via ENABLE_GEMINI_SEARCH=false");
    } else if (!cfg.geminiApiKey) {
      emit("gemini_research", "unavailable", "GEMINI_API_KEY not configured");
      providerStatuses.push({
        provider: "gemini_research",
        label: "Gemini AI Research",
        status: "skipped",
        message: "GEMINI_API_KEY not configured",
      });
    } else if (!budget.allowed) {
      emit("gemini_research", "skipped", budget.reason);
    } else {
      emit("gemini_research", "searching", `Researching ISBN ${isbn13} via Gemini grounding...`);
      const t0 = Date.now();
      const queryPack = generateBarcodeSearchQueries(options.rawBarcode, isbn13, isbn10);
      const gemRes = await researchBookWithGemini({
        rawBarcode: options.rawBarcode,
        isbn13,
        isbn10,
        knownTitle: currentAgg.metadata?.title,
        knownAuthor: currentAgg.metadata?.authors?.[0],
        knownPublisher: currentAgg.metadata?.publisher_name,
        knownEdition: currentAgg.metadata?.edition,
        missingFields: missingAfterL2,
        queries: queryPack.queries,
        signal: sig,
        quotaContext: { supabase: options.supabase, mode: policy.mode },
      });

      if (gemRes.status !== "skipped") void logProviderUsage({
        provider: "gemini_research",
        mode: policy.mode,
        operation: "grounded_research",
        querySummary: isbn13,
        status: gemRes.status,
        billable: false,
        responseTimeMs: Date.now() - t0,
        actorId: options.actorId,
        supabase: options.supabase,
      });

      if ((gemRes.status === "found" || gemRes.status === "partial_match") && gemRes.metadata) {
        candidates.push({
          metadata: gemRes.metadata,
          sourceUrl: gemRes.sourceReferences[0]?.url,
          evidence: gemRes.metadata.description ?? "Gemini Google Search grounding",
        });
      }
      emit("gemini_research", gemRes.status, gemRes.error, gemRes.sourceReferences[0]?.url);
      if (gemRes.error && (gemRes.status === "api_error" || gemRes.httpStatus === 429)) warnings.push(gemRes.error);
      providerStatuses.push({
        provider: "gemini_research",
        label: "Gemini AI Research",
        status:
          gemRes.errorCategory === "rate_limit" || gemRes.errorCategory === "permission_or_quota"
            ? "quota_exceeded"
            : gemRes.errorCategory === "auth_error"
              ? "auth_error"
              : gemRes.errorCategory === "invalid_request"
                ? "invalid_request"
                : gemRes.errorCategory === "server_error"
                  ? "server_error"
                  : toProviderStatusValue(gemRes.status),
        httpStatus: gemRes.httpStatus,
        errorCategory: gemRes.errorCategory,
        message: gemRes.error,
      });
    }
  } else if (level3Strong) {
    emit("gemini_research", "skipped", "Complete metadata already retrieved");
  }

  currentAgg = aggregateDiscoveryMetadata(candidates);
  missingAfterL2 = computeMissingFields(currentAgg.metadata);
  const level4Strong =
    Boolean(currentAgg.metadata?.title) &&
    (currentAgg.metadata?.authors?.length ?? 0) > 0 &&
    Boolean(currentAgg.metadata?.publisher_name);

  // =========================================================================
  // LEVEL 5: OpenAI Web Search Research (Advanced AI Mode Only)
  // =========================================================================
  if (!sig.aborted && !level4Strong) {
    const budget = await canUseProviderWithinBudget({
      provider: "openai_research",
      billable: true,
      policy,
      supabase: options.supabase,
    });

    if (!cfg.enableOpenaiSearch) {
      emit("openai_research", "skipped", "Disabled via ENABLE_OPENAI_SEARCH=false");
    } else if (!cfg.openaiApiKey) {
      emit("openai_research", "unavailable", "OPENAI_API_KEY not configured");
    } else if (!budget.allowed) {
      emit("openai_research", "skipped", budget.reason);
    } else {
      emit("openai_research", "searching", "Researching via OpenAI Responses web_search...");
      const t0 = Date.now();
      const queryPack = generateBarcodeSearchQueries(options.rawBarcode, isbn13, isbn10);
      const oaiRes = await researchBookWithOpenAI({
        rawBarcode: options.rawBarcode,
        isbn13,
        isbn10,
        knownTitle: currentAgg.metadata?.title,
        knownAuthor: currentAgg.metadata?.authors?.[0],
        knownPublisher: currentAgg.metadata?.publisher_name,
        knownEdition: currentAgg.metadata?.edition,
        missingFields: missingAfterL2,
        queries: queryPack.queries,
        signal: sig,
      });

      void logProviderUsage({
        provider: "openai_research",
        mode: policy.mode,
        operation: "web_search_research",
        querySummary: isbn13,
        status: oaiRes.status,
        billable: true,
        responseTimeMs: Date.now() - t0,
        actorId: options.actorId,
        supabase: options.supabase,
      });

      if ((oaiRes.status === "found" || oaiRes.status === "partial_match") && oaiRes.metadata) {
        candidates.push({
          metadata: oaiRes.metadata,
          sourceUrl: oaiRes.sourceReferences[0]?.url,
          evidence: oaiRes.metadata.description ?? "OpenAI Responses web_search",
        });
      }
      emit("openai_research", oaiRes.status, oaiRes.error, oaiRes.sourceReferences[0]?.url);
      if (oaiRes.error && oaiRes.status === "api_error") warnings.push(oaiRes.error);
      providerStatuses.push({
        provider: "openai_research",
        label: "OpenAI Research",
        status: toProviderStatusValue(oaiRes.status),
        message: oaiRes.error,
      });
    }
  } else if (level4Strong) {
    emit("openai_research", "skipped", "Complete metadata already retrieved");
  }

  // =========================================================================
  // FIELD-LEVEL RESEARCH PASS (when Title exists but bibliographic fields are missing)
  // =========================================================================
  const preAgg = aggregateDiscoveryMetadata(candidates);
  const preMissing = computeMissingFields(preAgg.metadata);
  const expandedMissing = [...preMissing];
  if (preAgg.metadata?.title?.trim()) {
    if (!preAgg.metadata.edition?.trim()) expandedMissing.push("Edition");
    if (!preAgg.metadata.publisher_place?.trim()) expandedMissing.push("Publisher Place");
    if (!preAgg.metadata.subjects?.length) expandedMissing.push("Subjects");
  }
  if (
    !sig.aborted &&
    preAgg.metadata?.title?.trim() &&
    (preMissing.length > 0 || (options.deepMode && expandedMissing.length > 0)) &&
    (options.deepMode || cfg.geminiApiKey || (cfg.googleSearchApiKey && cfg.googleSearchEngineId))
  ) {
    emit(
      "field_research",
      "searching",
      `Researching missing fields: ${expandedMissing.join(", ")}...`
    );
    const enriched = await researchMissingBookFields({
      isbn13,
      isbn10,
      title: preAgg.metadata.title,
      authors: preAgg.metadata.authors,
      publisherName: preAgg.metadata.publisher_name,
      publisherYear: preAgg.metadata.publisher_year,
      edition: preAgg.metadata.edition,
      missingFields: expandedMissing,
      deepMode: Boolean(options.deepMode),
      existingMetadata: preAgg.metadata,
      supabase: options.supabase,
      actorId: options.actorId,
      signal: sig,
    });
    if (enriched.mergedMetadata) {
      candidates.push({
        metadata: enriched.mergedMetadata,
        sourceUrl: enriched.sourceReferences[0]?.url,
        evidence: `Field-level enrichment (${expandedMissing.join(", ")})`,
      });
      emit("field_research", enriched.foundNewFields ? "found" : "not_found");
    } else {
      emit("field_research", "not_found");
    }
  } else {
    emit(
      "field_research",
      "skipped",
      preMissing.length === 0
        ? "All core bibliographic fields populated"
        : "Available for manual Find Missing Details trigger"
    );
  }

  // =========================================================================
  // Finalize Aggregation, Pass 2 Verification, Correction Memory & Photo Trigger
  // =========================================================================
  emit("metadata_verification", "searching", "Running two-pass verification and checking conflicts...");
  const finalAgg = aggregateDiscoveryMetadata(candidates);
  let finalMeta = finalAgg.metadata;
  let verificationReport: TwoPassVerificationReport | undefined;

  if (finalMeta) {
    const { metadata: correctedMeta } = await applyPermanentCorrectionMemory({
      metadata: finalMeta,
      isbn13: finalMeta.isbn_13 ?? isbn13,
      edition: finalMeta.edition,
      rawBarcode: options.rawBarcode.trim(),
      supabase: options.supabase,
    });
    const anomalyIssues = inspectMetadataAnomalies({
      title: correctedMeta.title,
      subtitle: correctedMeta.subtitle,
      authors: correctedMeta.authors,
      publisherName: correctedMeta.publisher_name,
      publisherYear: correctedMeta.publisher_year,
      reprintYear: correctedMeta.reprint_year,
      isbn13: correctedMeta.isbn_13,
    });
    const hasAnomalyErrors = anomalyIssues.some((i) => i.severity === "error");
    const pass2 = await verifyBookMetadataTwoPass({
      metadata: {
        ...correctedMeta,
        extractionVersion: correctedMeta.extractionVersion ?? METADATA_EXTRACTION_VERSION,
      },
      sourceReferences: finalAgg.sourceReferences,
      hasPhysicalImages: false,
      skipAiCall:
        sig.aborted ||
        (!hasAnomalyErrors &&
          correctedMeta.conflicts.length === 0 &&
          finalAgg.sourceReferences.length > 0),
      supabase: options.supabase,
      actorId: options.actorId,
      signal: sig,
    });
    finalMeta = pass2.metadata;
    verificationReport = pass2.report;
    for (const iss of pass2.report.issues) {
      if (iss.severity === "error") {
        warnings.push(iss.message);
      }
    }
  }
  const finalMissing = computeMissingFields(finalMeta);

  if (sig.aborted) {
    emit("metadata_verification", "skipped", "Search stopped by librarian");
    emit("ready", "skipped", "Cancelled");
    return await finalizeAndPersist("cancelled", {
      found: false,
      lookupStatus: isInvalidChecksum ? "invalid_checksum" : "not_found",
      barcode: options.rawBarcode,
      rawBarcode: options.rawBarcode.trim(),
      detectedFormat: level1.detectedFormat,
      isIsbn: level1.isIsbn,
      checksumValid: !isInvalidChecksum,
      isbn13: isInvalidChecksum ? null : isbn13,
      isbn10,
      source: "none",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: finalMeta,
      providerStatuses,
      stages: tracker.snapshot.stages,
      discoveryId,
      discoveryMethod: "cancelled",
      requiresPhotoFallback: !finalMeta?.title,
      sourceReferences: finalAgg.sourceReferences,
      operatingMode: policy.mode,
      missingFields: finalMissing,
      warnings: [...warnings, "Discovery stopped before all providers finished."],
    });
  }

  if (!finalMeta || !finalMeta.title?.trim()) {
    const fallbackMsg =
      "We could not identify this book using its barcode. Capture the book covers to continue AI research.";
    emit("book_photo_scanner", "searching", fallbackMsg);
    emit("metadata_verification", "not_found", "No verifiable online records found");
    emit("ready", "not_found", "Capture front & back cover photos or enter manually");

    let failureStatus: LookupStatus = isInvalidChecksum ? "invalid_checksum" : "not_found";
    if (!isInvalidChecksum) {
      if (providerStatuses.some((p) => p.status === "quota_exceeded")) {
        failureStatus = "api_quota_exceeded";
      } else if (providerStatuses.some((p) => p.status === "auth_error")) {
        failureStatus = "api_auth_error";
      } else if (providerStatuses.some((p) => p.status === "invalid_request")) {
        failureStatus = "api_invalid_request";
      } else if (
        providerStatuses.length > 0 &&
        providerStatuses.every((p) => p.status === "network_error" || p.status === "server_error")
      ) {
        failureStatus = "network_error";
      }
    }

    const res: BookLookupResponse = {
      found: false,
      lookupStatus: failureStatus,
      barcode: options.rawBarcode,
      rawBarcode: options.rawBarcode.trim(),
      detectedFormat: level1.detectedFormat,
      isIsbn: level1.isIsbn,
      checksumValid: !isInvalidChecksum,
      isbn13: isInvalidChecksum ? null : isbn13,
      isbn10,
      source: "none",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: null,
      providerStatuses,
      stages: tracker.snapshot.stages,
      discoveryId,
      discoveryMethod: "photo_fallback_required",
      requiresPhotoFallback: true,
      sourceReferences: finalAgg.sourceReferences,
      operatingMode: policy.mode,
      missingFields: finalMissing,
      warnings: Array.from(new Set([...warnings, fallbackMsg])),
    };
    return await finalizeAndPersist("needs_photos", res);
  }

  const finalSource: MetadataSource =
    candidates.length > 1 ? "merged" : finalMeta.metadata_source;
  const isIncomplete = finalMissing.length >= 3;

  emit(
    "metadata_verification",
    finalMeta.conflicts.length > 0 || isIncomplete ? "partial_match" : "found",
    finalMeta.conflicts.length > 0
      ? `${finalMeta.conflicts.length} conflicting field(s) highlighted for review`
      : "Verified bibliographic record ready"
  );
  if (isIncomplete) {
    emit(
      "book_photo_scanner",
      "searching",
      "Optional: capture book cover/copyright photos to fill remaining fields."
    );
  } else {
    emit("book_photo_scanner", "skipped", "Barcode discovery succeeded");
  }
  emit("ready", "found", "Book details ready for verification & save");

  const finalRes: BookLookupResponse = {
    found: true,
    lookupStatus: isIncomplete ? "incomplete_metadata" : "found",
    barcode: options.rawBarcode,
    rawBarcode: options.rawBarcode.trim(),
    detectedFormat: level1.detectedFormat,
    isIsbn: level1.isIsbn,
    checksumValid: !isInvalidChecksum,
    isbn13: isInvalidChecksum ? finalMeta.isbn_13 : isbn13,
    isbn10,
    source: finalSource,
    matchedBookId: level1.matchedBookId ?? null,
    existingCopiesCount: level1.existingCopiesCount ?? 0,
    metadata: finalMeta,
    providerStatuses,
    stages: tracker.snapshot.stages,
    discoveryId,
    discoveryMethod:
      candidates.length > 1 ? "multi_source_pipeline" : finalMeta.metadata_source,
    requiresPhotoFallback: isIncomplete,
    sourceReferences: finalAgg.sourceReferences,
    operatingMode: policy.mode,
    verificationReport,
    missingFields: finalMissing,
    warnings,
  };

  return await finalizeAndPersist("completed", finalRes);
}

function isSameBookAsAnchor(
  anchor: NormalizedBookMetadata,
  candidate: NormalizedBookMetadata
): boolean {
  if (anchor.isbn_13 && candidate.isbn_13 && anchor.isbn_13 !== candidate.isbn_13) {
    return false;
  }
  const norm = (v?: string | null) =>
    (v ?? "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  const aTitle = norm(anchor.title);
  const cTitle = norm(candidate.title);
  if (aTitle && cTitle && aTitle !== cTitle) {
    const aTokens = new Set(aTitle.split(" ").filter((t) => t.length >= 2));
    const cTokens = cTitle.split(" ").filter((t) => t.length >= 2);
    const overlap = cTokens.filter((t) => aTokens.has(t)).length;
    if (aTokens.size > 0 && overlap / Math.max(aTokens.size, cTokens.length || 1) < 0.45) {
      return false;
    }
  }
  const aAuth = norm(anchor.authors?.[0]);
  const cAuth = norm(candidate.authors?.[0]);
  if (aAuth && cAuth) {
    const aParts = aAuth.split(" ").filter((t) => t.length > 1);
    const cParts = new Set(cAuth.split(" ").filter((t) => t.length > 1));
    const authMatch = aParts.some((p) => cParts.has(p));
    if (!authMatch) return false;
  }
  // Never merge distinct editions or widely diverging publication years
  const normEd = (e?: string | null) =>
    (e ?? "")
      .toLowerCase()
      .replace(/\b(?:edition|ed\.?)\b/gi, "")
      .replace(/[^a-z0-9]/g, "")
      .trim();
  const aEd = normEd(anchor.edition);
  const cEd = normEd(candidate.edition);
  if (aEd && cEd && aEd !== cEd) {
    return false;
  }
  const aYr = anchor.publisher_year?.match(/\b(?:1[89]\d{2}|20\d{2})\b/)?.[0];
  const cYr = candidate.publisher_year?.match(/\b(?:1[89]\d{2}|20\d{2})\b/)?.[0];
  if (aYr && cYr && Math.abs(Number(aYr) - Number(cYr)) > 2) {
    return false;
  }
  return true;
}

/**
 * Mandatory Secondary Online Search executed automatically after cover/title-page photo extraction
 * OR explicit Title + Author AI Research (`title_author_ai` mode).
 * Compares online candidates strictly against captured/entered details to avoid wrong editions
 * and synthesizes complete field provenance across verified providers.
 */
export async function searchOnlineAfterPhotoCapture(options: {
  captured: CapturedBookReference;
  deepEnrich?: boolean;
  supabase?: SupabaseClient | null;
  actorId?: string | null;
  signal?: AbortSignal;
}): Promise<{
  queriesExecuted: string[];
  candidates: SecondarySearchCandidate[];
  mergedMetadata: NormalizedBookMetadata | null;
  fieldProvenance: Record<string, FieldProvenance>;
  sourceReferences: SourceReference[];
  providerStatuses: ProviderStatus[];
  warnings: string[];
  operatingMode: "free" | "advanced_ai";
}> {
  const cfg = getServerAiConfig();
  const policy = await getLibraryAiPolicy(options.supabase);
  const queries = generateSecondaryBookQueries({
    title: options.captured.title,
    author: options.captured.authors?.[0],
    publisher: options.captured.publisher,
    edition: options.captured.edition,
    year: options.captured.year,
    isbn: options.captured.isbn13,
  });

  const providerStatuses: ProviderStatus[] = [];
  const warnings: string[] = [];
  const rawMatches: Array<{ meta: NormalizedBookMetadata; bookId?: string; url?: string }> = [];

  if (queries.length === 0) {
    return {
      queriesExecuted: [],
      candidates: [],
      mergedMetadata: null,
      fieldProvenance: {},
      sourceReferences: [],
      providerStatuses: [],
      warnings: ["Enter a book Title, Author, or ISBN first to search online & AI sources."],
      operatingMode: policy.mode,
    };
  }

  const structuredFilters = {
    title: options.captured.title ?? undefined,
    author: options.captured.authors?.[0] ?? undefined,
    edition: options.captured.edition ?? undefined,
    publisher: options.captured.publisher ?? undefined,
  };

  // Primary free searches across Local DB + Google Books + Open Library + IA/Crossref
  const primaryQuery =
    options.captured.isbn13?.trim() ||
    [options.captured.title, options.captured.authors?.[0]].filter(Boolean).join(" ") ||
    queries[0];

  const primaryType = options.captured.isbn13
    ? "isbn"
    : options.captured.title && !options.captured.authors?.[0]
      ? "title"
      : !options.captured.title && options.captured.authors?.[0]
        ? "author"
        : "general";

  const [catalogueRes, extraGb, extraOl, extraIsbnCat] = await Promise.all([
    searchBooksByText(primaryQuery, primaryType, options.supabase, structuredFilters),
    queries[1]
      ? searchGoogleBooks(queries[1], "general", structuredFilters)
      : Promise.resolve({ results: [] }),
    queries[1]
      ? searchOpenLibrary(queries[1], "general", structuredFilters)
      : Promise.resolve({ results: [] }),
    options.captured.isbn13
      ? searchAdditionalCatalogues({
          isbn13: options.captured.isbn13,
          isbn10: null,
          signal: options.signal,
        })
      : Promise.resolve({ candidates: [], warnings: [], providerStatuses: [] }),
  ]);

  for (const loc of catalogueRes.localResults) {
    rawMatches.push({ meta: loc, bookId: loc.bookId });
  }
  for (const c of extraIsbnCat.candidates) {
    rawMatches.push({ meta: c.metadata, url: c.sourceUrl });
  }
  for (const ext of [
    ...catalogueRes.externalResults,
    ...extraGb.results,
    ...extraOl.results,
  ]) {
    rawMatches.push({
      meta: ext,
      url: ext.sourceUrls?.[0]?.url,
    });
  }
  warnings.push(...catalogueRes.warnings);
  if (extraIsbnCat.warnings.length > 0) warnings.push(...extraIsbnCat.warnings);

  providerStatuses.push({
    provider: "local_db",
    label: "Local Library DB",
    status: catalogueRes.localResults.length > 0 ? "found" : "not_found",
  });
  providerStatuses.push({
    provider: "google_books",
    label: "Google Books",
    status:
      extraGb.results.length > 0 ||
      catalogueRes.externalResults.some((e) => e.metadata_source === "google_books")
        ? "found"
        : "not_found",
  });
  providerStatuses.push({
    provider: "open_library",
    label: "Open Library",
    status:
      extraOl.results.length > 0 ||
      catalogueRes.externalResults.some((e) => e.metadata_source === "open_library")
        ? "found"
        : "not_found",
  });

  // Google Web Search (Custom Search API when configured)
  if (cfg.enableGoogleSearch && cfg.googleSearchApiKey && cfg.googleSearchEngineId) {
    const budget = await canUseProviderWithinBudget({
      provider: "google_search",
      billable: true,
      policy,
      supabase: options.supabase,
    });
    if (budget.allowed) {
      const gsRes = await searchBooksWithGoogleSearch({
        queries: queries.slice(0, 2),
        queriedIsbn13: options.captured.isbn13,
        signal: options.signal,
      });
      void logProviderUsage({
        provider: "google_search",
        mode: policy.mode,
        operation: "secondary_image_search",
        querySummary: primaryQuery,
        status: gsRes.status,
        billable: true,
        actorId: options.actorId,
        supabase: options.supabase,
      });
      for (const c of gsRes.candidates) {
        rawMatches.push({ meta: c, url: c.sourceUrls?.[0]?.url });
      }
      providerStatuses.push({
        provider: "google_search",
        label: "Google Search",
        status: toProviderStatusValue(gsRes.status),
        message: gsRes.error,
      });
    }
  }

  // Gemini Search Grounding (Secondary / Title+Author AI enrichment)
  if (cfg.enableGeminiSearch && cfg.geminiApiKey) {
    const budget = await canUseProviderWithinBudget({
      provider: "gemini_research",
      billable: false,
      policy,
      supabase: options.supabase,
    });
    if (budget.allowed) {
      const gemRes = await researchBookWithGemini({
        isbn13: options.captured.isbn13,
        knownTitle: options.captured.title,
        knownAuthor: options.captured.authors?.[0],
        knownPublisher: options.captured.publisher,
        knownEdition: options.captured.edition,
        missingFields: [
          "Subtitle",
          "ISBN-13",
          "ISBN-10",
          "All Authors",
          "Page Count",
          "Edition",
          "Volume",
          "Publisher Name",
          "Publication Year",
          "Publisher Place",
          "Subjects",
          "Keywords",
        ],
        queries,
        signal: options.signal,
        quotaContext: { supabase: options.supabase, mode: policy.mode },
      });
      if (gemRes.status !== "skipped") void logProviderUsage({
        provider: "gemini_research",
        mode: policy.mode,
        operation: "secondary_image_search",
        querySummary: primaryQuery,
        status: gemRes.status,
        billable: false,
        actorId: options.actorId,
        supabase: options.supabase,
      });
      if (gemRes.metadata) {
        rawMatches.push({
          meta: gemRes.metadata,
          url: gemRes.sourceReferences[0]?.url,
        });
      }
      providerStatuses.push({
        provider: "gemini_research",
        label: "Gemini AI Research",
        status:
          gemRes.errorCategory === "rate_limit" || gemRes.errorCategory === "permission_or_quota"
            ? "quota_exceeded"
            : gemRes.errorCategory === "auth_error"
              ? "auth_error"
              : gemRes.errorCategory === "invalid_request"
                ? "invalid_request"
                : gemRes.errorCategory === "server_error"
                  ? "server_error"
                  : toProviderStatusValue(gemRes.status),
        httpStatus: gemRes.httpStatus,
        errorCategory: gemRes.errorCategory,
        message: gemRes.error,
      });
    }
  }

  // OpenAI Secondary Research (Advanced AI Mode only)
  if (cfg.enableOpenaiSearch && cfg.openaiApiKey) {
    const budget = await canUseProviderWithinBudget({
      provider: "openai_research",
      billable: true,
      policy,
      supabase: options.supabase,
    });
    if (budget.allowed) {
      const oaiRes = await researchBookWithOpenAI({
        isbn13: options.captured.isbn13,
        knownTitle: options.captured.title,
        knownAuthor: options.captured.authors?.[0],
        knownPublisher: options.captured.publisher,
        knownEdition: options.captured.edition,
        missingFields: [
          "Subtitle",
          "ISBN-13",
          "ISBN-10",
          "All Authors",
          "Page Count",
          "Edition",
          "Volume",
          "Publisher Name",
          "Publication Year",
          "Publisher Place",
          "Subjects",
          "Keywords",
        ],
        queries,
        signal: options.signal,
      });
      void logProviderUsage({
        provider: "openai_research",
        mode: policy.mode,
        operation: "secondary_image_search",
        querySummary: primaryQuery,
        status: oaiRes.status,
        billable: true,
        actorId: options.actorId,
        supabase: options.supabase,
      });
      if (oaiRes.metadata) {
        rawMatches.push({
          meta: oaiRes.metadata,
          url: oaiRes.sourceReferences[0]?.url,
        });
      }
      providerStatuses.push({
        provider: "openai_research",
        label: "OpenAI Web Research",
        status: toProviderStatusValue(oaiRes.status),
        message: oaiRes.error,
      });
    }
  }

  // Score initial matches against physical/entered reference; if ISBN was newly discovered during
  // Title+Author search, enrich via Open Library Edition & LoC/Crossref/WorldCat/IA for complete fields.
  const verdictRank = {
    exact_edition_match: 0,
    partial_match: 1,
    unverified: 2,
    edition_mismatch: 3,
  };

  if (options.deepEnrich && !options.captured.isbn13 && !options.signal?.aborted) {
    const preScored = rawMatches
      .map((item) => evaluateEditionMatch(item.meta, options.captured, item.url))
      .sort((a, b) => verdictRank[a.verdict] - verdictRank[b.verdict]);
    const discoveredIsbn = preScored.find(
      (c) => c.verdict !== "edition_mismatch" && c.metadata.isbn_13
    )?.metadata.isbn_13;

    if (discoveredIsbn) {
      const [olByIsbn, gbByIsbn, extraCat] = await Promise.all([
        lookupOpenLibraryByIsbn(discoveredIsbn),
        lookupGoogleBooksByIsbn(discoveredIsbn),
        searchAdditionalCatalogues({
          isbn13: discoveredIsbn,
          isbn10: null,
          signal: options.signal,
        }),
      ]);
      if (olByIsbn.metadata) {
        rawMatches.push({
          meta: olByIsbn.metadata,
          url: `https://openlibrary.org/isbn/${discoveredIsbn}`,
        });
      }
      if (gbByIsbn.metadata) {
        rawMatches.push({
          meta: gbByIsbn.metadata,
          url: `https://books.google.com/books?vid=ISBN${discoveredIsbn}`,
        });
      }
      for (const c of extraCat.candidates) {
        rawMatches.push({ meta: c.metadata, url: c.sourceUrl });
      }
    }
  }

  // Deduplicate & score against entered / physical captured edition
  const seen = new Set<string>();
  const evaluated: SecondarySearchCandidate[] = [];

  for (const item of rawMatches) {
    const key = `${item.meta.isbn_13 ?? ""}::${item.meta.title.toLowerCase()}::${item.meta.publisher_name?.toLowerCase() ?? ""}::${item.meta.metadata_source}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const scored = evaluateEditionMatch(item.meta, options.captured, item.url);
    scored.bookId = item.bookId;
    evaluated.push(scored);
  }

  evaluated.sort((a, b) => verdictRank[a.verdict] - verdictRank[b.verdict]);

  // Never auto-accept weak unverified or edition-mismatched results over reliable physical-book evidence
  const anchor =
    evaluated.find(
      (c) => c.mismatchReasons.length === 0 &&
        (c.verdict === "exact_edition_match" || c.verdict === "partial_match")
    ) ?? null;
  const mergeGroup: ProvenanceCandidate[] = anchor
    ? evaluated
        .filter(
          (c) =>
            c.mismatchReasons.length === 0 &&
            (c.verdict === "exact_edition_match" || c.verdict === "partial_match") &&
            isSameBookAsAnchor(anchor.metadata, c.metadata)
        )
        .map((c) => ({
          metadata: c.metadata,
          sourceUrl: c.sourceUrl ?? c.metadata.sourceUrls?.[0]?.url,
          evidence: c.matchReasons.join("; ") || c.metadata.description || undefined,
          isVerifiedSource:
            c.metadata.metadata_source === "local_db" ||
            c.metadata.metadata_source === "open_library" ||
            c.metadata.metadata_source === "library_of_congress" ||
            c.metadata.metadata_source === "worldcat",
        }))
    : [];

  const aggregated = aggregateDiscoveryMetadata(mergeGroup);
  let mergedMetadata = aggregated.metadata;
  if (mergedMetadata) {
    const { metadata: corrected } = await applyPermanentCorrectionMemory({
      metadata: mergedMetadata,
      isbn13: mergedMetadata.isbn_13 ?? options.captured.isbn13,
      edition: mergedMetadata.edition ?? options.captured.edition,
      supabase: options.supabase,
    });
    const anomalyIssues = inspectMetadataAnomalies({
      title: corrected.title,
      subtitle: corrected.subtitle,
      authors: corrected.authors,
      publisherName: corrected.publisher_name,
      publisherYear: corrected.publisher_year,
      reprintYear: corrected.reprint_year,
      isbn13: corrected.isbn_13,
    });
    const hasAnomalyErrors = anomalyIssues.some((i) => i.severity === "error");
    const pass2 = await verifyBookMetadataTwoPass({
      metadata: {
        ...corrected,
        extractionVersion: corrected.extractionVersion ?? METADATA_EXTRACTION_VERSION,
      },
      onlineCandidates: mergeGroup.map((m) => m.metadata),
      sourceReferences: aggregated.sourceReferences,
      hasPhysicalImages: Boolean(options.captured.title && !options.captured.isbn13),
      skipAiCall:
        !hasAnomalyErrors &&
        corrected.conflicts.length === 0 &&
        aggregated.sourceReferences.length > 0,
      supabase: options.supabase,
      actorId: options.actorId,
      signal: options.signal,
    });
    mergedMetadata = pass2.metadata;
  }

  return {
    queriesExecuted: queries,
    candidates: evaluated,
    mergedMetadata,
    fieldProvenance: mergedMetadata?.fieldProvenance ?? aggregated.fieldProvenance,
    sourceReferences: aggregated.sourceReferences,
    providerStatuses,
    warnings: Array.from(new Set(warnings)),
    operatingMode: policy.mode,
  };
}
