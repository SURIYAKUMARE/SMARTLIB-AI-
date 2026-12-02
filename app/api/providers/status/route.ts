import { NextResponse } from "next/server";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { buildProviderAvailabilityList, getServerAiConfig } from "@/lib/ai/config";
import { checkGeminiLiveHealth } from "@/services/geminiClient";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const summary = await buildProviderAvailabilityList(auth.ctx.supabase);
  const searchParams = request?.url ? new URL(request.url).searchParams : null;
  if (searchParams?.get("live") === "1") {
    const cfg = getServerAiConfig();
    const geminiLive = await checkGeminiLiveHealth(cfg.geminiApiKey, cfg.geminiModel);
    const providers = summary.providers.map((p) => {
      if (p.provider === "gemini_research") {
        return {
          ...p,
          model: geminiLive.activeModel,
          state: !p.enabled
            ? "disabled"
            : !cfg.geminiApiKey
              ? "missing_key"
              : geminiLive.working
                ? "ready"
                : geminiLive.httpStatus === 429
                  ? "quota_exhausted"
                  : p.state,
          liveWorking: geminiLive.working,
          note: geminiLive.message,
        };
      }
      return p;
    });
    return NextResponse.json({ ...summary, providers, geminiLive });
  }

  return NextResponse.json(summary);
}
