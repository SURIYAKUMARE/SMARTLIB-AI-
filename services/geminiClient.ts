import type { ProviderErrorCategory } from "@/types";
import { cleanEnvKey } from "@/lib/ai/config";

export const GEMINI_WORKING_FALLBACK_MODELS = [
  "gemini-2.5-flash",
  "gemini-3.8-flash",
  "gemini-flash-latest",
  "gemini-3.1-flash-lite",
] as const;

const DEPRECATED_GEMINI_MODEL_MAP: Record<string, string> = {
  "gemini-pro": "gemini-2.5-flash",
  "gemini-pro-vision": "gemini-2.5-flash",
  "gemini-1.0-pro": "gemini-2.5-flash",
  "gemini-1.0-pro-vision": "gemini-2.5-flash",
  "gemini-1.5-flash": "gemini-2.5-flash",
  "gemini-1.5-flash-latest": "gemini-2.5-flash",
  "gemini-1.5-flash-001": "gemini-2.5-flash",
  "gemini-1.5-flash-002": "gemini-2.5-flash",
  "gemini-1.5-flash-8b": "gemini-3.1-flash-lite",
  "gemini-1.5-pro": "gemini-3.8-flash",
  "gemini-1.5-pro-latest": "gemini-3.8-flash",
  "gemini-1.5-pro-001": "gemini-3.8-flash",
  "gemini-1.5-pro-002": "gemini-3.8-flash",
  "gemini-2.0-flash": "gemini-2.5-flash",
  "gemini-2.5-pro": "gemini-3.8-flash",
};

/**
 * Strips any `models/` prefix and automatically maps retired Gemini 1.0/1.5 names
 * onto currently active Gemini 2.x models.
 */
export function normalizeGeminiModelName(raw?: string | null): string {
  const cleaned = cleanEnvKey(raw ?? "").replace(/^models\//i, "").trim();
  if (!cleaned) return "gemini-2.5-flash";
  const mapped = DEPRECATED_GEMINI_MODEL_MAP[cleaned.toLowerCase()];
  return mapped ?? cleaned;
}

/**
 * Ordered deduplicated fallback chain of active Gemini models for Vision, Reasoning, and Search Grounding.
 */
export function getGeminiCandidateModels(primaryModel?: string | null): string[] {
  const first = normalizeGeminiModelName(primaryModel);
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const m of [first, ...GEMINI_WORKING_FALLBACK_MODELS]) {
    if (m && !seen.has(m)) {
      seen.add(m);
      ordered.push(m);
    }
  }
  return ordered;
}

export interface GeminiApiErrorPayload {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: Array<{ reason?: string; retryDelay?: string }>;
  };
}

export interface GeminiGenerateResult {
  ok: boolean;
  httpStatus: number;
  model: string;
  data?: Record<string, unknown>;
  errorCategory?: ProviderErrorCategory;
  error?: string;
  retryAfterMs?: number;
}

function getGeminiRetryDelay(response: Response, body: GeminiApiErrorPayload | null): number | undefined {
  const retryAfter = response.headers.get("retry-after");
  const headerDelay = retryAfter && /^\d+(?:\.\d+)?$/.test(retryAfter)
    ? Number(retryAfter) * 1000
    : retryAfter ? Date.parse(retryAfter) - Date.now() : 0;
  const retryInfo = body?.error?.details?.find((detail) => /^\d+(?:\.\d+)?s$/.test(detail.retryDelay ?? ""))?.retryDelay;
  const delay = Math.max(Number.isFinite(headerDelay) ? headerDelay : 0, retryInfo ? Number(retryInfo.slice(0, -1)) * 1000 : 0);
  return Number.isFinite(delay) && delay > 0 ? delay : undefined;
}

