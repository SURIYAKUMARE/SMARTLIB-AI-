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
import { verifyBookMetadataTwoPass } from "@/services/bookVerificationAgent";
import { applyPermanentCorrectionMemory } from "@/services/correctionMemoryService";
import { METADATA_EXTRACTION_VERSION } from "@/lib/metadata/fieldGuards";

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
  const mergedRaw = mergeMultipleMetadata(normalizedList)!;

  const coverMismatchEntries = results.filter((r) => r.frontBackSameBook === false);
  const coverMismatchDetected = coverMismatchEntries.length > 0;
  const coverMismatchReason =
    coverMismatchEntries.find((r) => r.coverMismatchReason)?.coverMismatchReason ??
    (coverMismatchDetected
      ? "Uploaded front and back cover photos appear to belong to different books."
      : null);

  const primaryExtractor =
    results[0].engine === "openai_vision" ? "openai" : "gemini";

  const pass2 = await verifyBookMetadataTwoPass({
    metadata: {
      ...mergedRaw,
      extractionVersion: mergedRaw.extractionVersion ?? METADATA_EXTRACTION_VERSION,
    },
    ocrTextHint: parsed.data.ocrTextHint,
    extractorProvider: primaryExtractor,
    hasPhysicalImages: true,
    coverMismatchDetected,
    coverMismatchReason,
    supabase: auth.ctx.supabase,
    actorId: auth.ctx.userId,
    signal: request.signal,
  });

  const { metadata: verifiedNormalized } = await applyPermanentCorrectionMemory({
    metadata: pass2.metadata,
    isbn13: pass2.metadata.isbn_13,
    edition: pass2.metadata.edition,
    supabase: auth.ctx.supabase,
  });

  const primaryExtracted: VisionExtractedPayload = {
    ...results[0],
    title: verifiedNormalized.title || null,
    subtitle: verifiedNormalized.subtitle,
    authors: verifiedNormalized.authors,
    publisherName: verifiedNormalized.publisher_name ?? results[0].publisherName,
    frontBackSameBook: !coverMismatchDetected,
    coverMismatchReason,
  };

  const correctedFields = new Set(pass2.report.autoCorrectedFields.map(({ field }) => field));
  const conflictingFields = Array.from(
    new Set([
      ...results.flatMap((r) => r.conflictingFields ?? []).filter((field) => !correctedFields.has(field)),
      ...pass2.report.issues
        .filter((i) => i.severity === "error" || i.severity === "warning")
        .map((i) => i.field),
    ])
  );

  for (const iss of pass2.report.issues) {
    if (iss.severity === "error") {
      warnings.push(iss.message);
    }
  }

  return NextResponse.json({
    configured: true,
    freeOcrFallback: false,
    operatingMode: policy.mode,
    extracted: primaryExtracted,
    allVisionResults: results,
    normalized: verifiedNormalized,
    coverMismatchDetected,
    coverMismatchReason,
    fieldEvidence: primaryExtracted.fieldEvidence,
    conflictingFields,
    missingFields: primaryExtracted.missingFields,
    verificationReport: pass2.report,
    extractionVersion: METADATA_EXTRACTION_VERSION,
    warnings: Array.from(new Set(warnings)),
  });
}
