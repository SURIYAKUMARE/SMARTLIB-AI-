import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { aggregateDiscoveryMetadata, type ProvenanceCandidate } from "@/services/metadataMergeService";
import { evaluateEditionMatch, verifyBarcodeCandidate } from "@/services/metadataVerifier";
import { verifyBookMetadataTwoPass } from "@/services/bookVerificationAgent";
import { searchOnlineAfterPhotoCapture } from "@/services/bookDiscoveryEngine";
import { applyPermanentCorrectionMemory } from "@/services/correctionMemoryService";
import { METADATA_EXTRACTION_VERSION } from "@/lib/metadata/fieldGuards";
import type { MetadataSource, NormalizedBookMetadata } from "@/types";

export const runtime = "nodejs";

const candidateVerifySchema = z.object({
  mode: z.literal("candidates").optional(),
  queriedIsbn13: z.string().nullable().optional(),
  queriedIsbn10: z.string().nullable().optional(),
  capturedReference: z
    .object({
      title: z.string().nullable().optional(),
      authors: z.array(z.string()).optional().default([]),
      publisher: z.string().nullable().optional(),
      edition: z.string().nullable().optional(),
      year: z.string().nullable().optional(),
      isbn13: z.string().nullable().optional(),
    })
    .optional(),
  candidates: z.array(
    z.object({
      metadata: z.custom<NormalizedBookMetadata>(),
      sourceUrl: z.string().optional(),
      imageReference: z.string().optional(),
      evidence: z.string().optional(),
    })
  ),
});

const twoPassVerifySchema = z.object({
  mode: z.literal("two_pass_title_authors"),
  title: z.string().nullable().optional(),
  subtitle: z.string().nullable().optional(),
  authors: z.array(z.string()).optional().default([]),
  publisherName: z.string().nullable().optional(),
  publisherYear: z.string().nullable().optional(),
  reprintYear: z.string().nullable().optional(),
  publisherPlace: z.string().nullable().optional(),
  edition: z.string().nullable().optional(),
  volume: z.string().nullable().optional(),
  isbn13: z.string().nullable().optional(),
  ocrTextHint: z.string().max(25_000).optional(),
  hasPhysicalImages: z.boolean().optional().default(false),
  runOnlineResearch: z.boolean().optional().default(true),
  extractorProvider: z.enum(["gemini", "openai", "ocr", "catalogue"]).optional(),
  onlineCandidates: z.array(z.custom<NormalizedBookMetadata>()).optional().default([]),
});

const verifySchema = z.union([twoPassVerifySchema, candidateVerifySchema]);

export async function POST(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = verifySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid verification payload.", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  if (parsed.data.mode === "two_pass_title_authors") {
    const p = parsed.data;
    const baseMeta: NormalizedBookMetadata = {
      isbn_13: p.isbn13 ?? null,
      isbn_10: null,
      title: (p.title ?? "").trim(),
      subtitle: p.subtitle ?? null,
      authors: p.authors.map((a) => a.trim()).filter(Boolean),
      page_count: null,
      edition: p.edition ?? null,
      volume: p.volume ?? null,
      publisher_name: p.publisherName ?? null,
      publisher_year: p.publisherYear ?? null,
      reprint_year: p.reprintYear ?? null,
      publisher_place: p.publisherPlace ?? null,
      subjects: [],
      keywords: [],
      description: null,
      language: null,
      cover_url: null,
      metadata_source: p.hasPhysicalImages ? "ocr" : "manual",
      field_sources: {
        title: p.hasPhysicalImages ? "ocr" : "manual",
        authors: p.hasPhysicalImages ? "ocr" : "manual",
      },
      conflicts: [],
      extractionVersion: METADATA_EXTRACTION_VERSION,
    };

    let onlineCandidates: NormalizedBookMetadata[] = [...p.onlineCandidates];
    let sourceReferences = [] as Awaited<ReturnType<typeof searchOnlineAfterPhotoCapture>>["sourceReferences"];

    if (
      p.runOnlineResearch &&
      (baseMeta.title || baseMeta.authors.length > 0 || baseMeta.isbn_13)
    ) {
      const onlineRes = await searchOnlineAfterPhotoCapture({
        captured: {
          title: baseMeta.title || null,
          authors: baseMeta.authors,
          publisher: baseMeta.publisher_name,
          edition: baseMeta.edition,
          year: baseMeta.publisher_year,
          isbn13: baseMeta.isbn_13,
        },
        deepEnrich: true,
        supabase: auth.ctx.supabase,
        actorId: auth.ctx.userId,
        signal: request.signal,
      });
      onlineCandidates = [
        ...onlineCandidates,
        ...onlineRes.candidates
          .filter((c) => c.verdict !== "edition_mismatch")
          .map((c) => c.metadata),
      ];
      sourceReferences = onlineRes.sourceReferences;
    }

    const { metadata: correctedMeta } = await applyPermanentCorrectionMemory({
      metadata: baseMeta,
      isbn13: baseMeta.isbn_13,
      edition: baseMeta.edition,
      supabase: auth.ctx.supabase,
    });

    const pass2 = await verifyBookMetadataTwoPass({
      metadata: correctedMeta,
      ocrTextHint: p.ocrTextHint,
      onlineCandidates,
      sourceReferences,
      extractorProvider: p.extractorProvider ?? (p.hasPhysicalImages ? "ocr" : "catalogue"),
      hasPhysicalImages: p.hasPhysicalImages,
      supabase: auth.ctx.supabase,
      actorId: auth.ctx.userId,
      signal: request.signal,
    });

    return NextResponse.json({
      verified: pass2.report.verified,
      metadata: pass2.metadata,
      report: pass2.report,
      fieldProvenance: pass2.metadata.fieldProvenance ?? {},
      sourceReferences,
      autoCorrectedFields: pass2.report.autoCorrectedFields,
      issues: pass2.report.issues,
    });
  }

  const accepted: ProvenanceCandidate[] = [];
  const rejected: Array<{ source: MetadataSource; reason: string }> = [];

  for (const cand of parsed.data.candidates) {
    const check = verifyBarcodeCandidate(
      cand.metadata,
      parsed.data.queriedIsbn13,
      parsed.data.queriedIsbn10,
      cand.metadata.metadata_source === "gemini_research" ||
        cand.metadata.metadata_source === "openai_research",
      cand.metadata.sourceUrls
    );
    if (!check.accepted) {
      rejected.push({
        source: cand.metadata.metadata_source,
        reason: check.reason ?? "Failed ISBN/evidence check",
      });
      continue;
    }

    if (parsed.data.capturedReference) {
      const editionCheck = evaluateEditionMatch(
        cand.metadata,
        parsed.data.capturedReference,
        cand.sourceUrl
      );
      if (editionCheck.verdict === "edition_mismatch") {
        rejected.push({
          source: cand.metadata.metadata_source,
          reason: editionCheck.mismatchReasons.join("; ") || "Edition mismatch against captured cover",
        });
        continue;
      }
    }

    accepted.push({
      metadata: cand.metadata,
      sourceUrl: cand.sourceUrl,
      imageReference: cand.imageReference,
      evidence: cand.evidence,
    });
  }

  const aggregated = aggregateDiscoveryMetadata(accepted);
  return NextResponse.json({
    verified: Boolean(aggregated.metadata),
    metadata: aggregated.metadata,
    fieldProvenance: aggregated.fieldProvenance,
    sourceReferences: aggregated.sourceReferences,
    rejected,
  });
}
