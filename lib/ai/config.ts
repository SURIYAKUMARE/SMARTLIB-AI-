import type { AiOperatingMode, MetadataSource, ProviderAvailability } from "@/types";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface ServerAiConfig {
  googleBooksApiKey: string;
  geminiApiKey: string;
  geminiModel: string;
  openaiApiKey: string;
  openaiModel: string;
  googleSearchApiKey: string;
  googleSearchEngineId: string;
  isbndbApiKey: string;
  worldcatApiKey: string;
  indcatEndpoint: string;
  enableGeminiSearch: boolean;
  enableOpenaiSearch: boolean;
  enableGoogleSearch: boolean;
  enableIsbndb: boolean;
  enableWorldcat: boolean;
  enableIndcat: boolean;
  maxFieldResearchQueries: number;
  researchTimeoutMs: number;
}

function parseBoolEnv(val: string | undefined, defaultVal: boolean): boolean {
  if (val === undefined || val.trim() === "") return defaultVal;
  return ["1", "true", "yes", "on"].includes(val.trim().toLowerCase());
}

/**
 * Strips whitespace, accidental surrounding quotes (`"..."` / `'...'`), and literal
 * `\r`/`\n` escapes so pasted dashboard environment secrets never trigger HTTP 400.
 */
export function cleanEnvKey(raw?: string): string {
  if (!raw) return "";
  let s = raw.replace(/\\r|\\n/g, "").trim();
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

function normalizeGeminiModel(raw?: string): string {
  const cleaned = cleanEnvKey(raw).replace(/^models\//i, "").trim();
  if (!cleaned) return "gemini-2.5-flash";
  const retiredMap: Record<string, string> = {
    "gemini-pro": "gemini-2.5-flash",
    "gemini-pro-vision": "gemini-2.5-flash",
    "gemini-1.0-pro": "gemini-2.5-flash",
    "gemini-1.5-flash": "gemini-2.5-flash",
    "gemini-1.5-flash-latest": "gemini-2.5-flash",
    "gemini-1.5-flash-8b": "gemini-3.1-flash-lite",
    "gemini-1.5-pro": "gemini-3.8-flash",
    "gemini-1.5-pro-latest": "gemini-3.8-flash",
    "gemini-2.0-flash": "gemini-2.5-flash",
    "gemini-2.5-pro": "gemini-3.8-flash",
  };
  return retiredMap[cleaned.toLowerCase()] ?? cleaned;
}

/**
 * Strictly server-side environment reader for external search & AI provider keys.
 * NEVER import this module from a `"use client"` file.
 */
export function getServerAiConfig(): ServerAiConfig {
  const maxQ = Number(process.env.MAX_FIELD_RESEARCH_QUERIES ?? 4);
  const timeoutMs = Number(process.env.RESEARCH_TIMEOUT_MS ?? 18000);
  return {
    googleBooksApiKey: cleanEnvKey(process.env.GOOGLE_BOOKS_API_KEY),
    geminiApiKey: cleanEnvKey(process.env.GEMINI_API_KEY),
    geminiModel: normalizeGeminiModel(process.env.GEMINI_MODEL),
    openaiApiKey: cleanEnvKey(process.env.OPENAI_API_KEY),
    openaiModel: cleanEnvKey(process.env.OPENAI_MODEL) || "gpt-4o-mini",
    googleSearchApiKey: cleanEnvKey(process.env.GOOGLE_SEARCH_API_KEY),
    googleSearchEngineId: cleanEnvKey(process.env.GOOGLE_SEARCH_ENGINE_ID),
    isbndbApiKey: cleanEnvKey(process.env.ISBNDB_API_KEY),
    worldcatApiKey: cleanEnvKey(process.env.WORLDCAT_API_KEY),
    indcatEndpoint: cleanEnvKey(process.env.INFLIBNET_INDCAT_ENDPOINT),
    enableGeminiSearch: parseBoolEnv(process.env.ENABLE_GEMINI_SEARCH, true),
    enableOpenaiSearch: parseBoolEnv(process.env.ENABLE_OPENAI_SEARCH, false),
    enableGoogleSearch: parseBoolEnv(process.env.ENABLE_GOOGLE_SEARCH, true),
    enableIsbndb: parseBoolEnv(process.env.ENABLE_ISBNDB, false),
    enableWorldcat: parseBoolEnv(process.env.ENABLE_WORLDCAT, true),
    enableIndcat: parseBoolEnv(process.env.ENABLE_INFLIBNET_INDCAT, false),
    maxFieldResearchQueries: Number.isFinite(maxQ) && maxQ > 0 ? Math.min(8, maxQ) : 4,
    researchTimeoutMs:
      Number.isFinite(timeoutMs) && timeoutMs >= 3000 ? Math.min(45000, timeoutMs) : 18000,
  };
}

export interface LibraryAiPolicy {
  mode: AiOperatingMode;
  advancedAiApproved: boolean;
  dailyPaidRequestLimit: number;
}

export async function getLibraryAiPolicy(
  supabase?: SupabaseClient | null
): Promise<LibraryAiPolicy> {
  if (!supabase) {
    return { mode: "free", advancedAiApproved: false, dailyPaidRequestLimit: 50 };
  }

  try {
    const { data } = await supabase
      .from("user_settings")
      .select("ai_mode, advanced_ai_approved, daily_paid_request_limit")
      .eq("scope", "library")
      .maybeSingle();

    const mode: AiOperatingMode =
      data?.ai_mode === "advanced_ai" && data?.advanced_ai_approved === true
        ? "advanced_ai"
        : "free";
    return {
      mode,
      advancedAiApproved: Boolean(data?.advanced_ai_approved),
      dailyPaidRequestLimit:
        typeof data?.daily_paid_request_limit === "number" && data.daily_paid_request_limit > 0
          ? data.daily_paid_request_limit
          : 50,
    };
  } catch {
    return { mode: "free", advancedAiApproved: false, dailyPaidRequestLimit: 50 };
  }
}

interface DailyUsageEntry {
  date: string;
  counts: Record<string, number>;
}

const memoryDailyUsage: DailyUsageEntry = {
  date: new Date().toISOString().slice(0, 10),
  counts: {},
};

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function getMemoryCount(provider: string): number {
  const today = todayKey();
  if (memoryDailyUsage.date !== today) {
    memoryDailyUsage.date = today;
    memoryDailyUsage.counts = {};
  }
  return memoryDailyUsage.counts[provider] ?? 0;
}

function incrementMemoryCount(provider: string): void {
  const today = todayKey();
  if (memoryDailyUsage.date !== today) {
    memoryDailyUsage.date = today;
    memoryDailyUsage.counts = {};
  }
  memoryDailyUsage.counts[provider] = (memoryDailyUsage.counts[provider] ?? 0) + 1;
}

export async function getDailyProviderUsageCount(
  provider: MetadataSource,
  supabase?: SupabaseClient | null
): Promise<number> {
  const mem = getMemoryCount(provider);
  if (!supabase) return mem;

  try {
    const since = `${todayKey()}T00:00:00.000Z`;
    const { count } = await supabase
      .from("provider_usage_logs")
      .select("id", { count: "exact", head: true })
      .eq("provider", provider)
      .gte("created_at", since);

    return Math.max(mem, count ?? 0);
  } catch {
    return mem;
  }
}

export async function canUseProviderWithinBudget(options: {
  provider: MetadataSource;
  billable: boolean;
  policy: LibraryAiPolicy;
  supabase?: SupabaseClient | null;
}): Promise<{ allowed: boolean; reason?: string }> {
  const { provider, billable, policy, supabase } = options;

  if (billable && (policy.mode !== "advanced_ai" || !policy.advancedAiApproved)) {
    return {
      allowed: false,
      reason: "Disabled in Free Mode (requires Administrator approval in Advanced AI Mode).",
    };
  }

  const used = await getDailyProviderUsageCount(provider, supabase);
  const limit = billable ? policy.dailyPaidRequestLimit : 1000;
  if (used >= limit) {
    return {
      allowed: false,
      reason: `Daily request budget reached (${used}/${limit}).`,
    };
  }

  return { allowed: true };
}

export async function logProviderUsage(options: {
  provider: MetadataSource;
  mode: AiOperatingMode;
  operation: string;
  querySummary: string;
  status: string;
  billable: boolean;
  responseTimeMs?: number;
  actorId?: string | null;
  supabase?: SupabaseClient | null;
}): Promise<void> {
  incrementMemoryCount(options.provider);
  if (!options.supabase) return;

  try {
    await options.supabase.from("provider_usage_logs").insert({
      provider: options.provider,
      mode: options.mode,
      operation: options.operation,
      query_summary: options.querySummary.slice(0, 240),
      status: options.status,
      billable: options.billable,
      response_time_ms: options.responseTimeMs ?? null,
      actor_id: options.actorId ?? null,
    });
  } catch {
    // Non-blocking audit logging
  }
}

export async function buildProviderAvailabilityList(
  supabase?: SupabaseClient | null
): Promise<{ policy: LibraryAiPolicy; providers: ProviderAvailability[] }> {
  const cfg = getServerAiConfig();
  const policy = await getLibraryAiPolicy(supabase);

  const [gbCount, olCount, gsCount, gemCount, oaiCount] = await Promise.all([
    getDailyProviderUsageCount("google_books", supabase),
    getDailyProviderUsageCount("open_library", supabase),
    getDailyProviderUsageCount("google_search", supabase),
    getDailyProviderUsageCount("gemini_research", supabase),
    getDailyProviderUsageCount("openai_research", supabase),
  ]);

  const paidAllowed = policy.mode === "advanced_ai" && policy.advancedAiApproved;

  const providers: ProviderAvailability[] = [
    {
      provider: "local_db",
      label: "Local Database",
      configured: Boolean(supabase),
      enabled: true,
      billable: false,
      requiresAdminApproval: false,
      state: supabase ? "ready" : "missing_key",
      dailyUsed: 0,
      dailyLimit: 99999,
      note: "Supabase verified books, barcode_mappings, and ISBN cache",
    },
    {
      provider: "google_books",
      label: "Google Books",
      configured: true,
      enabled: true,
      billable: false,
      requiresAdminApproval: false,
      state: "ready",
      dailyUsed: gbCount,
      dailyLimit: 1000,
      note: cfg.googleBooksApiKey
        ? "Using server GOOGLE_BOOKS_API_KEY"
        : "Public unauthenticated quota",
    },
    {
      provider: "open_library",
      label: "Open Library",
      configured: true,
      enabled: true,
      billable: false,
      requiresAdminApproval: false,
      state: "ready",
      dailyUsed: olCount,
      dailyLimit: 1000,
      note: "Open Library books, editions, authors, and works endpoints",
    },
    {
      provider: "google_search",
      label: "Google Web Search",
      configured: Boolean(cfg.googleSearchApiKey && cfg.googleSearchEngineId),
      enabled: cfg.enableGoogleSearch,
      billable: true,
      requiresAdminApproval: true,
      state: !cfg.enableGoogleSearch
        ? "disabled"
        : !(cfg.googleSearchApiKey && cfg.googleSearchEngineId)
          ? "missing_key"
          : !paidAllowed
            ? "admin_approval_required"
            : gsCount >= policy.dailyPaidRequestLimit
              ? "quota_exhausted"
              : "ready",
      dailyUsed: gsCount,
      dailyLimit: policy.dailyPaidRequestLimit,
      note:
        cfg.googleSearchApiKey && cfg.googleSearchEngineId
          ? "Google Custom Search JSON API configured"
          : "Using Gemini Search grounding fallback when Gemini is configured",
    },
    {
      provider: "gemini_research",
      label: "Gemini AI Research",
      configured: Boolean(cfg.geminiApiKey),
      enabled: cfg.enableGeminiSearch,
      billable: false,
      requiresAdminApproval: false,
      model: cfg.geminiModel,
      state: !cfg.enableGeminiSearch
        ? "disabled"
        : !cfg.geminiApiKey
          ? "missing_key"
          : gemCount >= 1000
            ? "quota_exhausted"
            : "ready",
      dailyUsed: gemCount,
      dailyLimit: 1000,
      note: cfg.geminiApiKey
        ? `Google Search grounding (${cfg.geminiModel})`
        : "Set GEMINI_API_KEY to enable grounded research and vision",
    },
    {
      provider: "openai_research",
      label: "OpenAI Research",
      configured: Boolean(cfg.openaiApiKey),
      enabled: cfg.enableOpenaiSearch,
      billable: true,
      requiresAdminApproval: true,
      model: cfg.openaiModel,
      state: !cfg.enableOpenaiSearch
        ? "disabled"
        : !cfg.openaiApiKey
          ? "missing_key"
          : !paidAllowed
            ? "admin_approval_required"
            : oaiCount >= policy.dailyPaidRequestLimit
              ? "quota_exhausted"
              : "ready",
      dailyUsed: oaiCount,
      dailyLimit: policy.dailyPaidRequestLimit,
      note: cfg.openaiApiKey
        ? `Responses API web_search (${cfg.openaiModel})`
        : "Set OPENAI_API_KEY and ENABLE_OPENAI_SEARCH=true",
    },
    {
      provider: "worldcat",
      label: "OCLC WorldCat",
      configured: Boolean(cfg.worldcatApiKey),
      enabled: cfg.enableWorldcat,
      billable: false,
      requiresAdminApproval: false,
      state: !cfg.enableWorldcat
        ? "disabled"
        : !cfg.worldcatApiKey
          ? "missing_key"
          : "ready",
      dailyUsed: 0,
      dailyLimit: 500,
      note: cfg.worldcatApiKey
        ? "WorldCat Metadata/Discovery API configured"
        : "Optional WORLDCAT_API_KEY not set (using LoC/OpenLibrary/Crossref)",
    },
    {
      provider: "isbndb",
      label: "ISBNdb Book Database",
      configured: Boolean(cfg.isbndbApiKey),
      enabled: cfg.enableIsbndb,
      billable: true,
      requiresAdminApproval: true,
      state: !cfg.enableIsbndb
        ? "disabled"
        : !cfg.isbndbApiKey
          ? "missing_key"
          : !paidAllowed
            ? "admin_approval_required"
            : "ready",
      dailyUsed: 0,
      dailyLimit: policy.dailyPaidRequestLimit,
      note: cfg.isbndbApiKey
        ? "ISBNdb API v2 configured"
        : "Optional paid ISBNdb API key not set",
    },
    {
      provider: "inflibnet_indcat",
      label: "INFLIBNET IndCat",
      configured: Boolean(cfg.indcatEndpoint),
      enabled: cfg.enableIndcat,
      billable: false,
      requiresAdminApproval: false,
      state: !cfg.enableIndcat
        ? "disabled"
        : !cfg.indcatEndpoint
          ? "missing_key"
          : "ready",
      dailyUsed: 0,
      dailyLimit: 500,
      note: cfg.indcatEndpoint
        ? "Authorized IndCat institutional endpoint configured"
        : "Optional INFLIBNET_INDCAT_ENDPOINT not set (falls back to Library of Congress/OpenLibrary)",
    },
    {
      provider: "ocr",
      label: "Tesseract.js OCR",
      configured: true,
      enabled: true,
      billable: false,
      requiresAdminApproval: false,
      state: "ready",
      dailyUsed: 0,
      dailyLimit: 99999,
      note: "Free offline client-side OCR (works without AI keys)",
    },
  ];

  return { policy, providers };
}
