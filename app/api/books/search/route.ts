import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { searchOnlineAfterPhotoCapture } from "@/services/bookDiscoveryEngine";
import { searchBooksByText } from "@/services/bookLookupService";

export const runtime = "nodejs";

const searchBodySchema = z.object({
  mode: z.enum(["secondary_photo", "manual_text", "title_author_ai"]).optional().default("secondary_photo"),
  query: z.string().trim().max(300).optional(),
  title: z.string().trim().max(350).nullable().optional(),
  author: z.string().trim().max(150).nullable().optional(),
  publisher: z.string().trim().max(250).nullable().optional(),
  edition: z.string().trim().max(120).nullable().optional(),
  year: z.string().trim().max(12).nullable().optional(),
  isbn13: z.string().trim().max(32).nullable().optional(),
  deepEnrich: z.boolean().optional().default(true),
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

  if (parsed.data.mode === "manual_text" && (parsed.data.query || parsed.data.title || parsed.data.author)) {
    const manual = await searchBooksByText(
      parsed.data.query ?? [parsed.data.title, parsed.data.author].filter(Boolean).join(" "),
      parsed.data.searchType,
      auth.ctx.supabase,
      {
        title: parsed.data.title ?? parsed.data.captured?.title ?? undefined,
        author: parsed.data.author ?? parsed.data.captured?.authors?.[0] ?? undefined,
        edition: parsed.data.edition ?? parsed.data.captured?.edition ?? undefined,
        publisher: parsed.data.publisher ?? parsed.data.captured?.publisher ?? undefined,
      }
    );
    return NextResponse.json(manual);
  }

  const captured = parsed.data.captured ?? {
    title: parsed.data.title ?? (parsed.data.searchType === "title" ? parsed.data.query ?? null : null),
    authors: parsed.data.author
      ? [parsed.data.author]
      : parsed.data.searchType === "author" && parsed.data.query
        ? [parsed.data.query]
        : [],
    publisher: parsed.data.publisher ?? null,
    edition: parsed.data.edition ?? null,
    year: parsed.data.year ?? null,
    isbn13: parsed.data.isbn13 ?? null,
  };

  if (!captured.title && (!captured.authors || captured.authors.length === 0) && parsed.data.query) {
    captured.title = parsed.data.query;
  }

  const result = await searchOnlineAfterPhotoCapture({
    captured,
    deepEnrich: parsed.data.deepEnrich || parsed.data.mode === "title_author_ai",
    supabase: auth.ctx.supabase,
    actorId: auth.ctx.userId,
    signal: request.signal,
  });

  return NextResponse.json(result);
}
