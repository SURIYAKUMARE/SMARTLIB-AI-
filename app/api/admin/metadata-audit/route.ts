import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext, requireRole } from "@/lib/auth/session";
import {
  applyApprovedAuditProposal,
  reanalyzeFlaggedRecord,
  scanCatalogueForAnomalies,
} from "@/services/metadataAuditService";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const forbidden = requireRole(auth.ctx.profile, ["administrator"]);
  if (forbidden) return forbidden;

  const { searchParams } = new URL(request.url);
  const limit = Math.min(500, Math.max(10, Number(searchParams.get("limit") ?? "250") || 250));
  const highPriorityOnly = searchParams.get("highPriorityOnly") === "true";

  const scan = await scanCatalogueForAnomalies({
    supabase: auth.ctx.supabase,
    limit,
    highPriorityOnly,
  });

  return NextResponse.json(scan);
}

const auditActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("reanalyze"),
    copyId: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("apply"),
    copyId: z.string().trim().min(1),
    approvedEntry: z.object({
      title: z.string().trim().min(1),
      subTitle: z.string().optional().default(""),
      author1: z.string().optional().default(""),
      auth2: z.string().optional().default(""),
      auth3: z.string().optional().default(""),
      page: z.string().optional().default(""),
      edition: z.string().optional().default(""),
      volume: z.string().optional().default(""),
      isbn13: z.string().optional().default(""),
      publisherName: z.string().optional().default(""),
      publisherYear: z.string().optional().default(""),
      publisherPlace: z.string().optional().default(""),
      subjectName: z.string().optional().default(""),
      keyword: z.string().optional().default(""),
    }),
    extraAuthors: z.array(z.string()).optional().default([]),
  }),
]);

export async function POST(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const forbidden = requireRole(auth.ctx.profile, ["administrator"]);
  if (forbidden) return forbidden;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = auditActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid audit action payload.", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  if (parsed.data.action === "reanalyze") {
    const res = await reanalyzeFlaggedRecord({
      supabase: auth.ctx.supabase,
      copyId: parsed.data.copyId,
      actorId: auth.ctx.userId,
      signal: request.signal,
    });
    if (res.error || !res.proposal) {
      return NextResponse.json(
        { error: res.error ?? "Failed to re-analyze book record." },
        { status: res.error?.includes("not found") ? 404 : 500 }
      );
    }
    return NextResponse.json({ proposal: res.proposal });
  }

  const applied = await applyApprovedAuditProposal({
    supabase: auth.ctx.supabase,
    copyId: parsed.data.copyId,
    approvedEntry: parsed.data.approvedEntry,
    extraAuthors: parsed.data.extraAuthors,
    actorId: auth.ctx.userId,
  });

  if (!applied.success) {
    return NextResponse.json(
      { error: applied.error ?? "Failed to apply audit corrections." },
      { status: 500 }
    );
  }

  return NextResponse.json({ success: true, excelEntry: applied.excelEntry });
}
