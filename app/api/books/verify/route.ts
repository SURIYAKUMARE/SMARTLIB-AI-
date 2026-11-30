import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { aggregateDiscoveryMetadata, type ProvenanceCandidate } from "@/services/metadataMergeService";
import { evaluateEditionMatch, verifyBarcodeCandidate } from "@/services/metadataVerifier";
import type { MetadataSource, NormalizedBookMetadata } from "@/types";

export const runtime = "nodejs";

const verifySchema = z.object({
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
