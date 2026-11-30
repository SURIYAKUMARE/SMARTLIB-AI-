import { z } from "zod";
import type { AiOperatingMode, NormalizedBookMetadata, OcrPageType } from "@/types";
import { getServerAiConfig } from "@/lib/ai/config";
import { extractYear, normalizeTextList } from "@/lib/metadata/normalize";
import { normalizeIsbn } from "@/services/isbnValidator";
import { sanitizeUntrustedText } from "@/services/metadataVerifier";

export interface VisionImageInput {
  pageType: OcrPageType;
  base64Jpeg: string;
}

export interface VisionExtractedPayload {
  title: string | null;
  subtitle: string | null;
  authors: string[];
  isbn13: string | null;
  isbn10: string | null;
  printedBarcode: string | null;
  publisherName: string | null;
  publisherYear: string | null;
  publisherPlace: string | null;
  edition: string | null;
  volume: string | null;
  pageCount: string | null;
  callNumber: string | null;
  subjectName: string | null;
  keywords: string[];
  detectedMrp: string | null;
  invoicePrice: string | null;
  billNumber: string | null;
  billDate: string | null;
  inferredFields: string[];
  uncertainFields: string[];
  sourcePage: OcrPageType;
  engine: "gemini_vision" | "openai_vision";
}

const visionResponseSchema = z.object({
  title: z.string().nullable().optional(),
  subtitle: z.string().nullable().optional(),
  authors: z.array(z.string()).optional().default([]),
  isbn: z.string().nullable().optional(),
  printedBarcode: z.string().nullable().optional(),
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
  inferredFields: z.array(z.string()).optional().default([]),
  uncertainFields: z.array(z.string()).optional().default([]),
});

function buildVisionPrompt(images: VisionImageInput[], ocrTextHint?: string): string {
  const labels = images.map((img, i) => `Image ${i + 1}: ${img.pageType}`).join(", ");
  return [
    "Read ONLY clearly visible printed text from these physical book photographs for college library cataloguing.",
    "Books may be printed in English, Tamil, Hindi, or multilingual scripts — read visible titles/authors faithfully in the printed script.",
    `Uploaded images: ${labels}.`,
    ocrTextHint ? `Supplementary client OCR text:\n${ocrTextHint}` : "",
    "RULES:",
    "1. Return ONLY valid JSON.",
    "2. Read only visible text; never guess unreadable/missing fields (set to null or []).",
    "3. Put cover/back printed retail price into detectedMrp ONLY; fill invoicePrice/billNumber/billDate ONLY if a purchase_invoice image exists.",
    "4. If page numbers show separate front-matter and main Arabic text (e.g., xvi + 412), put the main numbered page integer in pageCount.",
    "5. List any inferred (not directly printed verbatim, e.g. inferred subject from table_of_contents) field keys inside inferredFields, and blurry/ambiguous fields inside uncertainFields.",
    "Keys: { title, subtitle, authors, isbn, printedBarcode, publisherName, publisherYear, publisherPlace, edition, volume, pageCount, callNumber, subjectName, keywords, detectedMrp, invoicePrice, billNumber, billDate, inferredFields, uncertainFields }",
  ]
    .filter(Boolean)
    .join("\n");
}

function normalizeVisionPayload(
  raw: z.infer<typeof visionResponseSchema>,
  images: VisionImageInput[],
  engine: "gemini_vision" | "openai_vision"
): VisionExtractedPayload {
  const normIsbn = raw.isbn ? normalizeIsbn(raw.isbn) : null;
  const hasInvoice = images.some((i) => i.pageType === "purchase_invoice");
  const firstPageType: OcrPageType = images[0]?.pageType ?? "front_cover";

  return {
    title: sanitizeUntrustedText(raw.title, 350),
    subtitle: sanitizeUntrustedText(raw.subtitle, 250),
    authors: normalizeTextList(
      raw.authors.map((a) => sanitizeUntrustedText(a, 120) ?? "").filter(Boolean)
    ),
    isbn13: normIsbn?.isValid ? normIsbn.isbn13 : null,
    isbn10: normIsbn?.isValid ? normIsbn.isbn10 : null,
    printedBarcode: sanitizeUntrustedText(raw.printedBarcode, 40),
    publisherName: sanitizeUntrustedText(raw.publisherName, 200),
    publisherYear: extractYear(raw.publisherYear ?? ""),
    publisherPlace: sanitizeUntrustedText(raw.publisherPlace, 120),
    edition: sanitizeUntrustedText(raw.edition, 100),
    volume: sanitizeUntrustedText(raw.volume, 80),
    pageCount: raw.pageCount ? String(raw.pageCount) : null,
    callNumber: sanitizeUntrustedText(raw.callNumber, 100),
    subjectName: sanitizeUntrustedText(raw.subjectName, 150),
    keywords: normalizeTextList(
      raw.keywords.map((k) => sanitizeUntrustedText(k, 80) ?? "").filter(Boolean)
    ),
    detectedMrp: sanitizeUntrustedText(raw.detectedMrp, 40),
    invoicePrice: hasInvoice ? sanitizeUntrustedText(raw.invoicePrice, 40) : null,
    billNumber: hasInvoice ? sanitizeUntrustedText(raw.billNumber, 80) : null,
    billDate: hasInvoice ? sanitizeUntrustedText(raw.billDate, 20) : null,
    inferredFields: raw.inferredFields ?? [],
    uncertainFields: raw.uncertainFields ?? [],
    sourcePage: firstPageType,
    engine,
  };
}