function classifyGeminiHttpError(
  httpStatus: number,
  body?: GeminiApiErrorPayload | null
): {
  category: ProviderErrorCategory;
  shouldTryNextModel: boolean;
  shouldRetryWithoutSchema: boolean;
  message: string;
} {
  const rawMsg = body?.error?.message?.trim() ?? "";
  const rpcStatus = body?.error?.status?.trim() ?? "";
  const reason = body?.error?.details?.[0]?.reason?.trim() ?? "";
  const combined = `${rawMsg} ${rpcStatus} ${reason}`.trim();

  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    rpcStatus === "PERMISSION_DENIED" ||
    reason === "ACCESS_DENIED" ||
    reason === "API_KEY_INVALID" ||
    /api\s*key\s*(?:not\s*valid|invalid|expired)|permission\s*denied/i.test(combined)
  ) {
    return {
      category: "auth_error",
      shouldTryNextModel: false,
      shouldRetryWithoutSchema: false,
      message: rawMsg
        ? `Gemini API key permission/auth error (HTTP ${httpStatus}): ${rawMsg}. Verify Generative Language API is enabled for GEMINI_API_KEY.`
        : `Gemini API authentication/permission denied (HTTP ${httpStatus}).`,
    };
  }

  if (httpStatus === 429 || rpcStatus === "RESOURCE_EXHAUSTED" || /quota|rate\s*limit/i.test(combined)) {
    return {
      category: "rate_limit",
      shouldTryNextModel: true,
      shouldRetryWithoutSchema: false,
      message: rawMsg
        ? `Gemini API quota exceeded (HTTP 429): ${rawMsg}`
        : "Gemini API quota exceeded (HTTP 429).",
    };
  }

  if (
    httpStatus === 404 ||
    rpcStatus === "NOT_FOUND" ||
    (httpStatus === 400 && /model|not\s+found|not\s+supported|deprecated/i.test(combined))
  ) {
    return {
      category: "invalid_request",
      shouldTryNextModel: true,
      shouldRetryWithoutSchema: false,
      message: rawMsg || `Gemini model unavailable (HTTP ${httpStatus}).`,
    };
  }

  if (
    httpStatus === 400 &&
    /schema|responseSchema|response_schema|responseMimeType|INVALID_ARGUMENT/i.test(combined)
  ) {
    return {
      category: "invalid_request",
      shouldTryNextModel: false,
      shouldRetryWithoutSchema: true,
      message: rawMsg || `Gemini rejected structured schema (HTTP 400).`,
    };
  }

  if (httpStatus >= 500) {
    return {
      category: "server_error",
      shouldTryNextModel: true,
      shouldRetryWithoutSchema: false,
      message: rawMsg || `Gemini service temporary error (HTTP ${httpStatus}).`,
    };
  }

  return {
    category: "invalid_request",
    shouldTryNextModel: false,
    shouldRetryWithoutSchema: false,
    message: rawMsg || `Gemini API returned HTTP ${httpStatus}.`,
  };
}

interface DiscoveredModelsCache {
  keyPrefix: string;
  expiresAt: number;
  models: string[];
}

let discoveredModelsCache: DiscoveredModelsCache | null = null;

/**
 * Fetches live generateContent-capable Gemini models for an API key cleanly (cached 10 minutes),
 * filtering out embedding/imagen/tts/robotics models so text/vision/search calls find working models.
 */
