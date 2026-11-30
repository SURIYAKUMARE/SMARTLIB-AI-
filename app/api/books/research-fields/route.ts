import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { researchMissingBookFields } from "@/services/fieldResearchService";
import type { NormalizedBookMetadata } from "@/types";

export const runtime = "nodejs";

const researchFieldsSchema = z.object({
  isbn13: z.string().trim().max(32).nullable().optional(),
  isbn10: z.string().trim().max(16).nullable().optional(),
  title: z.string().trim().max(350).nullable().optional(),
  subtitle: z.string().trim().max(250).nullable().optional(),
  authors: z.array(z.string().trim().max(150)).optional().default([]),
  publisherName: z.string().trim().max(250).nullable().optional(),
  publisherYear: z.string().trim().max(12).nullable().optional(),
  publisherPlace: z.string().trim().max(200).nullable().optional(),
  edition: z.string().trim().max(120).nullable().optional(),
  volume: z.string().trim().max(120).nullable().optional(),
  pageCount: z.number().int().positive().nullable().optional(),
  subjectName: z.string().trim().max(200).nullable().optional(),
  missingFields: z.array(z.string().trim().max(80)).min(1).max(24),
  deepMode: z.boolean().optional().default(false),
  existingMetadata: z.custom<NormalizedBookMetadata>().nullable().optional(),
});

export async function POST(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const rate = checkRateLimit(
    `research-fields:${auth.ctx.userId ?? "workstation"}`,
    45,
    60_000
  );
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many field research requests. Please wait a moment." },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = researchFieldsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid field research request.", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const result = await researchMissingBookFields({
    ...parsed.data,
    supabase: auth.ctx.supabase,
    actorId: auth.ctx.userId,
    signal: request.signal,
  });

  return NextResponse.json(result);
}
