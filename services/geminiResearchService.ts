import { z } from "zod";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AiOperatingMode, NormalizedBookMetadata, ProviderErrorCategory, SourceReference } from "@/types";
import { getServerAiConfig } from "@/lib/ai/config";
import { callGeminiGenerateContent } from "@/services/geminiClient";
import { extractYear, normalizeTextList } from "@/lib/metadata/normalize";
import { normalizeIsbn } from "@/services/isbnValidator";
import { hasSupportingEvidence, sanitizeUntrustedText, verifyBarcodeCandidate } from "@/services/metadataVerifier";
import { containsIsbnPattern, sanitizeAuthorCandidates } from "@/lib/metadata/fieldGuards";

export interface GeminiResearchResult {
  status: "found" | "partial_match" | "not_found" | "unavailable" | "api_error" | "skipped";
  metadata: NormalizedBookMetadata | null;
  sourceReferences: SourceReference[];
  searchQueries: string[];
  httpStatus?: number;
  errorCategory?: ProviderErrorCategory;
  modelUsed?: string;
  error?: string;
}

const GROUNDING_COOLDOWN_OPERATION = "grounding_cooldown";
const DEFAULT_GROUNDING_COOLDOWN_MS = 90_000;
let localGroundingCooldown: { scope: string; until: number } | undefined;

async function readGroundingCooldown(scope: string, supabase?: SupabaseClient | null): Promise<number> {
  if (localGroundingCooldown?.scope === scope && localGroundingCooldown.until > Date.now()) {
    return localGroundingCooldown.until;
  }
  if (!supabase) return 0;
  try {
    const { data } = await supabase.from("provider_usage_logs")
      .select("query_summary")
      .eq("provider", "gemini_research")
      .eq("operation", GROUNDING_COOLDOWN_OPERATION)
      .like("query_summary", `${scope}:%`)
      .order("created_at", { ascending: false })
      .limit(1)
      .abortSignal(AbortSignal.timeout(2_500))
      .maybeSingle();
    const until = Number(data?.query_summary?.slice(scope.length + 1));
    if (Number.isFinite(until) && until > Date.now()) {
      localGroundingCooldown = { scope, until };
      return until;
    }
  } catch {
    // The process-local cooldown remains usable if the shared log is unavailable.
  }
  return 0;
}

async function recordGroundingCooldown(scope: string, until: number, context?: { supabase?: SupabaseClient | null; mode: AiOperatingMode }): Promise<void> {
  localGroundingCooldown = { scope, until };
  if (!context?.supabase) return;
  try {
    await context.supabase.from("provider_usage_logs").insert({
      provider: "gemini_research",
      mode: context.mode,
      operation: GROUNDING_COOLDOWN_OPERATION,
      query_summary: `${scope}:${until}`,
      status: "quota_exceeded",
    }).abortSignal(AbortSignal.timeout(2_500));
  } catch {
    // The current instance can still back off using the process-local cooldown.
  }
}

const geminiGroundedJsonSchema = z.object({
  identified: z.boolean().optional(),
  title: z.string().nullable().optional(),
  subtitle: z.string().nullable().optional(),
  authors: z.array(z.string()).optional().default([]),
  isbn13: z.string().nullable().optional(),
  isbn10: z.string().nullable().optional(),
  publisherName: z.string().nullable().optional(),
  publisherYear: z.string().nullable().optional(),
  publisherPlace: z.string().nullable().optional(),
  edition: z.string().nullable().optional(),
  volume: z.string().nullable().optional(),
  pageCount: z.number().int().positive().nullable().optional(),
  subjects: z.array(z.string()).optional().default([]),
  keywords: z.array(z.string()).optional().default([]),
  evidenceSummary: z.string().nullable().optional(),
  sourceUrls: z.array(z.string()).optional().default([]),
});

