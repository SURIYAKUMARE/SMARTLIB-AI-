import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { searchOnlineAfterPhotoCapture } from "@/services/bookDiscoveryEngine";
import { searchBooksByText } from "@/services/bookLookupService";

export const runtime = "nodejs";

const searchBodySchema = z.object({
  mode: z.enum(["secondary_photo", "manual_text"]).optional().default("secondary_photo"),
  query: z.string().trim().max(300).optional(),
  searchType: z
    .enum(["title", "author", "publisher", "isbn", "edition", "general"])
    .optional()
    .default("title"),
  captured: z
    .object({
      title: z.string().trim().max(350).nullable().optional(),
      authors: z.array(z.string().trim().max(150)).optional().default([]),
      publisher: z.string().trim().max(250).nullable().optional(),
      edition: z.string().trim().max(120).nullable().optional(),
      year: z.string().trim().max(12).nullable().optional(),
      isbn13: z.string().trim().max(32).nullable().optional(),
    })
    .optional(),
});

export async function POST(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const rate = checkRateLimit(`book-search:${auth.ctx.userId ?? "workstation"}`, 60, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many search requests. Please wait a moment." },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = searchBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid search payload.", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  if (parsed.data.mode === "manual_text" && parsed.data.query) {
    const manual = await searchBooksByText(
      parsed.data.query,
      parsed.data.searchType,
      auth.ctx.supabase,
      {
        edition: parsed.data.captured?.edition ?? undefined,
        publisher: parsed.data.captured?.publisher ?? undefined,
      }
    );
    return NextResponse.json(manual);
  }

  const captured = parsed.data.captured ?? {
    title: parsed.data.query ?? null,
    authors: [],
    publisher: null,
    edition: null,
    year: null,
    isbn13: null,
  };

  const result = await searchOnlineAfterPhotoCapture({
    captured,
    supabase: auth.ctx.supabase,
    actorId: auth.ctx.userId,
    signal: request.signal,
  });

  return NextResponse.json(result);
}
