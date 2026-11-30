import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { normalizeIsbn } from "@/services/isbnNormalizer";
import type { OcrPageType } from "@/types";

export const runtime = "nodejs";

const imageInputSchema = z.object({
  pageType: z.enum([
    "front_cover",
    "back_cover",
    "title_page",
    "copyright_page",
    "last_page",
    "purchase_invoice",
  ]),
  base64Jpeg: z.string().min(10).max(5_500_000),
});

const requestSchema = z.object({
  images: z.array(imageInputSchema).min(1).max(6),
  ocrTextHint: z.string().max(15_000).optional(),
});

const geminiResponseSchema = z.object({
  title: z.string().nullable().optional(),
  subtitle: z.string().nullable().optional(),
  authors: z.array(z.string()).optional().default([]),
  isbn: z.string().nullable().optional(),
  publisherName: z.string().nullable().optional(),
  publisherYear: z.string().nullable().optional(),
  publisherPlace: z.string().nullable().optional(),
  edition: z.string().nullable().optional(),
  volume: z.string().nullable().optional(),
  pageCount: z.number().int().positive().nullable().optional(),
  callNumber: z.string().nullable().optional(),
  subjectName: z.string().nullable().optional(),
  keywords: z.array(z.string()).optional().default([]),
  detectedMrp: z.string().nullable().optional(),
  invoicePrice: z.string().nullable().optional(),
  billNumber: z.string().nullable().optional(),
  billDate: z.string().nullable().optional(),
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

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      {
        configured: false,
        error:
          "GEMINI_API_KEY is not configured on the server. Free Tesseract.js OCR remains available.",
      },
      { status: 501 }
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

  const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const pageLabels = parsed.data.images.map((img, i) => `Image ${i + 1}: ${img.pageType}`).join(", ");
  const prompt = [
    "You are extracting bibliographic fields strictly from photos of a physical book for a college library catalog.",
    `Uploaded images: ${pageLabels}.`,
    parsed.data.ocrTextHint ? `Supplementary OCR text:\n${parsed.data.ocrTextHint}` : "",
    "RULES:",
    "1. Return ONLY a valid JSON object matching the exact schema below.",
    "2. Extract ONLY values directly visible in the images or OCR text. Set unreadable/missing fields to null (or [] for arrays). NEVER invent or guess values.",
    "3. NEVER copy printed cover MRP / retail price into invoicePrice. Put printed MRP in detectedMrp ONLY. Fill invoicePrice, billNumber, billDate ONLY if a purchase_invoice image shows them.",
    "4. Format publisherYear as 4 digits (YYYY) and billDate as YYYY-MM-DD if present.",
    "Schema keys:",
    "{ title, subtitle, authors, isbn, publisherName, publisherYear, publisherPlace, edition, volume, pageCount, callNumber, subjectName, keywords, detectedMrp, invoicePrice, billNumber, billDate }",
  ]
    .filter(Boolean)
    .join("\n");

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  for (const img of parsed.data.images) {
    parts.push({
      inline_data: {
        mime_type: "image/jpeg",
        data: img.base64Jpeg,
      },
    });
  }

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
        },
      }),
    });

    if (!resp.ok) {
      return NextResponse.json(
        {
          configured: true,
          error:
            resp.status === 429
              ? "Gemini Vision quota exceeded. Free Tesseract.js results are preserved."
              : `Gemini Vision returned HTTP ${resp.status}.`,
        },
        { status: resp.status }
      );
    }

    const raw = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const jsonText = raw.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
    const parsedJson = geminiResponseSchema.safeParse(JSON.parse(jsonText));

    if (!parsedJson.success) {
      return NextResponse.json(
        { error: "Gemini Vision returned unexpected schema." },
        { status: 502 }
      );
    }

    const g = parsedJson.data;
    const normIsbn = g.isbn ? normalizeIsbn(g.isbn) : null;
    const hasInvoice = parsed.data.images.some((i) => i.pageType === "purchase_invoice");
    const firstPageType: OcrPageType = parsed.data.images[0]?.pageType ?? "title_page";

    return NextResponse.json({
      configured: true,
      extracted: {
        title: g.title?.trim() || null,
        subtitle: g.subtitle?.trim() || null,
        authors: (g.authors ?? []).map((a) => a.trim()).filter(Boolean),
        isbn13: normIsbn?.isValid ? normIsbn.isbn13 : null,
        isbn10: normIsbn?.isValid ? normIsbn.isbn10 : null,
        publisherName: g.publisherName?.trim() || null,
        publisherYear:
          g.publisherYear && /^\d{4}$/.test(g.publisherYear.trim())
            ? g.publisherYear.trim()
            : null,
        publisherPlace: g.publisherPlace?.trim() || null,
        edition: g.edition?.trim() || null,
        volume: g.volume?.trim() || null,
        pageCount: g.pageCount ? String(g.pageCount) : null,
        callNumber: g.callNumber?.trim() || null,
        subjectName: g.subjectName?.trim() || null,
        keywords: (g.keywords ?? []).map((k) => k.trim()).filter(Boolean),
        detectedMrp: g.detectedMrp?.trim() || null,
        invoicePrice: hasInvoice ? g.invoicePrice?.trim() || null : null,
        billNumber: hasInvoice ? g.billNumber?.trim() || null : null,
        billDate: hasInvoice ? g.billDate?.trim() || null : null,
        sourcePage: firstPageType,
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        configured: true,
        error: err instanceof Error ? err.message : "Gemini Vision request failed.",
      },
      { status: 502 }
    );
  }
}