export async function analyzeBookPhotosWithGemini(
  images: VisionImageInput[],
  ocrTextHint?: string
): Promise<{ ok: boolean; status: number; extracted?: VisionExtractedPayload; error?: string }> {
  const cfg = getServerAiConfig();
  if (!cfg.geminiApiKey) {
    return { ok: false, status: 501, error: "GEMINI_API_KEY is not configured." };
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    cfg.geminiModel
  )}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`;

  const parts: Array<Record<string, unknown>> = [{ text: buildVisionPrompt(images, ocrTextHint) }];
  for (const img of images) {
    const cleanB64 = img.base64Jpeg.replace(/^data:image\/\w+;base64,/, "");
    parts.push({ inline_data: { mime_type: "image/jpeg", data: cleanB64 } });
  }

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { temperature: 0, responseMimeType: "application/json" },
      }),
      cache: "no-store",
    });

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error:
          res.status === 429
            ? "Gemini Vision quota exceeded. Free Tesseract OCR remains intact."
            : `Gemini Vision returned HTTP ${res.status}.`,
      };
    }

    const body = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const jsonText = body.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
    const parsed = visionResponseSchema.safeParse(JSON.parse(jsonText));
    if (!parsed.success) {
      return { ok: false, status: 502, error: "Gemini Vision returned unexpected schema." };
    }

    return {
      ok: true,
      status: 200,
      extracted: normalizeVisionPayload(parsed.data, images, "gemini_vision"),
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: err instanceof Error ? err.message : "Gemini Vision request failed.",
    };
  }
}

export async function analyzeBookPhotosWithOpenAI(
  images: VisionImageInput[],
  ocrTextHint: string | undefined,
  mode: AiOperatingMode,
  advancedApproved: boolean
): Promise<{ ok: boolean; status: number; extracted?: VisionExtractedPayload; error?: string }> {
  const cfg = getServerAiConfig();
  if (!cfg.openaiApiKey) {
    return { ok: false, status: 501, error: "OPENAI_API_KEY is not configured." };
  }
  if (mode !== "advanced_ai" || !advancedApproved) {
    return {
      ok: false,
      status: 403,
      error: "OpenAI Vision requires Administrator-approved Advanced AI Mode.",
    };
  }

  const content: Array<Record<string, unknown>> = [
    { type: "input_text", text: buildVisionPrompt(images, ocrTextHint) },
  ];
  for (const img of images) {
    const dataUrl = img.base64Jpeg.startsWith("data:image/")
      ? img.base64Jpeg
      : `data:image/jpeg;base64,${img.base64Jpeg}`;
    content.push({ type: "input_image", image_url: dataUrl });
  }

  try {
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.openaiApiKey}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(22_000),
      body: JSON.stringify({
        model: cfg.openaiModel,
        input: [{ role: "user", content }],
      }),
      cache: "no-store",
    });

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: `OpenAI Vision returned HTTP ${res.status}.`,
      };
    }

    const body = (await res.json()) as {
      output_text?: string;
      output?: Array<{ content?: Array<{ text?: string }> }>;
    };
    const rawText =
      body.output_text ??
      body.output?.[0]?.content?.find((c) => typeof c.text === "string")?.text ??
      "{}";
    const start = rawText.indexOf("{");
    const end = rawText.lastIndexOf("}");
    const jsonSlice = start >= 0 && end > start ? rawText.slice(start, end + 1) : "{}";
    const parsed = visionResponseSchema.safeParse(JSON.parse(jsonSlice));
    if (!parsed.success) {
      return { ok: false, status: 502, error: "OpenAI Vision returned unexpected schema." };
    }

    return {
      ok: true,
      status: 200,
      extracted: normalizeVisionPayload(parsed.data, images, "openai_vision"),
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: err instanceof Error ? err.message : "OpenAI Vision request failed.",
    };
  }
}

export function visionPayloadToNormalizedMetadata(
  payload: VisionExtractedPayload
): NormalizedBookMetadata {
  const src = payload.engine;
  const fieldSources: Record<string, "gemini_vision" | "openai_vision"> = {};
  if (payload.title) fieldSources.title = src;
  if (payload.subtitle) fieldSources.subtitle = src;
  if (payload.authors.length > 0) fieldSources.authors = src;
  if (payload.publisherName) fieldSources.publisher_name = src;
  if (payload.publisherYear) fieldSources.publisher_year = src;
  if (payload.publisherPlace) fieldSources.publisher_place = src;
  if (payload.edition) fieldSources.edition = src;
  if (payload.volume) fieldSources.volume = src;
  if (payload.pageCount) fieldSources.page_count = src;
  if (payload.subjectName) fieldSources.subjects = src;
  if (payload.keywords.length > 0) fieldSources.keywords = src;

  return {
    isbn_13: payload.isbn13,
    isbn_10: payload.isbn10,
    title: payload.title ?? "",
    subtitle: payload.subtitle,
    authors: payload.authors,
    page_count: payload.pageCount ? Number(payload.pageCount) : null,
    edition: payload.edition,
    volume: payload.volume,
    publisher_name: payload.publisherName,
    publisher_year: payload.publisherYear,
    publisher_place: payload.publisherPlace,
    subjects: payload.subjectName ? [payload.subjectName] : [],
    keywords: payload.keywords,
    description: null,
    language: null,
    cover_url: null,
    metadata_source: src,
    field_sources: fieldSources,
    conflicts: [],
    lowConfidenceFields: payload.uncertainFields,
  };
}
