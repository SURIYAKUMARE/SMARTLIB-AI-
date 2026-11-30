import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  canUseProviderWithinBudget,
  getLibraryAiPolicy,
  logProviderUsage,
} from "@/lib/ai/config";
import {
  analyzeBookPhotosWithGemini,
  analyzeBookPhotosWithOpenAI,
  visionPayloadToNormalizedMetadata,
  type VisionExtractedPayload,
} from "@/services/bookVisionService";
import { mergeMultipleMetadata } from "@/lib/metadata/normalize";

export const runtime = "nodejs";

const imageSchema = z.object({
  pageType: z.enum([
    "front_cover",
    "back_cover",
    "title_page",
    "copyright_page",
    "table_of_contents",
    "last_page",
    "purchase_invoice",
  ]),
  base64Jpeg: z.string().min(10).max(5_500_000),
});

const analyzeRequestSchema = z.object({
  images: z.array(imageSchema).min(1).max(6),
  ocrTextHint: z.string().max(20_000).optional(),
  providerPreference: z.enum(["auto", "gemini", "openai", "both"]).optional().default("auto"),
});

export async function POST(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const rate = checkRateLimit(
    `analyze-images:${auth.ctx.userId ?? "workstation"}`,
    25,
    60_000
  );
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded for image vision analysis." },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = analyzeRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid image payload.", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const policy = await getLibraryAiPolicy(auth.ctx.supabase);
  const results: VisionExtractedPayload[] = [];
  const warnings: string[] = [];

  if (parsed.data.providerPreference !== "openai") {
    const gemBudget = await canUseProviderWithinBudget({
      provider: "gemini_vision",
      billable: false,
      policy,
      supabase: auth.ctx.supabase,
    });
    if (gemBudget.allowed) {
      const gem = await analyzeBookPhotosWithGemini(
        parsed.data.images,
        parsed.data.ocrTextHint
      );
      if (gem.ok && gem.extracted) {
        results.push(gem.extracted);
        void logProviderUsage({
          provider: "gemini_vision",
          mode: policy.mode,
          operation: "vision_extract",
          querySummary: `${parsed.data.images.length} images`,
          status: "found",
          billable: false,
          actorId: auth.ctx.userId,
          supabase: auth.ctx.supabase,
        });
      } else if (gem.status !== 501 && gem.error) {
        warnings.push(gem.error);
      }
    }
  }

  if (
    parsed.data.providerPreference === "openai" ||
    parsed.data.providerPreference === "both" ||
    (parsed.data.providerPreference === "auto" && results.length === 0)
  ) {
    const oaiBudget = await canUseProviderWithinBudget({
      provider: "openai_vision",
      billable: true,
      policy,
      supabase: auth.ctx.supabase,
    });
    if (oaiBudget.allowed) {
      const oai = await analyzeBookPhotosWithOpenAI(
        parsed.data.images,
        parsed.data.ocrTextHint,
        policy.mode,
        policy.advancedAiApproved
      );
      if (oai.ok && oai.extracted) {
        results.push(oai.extracted);
        void logProviderUsage({
          provider: "openai_vision",
          mode: policy.mode,
          operation: "vision_extract",
          querySummary: `${parsed.data.images.length} images`,
          status: "found",
          billable: true,
          actorId: auth.ctx.userId,
          supabase: auth.ctx.supabase,
        });
      } else if (oai.status !== 501 && oai.status !== 403 && oai.error) {
        warnings.push(oai.error);
      }
    }
  }

  if (results.length === 0) {
    return NextResponse.json({
      configured: false,
      freeOcrFallback: true,
      operatingMode: policy.mode,
      extracted: null,
      normalized: null,
      warnings:
        warnings.length > 0
          ? warnings
          : ["Cloud Vision APIs unconfigured or skipped in Free Mode; free Tesseract.js OCR remains active."],
    });
  }

  const normalizedList = results.map(visionPayloadToNormalizedMetadata);
  const merged = mergeMultipleMetadata(normalizedList);

  return NextResponse.json({
    configured: true,
    freeOcrFallback: false,
    operatingMode: policy.mode,
    extracted: results[0],
    allVisionResults: results,
    normalized: merged,
    warnings,
  });
}
