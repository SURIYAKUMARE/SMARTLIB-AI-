import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { analyzeBookPhotosWithGemini } from "@/services/bookVisionService";

export const runtime = "nodejs";

const imageInputSchema = z.object({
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

const requestSchema = z.object({
  images: z.array(imageInputSchema).min(1).max(6),
  ocrTextHint: z.string().max(15_000).optional(),
});

export async function POST(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const rate = checkRateLimit(`ocr-vision:${auth.ctx.userId ?? "workstation"}`, 25, 60_000);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded for Vision extraction." },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid image payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const gem = await analyzeBookPhotosWithGemini(
    parsed.data.images,
    parsed.data.ocrTextHint
  );

  if (!gem.ok || !gem.extracted) {
    return NextResponse.json(
      {
        configured: gem.status !== 501,
        error: gem.error ?? "Gemini Vision request failed.",
      },
      { status: gem.status }
    );
  }

  const g = gem.extracted;
  return NextResponse.json({
    configured: true,
    extracted: {
      title: g.title,
      subtitle: g.subtitle,
      authors: g.authors,
      editors: g.editors,
      translators: g.translators,
      isbn13: g.isbn13,
      isbn10: g.isbn10,
      publisherName: g.publisherName,
      publisherYear: g.publisherYear,
      reprintYear: g.reprintYear,
      publisherPlace: g.publisherPlace,
      edition: g.edition,
      volume: g.volume,
      seriesName: g.seriesName,
      pageCount: g.pageCount,
      callNumber: g.callNumber,
      subjectName: g.subjectName,
      keywords: g.keywords,
      language: g.language,
      detectedMrp: g.detectedMrp,
      invoicePrice: g.invoicePrice,
      billNumber: g.billNumber,
      billDate: g.billDate,
      frontBackSameBook: g.frontBackSameBook,
      coverMismatchReason: g.coverMismatchReason,
      fieldEvidence: g.fieldEvidence,
      sourcePage: g.sourcePage,
    },
  });
}