function extractJsonBlock(rawText: string): Record<string, unknown> | null {
  const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() || rawText.trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Level 4 & Secondary Research via Gemini API with Google Search Grounding (`google_search`).
 * Rejects ungrounded/memory-only claims lacking verifiable web chunk references.
 */
export async function researchBookWithGemini(options: {
  rawBarcode?: string;
  isbn13?: string | null;
  isbn10?: string | null;
  knownTitle?: string | null;
  knownAuthor?: string | null;
  knownPublisher?: string | null;
  knownEdition?: string | null;
  missingFields?: string[];
  queries?: string[];
  signal?: AbortSignal;
  quotaContext?: { supabase?: SupabaseClient | null; mode: AiOperatingMode };
}): Promise<GeminiResearchResult> {
  const cfg = getServerAiConfig();
  if (!cfg.enableGeminiSearch) {
    return {
      status: "skipped",
      metadata: null,
      sourceReferences: [],
      searchQueries: [],
      error: "ENABLE_GEMINI_SEARCH is false.",
    };
  }

  if (!cfg.geminiApiKey) {
    return {
      status: "unavailable",
      metadata: null,
      sourceReferences: [],
      searchQueries: [],
      error: "GEMINI_API_KEY is not configured.",
    };
  }

  const scope = createHash("sha256").update(cfg.geminiApiKey).digest("hex").slice(0, 24);
  const retryAt = await readGroundingCooldown(scope, options.quotaContext?.supabase);
  if (retryAt > Date.now()) {
    return {
      status: "skipped",
      metadata: null,
      sourceReferences: [],
      searchQueries: [],
      httpStatus: 429,
      errorCategory: "rate_limit",
      error: "Gemini web search is cooling down after a quota limit. Catalogue lookup and photo OCR remain available.",
    };
  }

  const prompt = [
    "You are performing evidence-based bibliographic catalog research using Google Search grounding.",
    options.isbn13 ? `Target ISBN-13: ${options.isbn13}` : "",
    options.isbn10 ? `Target ISBN-10: ${options.isbn10}` : "",
    options.rawBarcode ? `Scanned Barcode: ${options.rawBarcode}` : "",
    options.knownTitle ? `Known/Cover Title: ${options.knownTitle}` : "",
    options.knownAuthor ? `Known/Cover Author: ${options.knownAuthor}` : "",
    options.knownPublisher ? `Known/Cover Publisher: ${options.knownPublisher}` : "",
    options.knownEdition ? `Known/Cover Edition: ${options.knownEdition}` : "",
    options.missingFields?.length ? `Missing Fields Requested: ${options.missingFields.join(", ")}` : "",
    options.queries?.length ? `Suggested search queries: ${options.queries.join(" | ")}` : "",
    "STRICT VERIFICATION RULES:",
    "1. Search the web via Google Search grounding before answering. NEVER rely on model memory alone.",
    options.isbn13 || options.isbn10 || options.rawBarcode
      ? "2. If no authoritative web evidence confirms this exact ISBN/edition, set identified=false and return null fields."
      : "2. Find the matching authoritative edition for the given Title and/or Author (matching Edition/Publisher if provided) and retrieve all verifiable bibliographic fields (including ISBN-13, ISBN-10, subtitle, all authors, publisher name, year, place, edition, volume, page count, subjects, keywords). If no authoritative web evidence confirms the book, set identified=false.",
    "3. Put ONLY the main book title in `title` (never author names, publishers, ISBNs, or promotional slogans). Preserve original spelling and Tamil/Hindi script without translating.",
    "4. Put ONLY primary authors in `authors` (never editors, translators, reviewers, publishers, or years). Put the edition publication year (NOT reprint year) in `publisherYear`.",
    "5. NEVER invent missing fields (set missing fields to null or []).",
    "6. Return ONLY valid JSON inside a ```json block matching:",
    '{ "identified": boolean, "title": string|null, "subtitle": string|null, "authors": string[], "isbn13": string|null, "isbn10": string|null, "publisherName": string|null, "publisherYear": string|null, "publisherPlace": string|null, "edition": string|null, "volume": string|null, "pageCount": number|null, "subjects": string[], "keywords": string[], "evidenceSummary": string|null, "sourceUrls": string[] }',
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const deadline = AbortSignal.timeout(15_000);
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    const res = await callGeminiGenerateContent({
      apiKey: cfg.geminiApiKey,
      primaryModel: cfg.geminiModel,
      signal,
      timeoutMs: 12_000,
      stopOnRateLimit: true,
      buildBody: () => ({
        contents: [{ parts: [{ text: prompt }] }],
        // Note: Do NOT set responseMimeType: "application/json" alongside google_search grounding tool
        tools: [{ google_search: {} }],
      }),
    });

    if (!res.ok || !res.data) {
      if (res.httpStatus === 429) {
        await recordGroundingCooldown(scope, Date.now() + (res.retryAfterMs ?? DEFAULT_GROUNDING_COOLDOWN_MS), options.quotaContext);
      }
      return {
        status: "api_error",
        metadata: null,
        sourceReferences: [],
        searchQueries: [],
        httpStatus: res.httpStatus,
        errorCategory: res.errorCategory,
        modelUsed: res.model,
        error: res.httpStatus === 429
          ? "Google returned a Gemini web search quota limit (429). Catalogue lookup and photo OCR remain available."
          : res.error ?? `Gemini API returned HTTP ${res.httpStatus}.`,
      };
    }

    const payload = res.data as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
        groundingMetadata?: {
          webSearchQueries?: string[];
          groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
        };
      }>;
    };

    const candidate = payload.candidates?.[0];
    const rawText = (candidate?.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("\n");
    const groundingChunks = candidate?.groundingMetadata?.groundingChunks ?? [];
    const searchQueries = candidate?.groundingMetadata?.webSearchQueries ?? [];

    const chunkRefs: SourceReference[] = [];
    for (const chunk of groundingChunks) {
      const uri = chunk.web?.uri?.trim();
      if (!uri || !/^https?:\/\//i.test(uri)) continue;
      chunkRefs.push({
        provider: "gemini_research",
        label: sanitizeUntrustedText(chunk.web?.title ?? "Google Grounding Source", 120) || "Web Source",
        url: uri,
        title: sanitizeUntrustedText(chunk.web?.title ?? "", 160) || undefined,
        retrievedAt: new Date().toISOString(),
      });
    }

    const jsonObj = extractJsonBlock(rawText);
    const parsed = jsonObj ? geminiGroundedJsonSchema.safeParse(jsonObj) : null;
    if (!parsed?.success || parsed.data.identified === false || !parsed.data.title?.trim()) {
      return {
        status: "not_found",
        metadata: null,
        sourceReferences: chunkRefs,
        searchQueries,
      };
    }

    const g = parsed.data;
    for (const u of g.sourceUrls) {
      if (/^https?:\/\//i.test(u.trim()) && !chunkRefs.some((r) => r.url === u.trim())) {
        chunkRefs.push({
          provider: "gemini_research",
          label: "Grounded Web Citation",
          url: u.trim(),
          retrievedAt: new Date().toISOString(),
        });
      }
    }

    // Reject answers backed solely by LLM memory with zero grounding citations
    if (!hasSupportingEvidence({ sourceUrls: chunkRefs })) {
      return {
        status: "not_found",
        metadata: null,
        sourceReferences: [],
        searchQueries,
        error: "Gemini response had no verifiable web source citations and was discarded.",
      };
    }

    const normIsbn = g.isbn13
      ? normalizeIsbn(g.isbn13)
      : g.isbn10
        ? normalizeIsbn(g.isbn10)
        : null;

    const cleanTitle = sanitizeUntrustedText(g.title, 350);
    if (!cleanTitle || containsIsbnPattern(cleanTitle)) {
      return { status: "not_found", metadata: null, sourceReferences: chunkRefs, searchQueries };
    }

    const publisherName = sanitizeUntrustedText(g.publisherName, 200);
    const authors = sanitizeAuthorCandidates(
      g.authors.map((a) => sanitizeUntrustedText(a, 120) ?? "").filter(Boolean),
      { publisherName }
    ).authors;
    const publisherYear = extractYear(g.publisherYear ?? "");
    const publisherPlace = sanitizeUntrustedText(g.publisherPlace, 120);
    const edition = sanitizeUntrustedText(g.edition, 100);
    const volume = sanitizeUntrustedText(g.volume, 80);
    const subjects = normalizeTextList(
      g.subjects.map((s) => sanitizeUntrustedText(s, 100) ?? "").filter(Boolean)
    );
    const keywords = normalizeTextList([
      ...g.keywords.map((k) => sanitizeUntrustedText(k, 80) ?? "").filter(Boolean),
      ...subjects,
    ]);

    const fieldSources: Record<string, "gemini_research"> = { title: "gemini_research" };
    if (g.subtitle) fieldSources.subtitle = "gemini_research";
    if (authors.length > 0) fieldSources.authors = "gemini_research";
    if (publisherName) fieldSources.publisher_name = "gemini_research";
    if (publisherYear) fieldSources.publisher_year = "gemini_research";
    if (publisherPlace) fieldSources.publisher_place = "gemini_research";
    if (edition) fieldSources.edition = "gemini_research";
    if (volume) fieldSources.volume = "gemini_research";
    if (g.pageCount) fieldSources.page_count = "gemini_research";
    if (subjects.length > 0) fieldSources.subjects = "gemini_research";
    if (keywords.length > 0) fieldSources.keywords = "gemini_research";

    const metadata: NormalizedBookMetadata = {
      isbn_13: normIsbn?.isValid ? normIsbn.isbn13 : options.isbn13 ?? null,
      isbn_10: normIsbn?.isValid ? normIsbn.isbn10 : options.isbn10 ?? null,
      title: cleanTitle,
      subtitle: sanitizeUntrustedText(g.subtitle, 250),
      authors,
      page_count: g.pageCount ?? null,
      edition,
      volume,
      publisher_name: publisherName,
      publisher_year: publisherYear,
      publisher_place: publisherPlace,
      subjects,
      keywords,
      description: sanitizeUntrustedText(g.evidenceSummary, 400),
      language: null,
      cover_url: null,
      metadata_source: "gemini_research",
      field_sources: fieldSources,
      conflicts: [],
      sourceUrls: chunkRefs,
    };

    const verify = verifyBarcodeCandidate(
      metadata,
      options.isbn13,
      options.isbn10,
      true,
      chunkRefs
    );
    if (!verify.accepted) {
      return {
        status: "not_found",
        metadata: null,
        sourceReferences: chunkRefs,
        searchQueries,
        error: verify.reason,
      };
    }

    const complete = Boolean(metadata.title && metadata.authors.length > 0 && metadata.publisher_name);
    return {
      status: complete ? "found" : "partial_match",
      metadata,
      sourceReferences: chunkRefs,
      searchQueries,
    };
  } catch (err) {
    return {
      status: "api_error",
      metadata: null,
      sourceReferences: [],
      searchQueries: [],
      error: err instanceof Error ? err.message : "Gemini research request failed.",
    };
  }
}