export async function listAvailableGeminiModels(
  apiKey: string,
  signal?: AbortSignal
): Promise<string[]> {
  if (!apiKey) return [];
  const keyPrefix = apiKey.slice(0, 10);
  if (
    discoveredModelsCache &&
    discoveredModelsCache.keyPrefix === keyPrefix &&
    discoveredModelsCache.expiresAt > Date.now()
  ) {
    return discoveredModelsCache.models;
  }

  try {
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models",
      { headers: { "x-goog-api-key": apiKey }, signal: signal ?? AbortSignal.timeout(6_000), cache: "no-store" }
    );
    if (!res.ok) return [];
    const body = (await res.json()) as {
      models?: Array<{
        name?: string;
        supportedGenerationMethods?: string[];
      }>;
    };

    const models = (body.models ?? [])
      .filter((m) => (m.supportedGenerationMethods ?? []).includes("generateContent"))
      .map((m) => (m.name ?? "").replace(/^models\//i, "").trim())
      .filter(
        (name) =>
          name.startsWith("gemini") &&
          !/embedding|imagen|veo|tts|audio|live|aqa|robotics|computer-use|-image(?:-|$)/i.test(name)
      );

    // Prefer flash / latest stable models first
    models.sort((a, b) => {
      const score = (n: string) =>
        (n.includes("2.5-flash") && !n.includes("lite") ? 100 : 0) +
        (n.includes("flash") && !n.includes("lite") ? 50 : 0) +
        (n.includes("3.") ? 40 : 0) +
        (n.includes("2.5") ? 30 : 0) +
        (n.includes("lite") ? 10 : 0);
      return score(b) - score(a);
    });

    discoveredModelsCache = {
      keyPrefix,
      expiresAt: Date.now() + 10 * 60 * 1000,
      models,
    };
    return models;
  } catch {
    return [];
  }
}

/**
 * Calls Gemini `generateContent` across the configured model, active fallback models, and
 * dynamically discovered available Gemini models if needed.
 * Handles 404/retired-model fallback, 429 per-model quota fallback, 400 schema fallback,
 * and immediate fail-fast with clear diagnostics on 401/403 API key restrictions.
 */
export async function callGeminiGenerateContent(options: {
  apiKey: string;
  primaryModel?: string | null;
  buildBody: (opts: { useSchema: boolean }) => Record<string, unknown>;
  signal?: AbortSignal;
  timeoutMs?: number;
  stripSchemaOn400?: boolean;
  stopOnRateLimit?: boolean;
}): Promise<GeminiGenerateResult> {
  const staticModels = getGeminiCandidateModels(options.primaryModel);
  const attempted = new Set<string>();
  const timeoutMs = options.timeoutMs ?? 20_000;

  let lastStatus = 502;
  let lastCategory: ProviderErrorCategory = "server_error";
  let lastError = "Gemini API request failed.";
  let lastModel = staticModels[0] ?? "gemini-2.5-flash";
  const quotaState: { first: { status: number; error: string; model: string } | null } = {
    first: null,
  };

  const tryCandidateList = async (candidateList: string[]): Promise<GeminiGenerateResult | null> => {
    for (const model of candidateList) {
      if (attempted.has(model)) continue;
      attempted.add(model);

      if (options.signal?.aborted) {
        return {
          ok: false,
          httpStatus: 499,
          model,
          errorCategory: "network_error",
          error: "Gemini request cancelled.",
        };
      }

      lastModel = model;
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent`;

      const schemaModes = options.stripSchemaOn400 ? [true, false] : [true];
      let tryNextModel = false;

      for (let sIdx = 0; sIdx < schemaModes.length; sIdx++) {
        const useSchema = schemaModes[sIdx];
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const onExternalAbort = () => controller.abort();
        options.signal?.addEventListener("abort", onExternalAbort, { once: true });

        try {
          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey },
            signal: controller.signal,
            body: JSON.stringify(options.buildBody({ useSchema })),
            cache: "no-store",
          });

          if (res.ok) {
            const data = (await res.json()) as Record<string, unknown>;
            return { ok: true, httpStatus: 200, model, data };
          }

          const errPayload = (await res.json().catch(() => null)) as GeminiApiErrorPayload | null;
          const classified = classifyGeminiHttpError(res.status, errPayload);
          lastStatus = res.status;
          lastCategory = classified.category;
          lastError = classified.message;

          if (options.stopOnRateLimit && classified.category === "rate_limit") {
            return {
              ok: false,
              httpStatus: 429,
              model,
              errorCategory: "rate_limit",
              error: classified.message,
              retryAfterMs: getGeminiRetryDelay(res, errPayload),
            };
          }

          if (res.status === 429 && !quotaState.first) {
            quotaState.first = { status: 429, error: classified.message, model };
          }

          if (classified.shouldRetryWithoutSchema && useSchema && sIdx + 1 < schemaModes.length) {
            continue;
          }

          if (!classified.shouldTryNextModel) {
            return {
              ok: false,
              httpStatus: lastStatus,
              model,
              errorCategory: lastCategory,
              error: lastError,
            };
          }

          tryNextModel = true;
          break;
        } catch (err) {
          if (options.signal?.aborted) {
            return {
              ok: false,
              httpStatus: 499,
              model,
              errorCategory: "network_error",
              error: "Gemini request cancelled.",
            };
          }
          lastStatus = 502;
          lastCategory = "network_error";
          lastError = err instanceof Error ? err.message : "Gemini network request failed.";
          tryNextModel = true;
          break;
        } finally {
          clearTimeout(timer);
          options.signal?.removeEventListener("abort", onExternalAbort);
        }
      }

      if (!tryNextModel) {
        break;
      }
    }
    return null;
  };

  const staticResult = await tryCandidateList(staticModels);
  if (staticResult) return staticResult;

  // If static list exhausted on 404/429, dynamically query available Gemini models for this API key
  if (!options.signal?.aborted && (lastStatus === 404 || lastStatus === 429)) {
    const liveModels = await listAvailableGeminiModels(options.apiKey, options.signal);
    const dynamicExtras = liveModels.filter((m) => !attempted.has(m)).slice(0, 4);
    if (dynamicExtras.length > 0) {
      const dynamicResult = await tryCandidateList(dynamicExtras);
      if (dynamicResult) return dynamicResult;
    }
  }

  // Never let a fallback model 404 mask a primary 429 quota error
  if (quotaState.first && lastStatus === 404) {
    return {
      ok: false,
      httpStatus: 429,
      model: quotaState.first.model,
      errorCategory: "rate_limit",
      error: quotaState.first.error,
    };
  }

  return {
    ok: false,
    httpStatus: lastStatus,
    model: lastModel,
    errorCategory: lastCategory,
    error: lastError,
  };
}

/**
 * Lightweight live diagnostic check of configured `GEMINI_API_KEY` + active model + available models.
 */
export async function checkGeminiLiveHealth(
  apiKey: string,
  primaryModel?: string | null
): Promise<{
  working: boolean;
  httpStatus: number;
  activeModel: string;
  availableModels: string[];
  message: string;
}> {
  if (!apiKey) {
    return {
      working: false,
      httpStatus: 501,
      activeModel: normalizeGeminiModelName(primaryModel),
      availableModels: [],
      message: "GEMINI_API_KEY is not configured.",
    };
  }

  const [availableModels, res] = await Promise.all([
    listAvailableGeminiModels(apiKey),
    callGeminiGenerateContent({
      apiKey,
      primaryModel,
      timeoutMs: 10_000,
      buildBody: () => ({
        contents: [{ parts: [{ text: "Reply OK" }] }],
        generationConfig: { maxOutputTokens: 8, temperature: 0 },
      }),
    }),
  ]);

  return {
    working: res.ok,
    httpStatus: res.httpStatus,
    activeModel: res.model,
    availableModels: availableModels.slice(0, 12),
    message: res.ok
      ? `Gemini active (${res.model})`
      : res.error ?? `Gemini failed (HTTP ${res.httpStatus})`,
  };
}
