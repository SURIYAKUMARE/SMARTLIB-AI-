import { z } from "zod";
import type { AiOperatingMode, NormalizedBookMetadata, OcrPageType } from "@/types";
import { getServerAiConfig } from "@/lib/ai/config";
import { extractYear, normalizeTextList } from "@/lib/metadata/normalize";
import { normalizeIsbn } from "@/services/isbnValidator";
import { sanitizeUntrustedText } from "@/services/metadataVerifier";
import {
  METADATA_EXTRACTION_VERSION,
  containsIsbnPattern,
  detectScriptLanguage,
  looksLikeCopyrightOrNoise,
  looksLikePriceOrMrp,
  looksLikePromotionalSlogan,
  sanitizeAuthorCandidates,
  splitTitleAndSubtitle,
} from "@/lib/metadata/fieldGuards";

export interface VisionImageInput {
  pageType: OcrPageType;
  base64Jpeg: string;
}

export interface VisionFieldEvidenceEntry {
  originalText: string | null;
  sourcePage: string | null;
  evidence: string | null;
}

export interface VisionExtractedPayload {
  title: string | null;
  subtitle: string | null;
  authors: string[];
  editors: string[];
  translators: string[];
  isbn13: string | null;
  isbn10: string | null;
  printedBarcode: string | null;
  publisherName: string | null;
  publisherYear: string | null;
  reprintYear: string | null;
  publisherPlace: string | null;
  edition: string | null;
  volume: string | null;
  seriesName: string | null;
  pageCount: string | null;
  callNumber: string | null;
  subjectName: string | null;
  keywords: string[];
  language: string | null;
  detectedMrp: string | null;
  printedMRP: string | null;
  invoicePrice: string | null;
  purchasePrice: string | null;
  billNumber: string | null;
  billDate: string | null;
  frontBackSameBook: boolean;
  coverMismatchReason: string | null;
  fieldEvidence: Record<string, VisionFieldEvidenceEntry>;
  conflictingFields: string[];
  missingFields: string[];
  verificationStatus: "verified" | "pending" | "needs_review";
  inferredFields: string[];
  uncertainFields: string[];
  sourcePage: OcrPageType;
  engine: "gemini_vision" | "openai_vision";
}

const evidenceEntrySchema = z
  .object({
    originalText: z.string().nullable().optional(),
    sourcePage: z.string().nullable().optional(),
    evidence: z.string().nullable().optional(),
  })
  .optional();

const visionResponseSchema = z.object({
  title: z.string().nullable().optional(),
  subtitle: z.string().nullable().optional(),
  authors: z.array(z.string()).optional().default([]),
  editors: z.array(z.string()).optional().default([]),
  translators: z.array(z.string()).optional().default([]),
  isbn: z.string().nullable().optional(),
  isbn13: z.string().nullable().optional(),
  isbn10: z.string().nullable().optional(),
  printedBarcode: z.string().nullable().optional(),
  publisherName: z.string().nullable().optional(),
  publisherYear: z.string().nullable().optional(),
  reprintYear: z.string().nullable().optional(),
  publisherPlace: z.string().nullable().optional(),
  edition: z.string().nullable().optional(),
  volume: z.string().nullable().optional(),
  seriesName: z.string().nullable().optional(),
  pageCount: z.union([z.number().int().positive(), z.string()]).nullable().optional(),
  callNumber: z.string().nullable().optional(),
  subjectName: z.string().nullable().optional(),
  keywords: z.array(z.string()).optional().default([]),
  language: z.string().nullable().optional(),
  detectedMrp: z.string().nullable().optional(),
  printedMRP: z.string().nullable().optional(),
  invoicePrice: z.string().nullable().optional(),
  purchasePrice: z.string().nullable().optional(),
  billNumber: z.string().nullable().optional(),
  billDate: z.string().nullable().optional(),
  frontBackSameBook: z.boolean().optional().default(true),
  coverMismatchReason: z.string().nullable().optional(),
  fieldEvidence: z
    .object({
      title: evidenceEntrySchema,
      subtitle: evidenceEntrySchema,
      authors: evidenceEntrySchema,
      publisherName: evidenceEntrySchema,
      publisherYear: evidenceEntrySchema,
      edition: evidenceEntrySchema,
      isbn13: evidenceEntrySchema,
      pageCount: evidenceEntrySchema,
    })
    .optional(),
  conflictingFields: z.array(z.string()).optional().default([]),
  missingFields: z.array(z.string()).optional().default([]),
  verificationStatus: z.enum(["verified", "pending", "needs_review"]).optional().default("pending"),
  inferredFields: z.array(z.string()).optional().default([]),
  uncertainFields: z.array(z.string()).optional().default([]),
});

const EVIDENCE_SCHEMA_GEMINI = {
  type: "OBJECT",
  properties: {
    originalText: { type: "STRING", nullable: true },
    sourcePage: { type: "STRING", nullable: true },
    evidence: { type: "STRING", nullable: true },
  },
};

const GEMINI_VISION_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    title: { type: "STRING", nullable: true },
    subtitle: { type: "STRING", nullable: true },
    authors: { type: "ARRAY", items: { type: "STRING" } },
    editors: { type: "ARRAY", items: { type: "STRING" } },
    translators: { type: "ARRAY", items: { type: "STRING" } },
    isbn13: { type: "STRING", nullable: true },
    isbn10: { type: "STRING", nullable: true },
    printedBarcode: { type: "STRING", nullable: true },
    publisherName: { type: "STRING", nullable: true },
    publisherYear: { type: "STRING", nullable: true },
    reprintYear: { type: "STRING", nullable: true },
    publisherPlace: { type: "STRING", nullable: true },
    edition: { type: "STRING", nullable: true },
    volume: { type: "STRING", nullable: true },
    seriesName: { type: "STRING", nullable: true },
    pageCount: { type: "INTEGER", nullable: true },
    callNumber: { type: "STRING", nullable: true },
    subjectName: { type: "STRING", nullable: true },
    keywords: { type: "ARRAY", items: { type: "STRING" } },
    language: { type: "STRING", nullable: true },
    printedMRP: { type: "STRING", nullable: true },
    purchasePrice: { type: "STRING", nullable: true },
    billNumber: { type: "STRING", nullable: true },
    billDate: { type: "STRING", nullable: true },
    frontBackSameBook: { type: "BOOLEAN" },
    coverMismatchReason: { type: "STRING", nullable: true },
    fieldEvidence: {
      type: "OBJECT",
      properties: {
        title: EVIDENCE_SCHEMA_GEMINI,
        subtitle: EVIDENCE_SCHEMA_GEMINI,
        authors: EVIDENCE_SCHEMA_GEMINI,
        publisherName: EVIDENCE_SCHEMA_GEMINI,
        publisherYear: EVIDENCE_SCHEMA_GEMINI,
        edition: EVIDENCE_SCHEMA_GEMINI,
        isbn13: EVIDENCE_SCHEMA_GEMINI,
        pageCount: EVIDENCE_SCHEMA_GEMINI,
      },
    },
    conflictingFields: { type: "ARRAY", items: { type: "STRING" } },
    missingFields: { type: "ARRAY", items: { type: "STRING" } },
    verificationStatus: { type: "STRING" },
    inferredFields: { type: "ARRAY", items: { type: "STRING" } },
    uncertainFields: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["title", "authors", "editors", "translators", "frontBackSameBook", "verificationStatus"],
};

const OPENAI_EVIDENCE_SCHEMA = {
  type: ["object", "null"],
  additionalProperties: false,
  required: ["originalText", "sourcePage", "evidence"],
  properties: {
    originalText: { type: ["string", "null"] },
    sourcePage: { type: ["string", "null"] },
    evidence: { type: ["string", "null"] },
  },
};

const OPENAI_VISION_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "title",
    "subtitle",
    "authors",
    "editors",
    "translators",
    "isbn13",
    "isbn10",
    "printedBarcode",
    "publisherName",
    "publisherYear",
    "reprintYear",
    "publisherPlace",
    "edition",
    "volume",
    "seriesName",
    "pageCount",
    "callNumber",
    "subjectName",
    "keywords",
    "language",
    "printedMRP",
    "purchasePrice",
    "billNumber",
    "billDate",
    "frontBackSameBook",
    "coverMismatchReason",
    "fieldEvidence",
    "conflictingFields",
    "missingFields",
    "verificationStatus",
    "inferredFields",
    "uncertainFields",
  ],
  properties: {
    title: { type: ["string", "null"] },
    subtitle: { type: ["string", "null"] },
    authors: { type: "array", items: { type: "string" } },
    editors: { type: "array", items: { type: "string" } },
    translators: { type: "array", items: { type: "string" } },
    isbn13: { type: ["string", "null"] },
    isbn10: { type: ["string", "null"] },
    printedBarcode: { type: ["string", "null"] },
    publisherName: { type: ["string", "null"] },
    publisherYear: { type: ["string", "null"] },
    reprintYear: { type: ["string", "null"] },
    publisherPlace: { type: ["string", "null"] },
    edition: { type: ["string", "null"] },
    volume: { type: ["string", "null"] },
    seriesName: { type: ["string", "null"] },
    pageCount: { type: ["integer", "null"] },
    callNumber: { type: ["string", "null"] },
    subjectName: { type: ["string", "null"] },
    keywords: { type: "array", items: { type: "string" } },
    language: { type: ["string", "null"] },
    printedMRP: { type: ["string", "null"] },
    purchasePrice: { type: ["string", "null"] },
    billNumber: { type: ["string", "null"] },
    billDate: { type: ["string", "null"] },
    frontBackSameBook: { type: "boolean" },
    coverMismatchReason: { type: ["string", "null"] },
    fieldEvidence: {
      type: "object",
      additionalProperties: false,
      required: [
        "title",
        "subtitle",
        "authors",
        "publisherName",
        "publisherYear",
        "edition",
        "isbn13",
        "pageCount",
      ],
      properties: {
        title: OPENAI_EVIDENCE_SCHEMA,
        subtitle: OPENAI_EVIDENCE_SCHEMA,
        authors: OPENAI_EVIDENCE_SCHEMA,
        publisherName: OPENAI_EVIDENCE_SCHEMA,
        publisherYear: OPENAI_EVIDENCE_SCHEMA,
        edition: OPENAI_EVIDENCE_SCHEMA,
        isbn13: OPENAI_EVIDENCE_SCHEMA,
        pageCount: OPENAI_EVIDENCE_SCHEMA,
      },
    },
    conflictingFields: { type: "array", items: { type: "string" } },
    missingFields: { type: "array", items: { type: "string" } },
    verificationStatus: { type: "string", enum: ["verified", "pending", "needs_review"] },
    inferredFields: { type: "array", items: { type: "string" } },
    uncertainFields: { type: "array", items: { type: "string" } },
  },
};

function buildVisionPrompt(
  images: VisionImageInput[],
  ocrTextHint?: string,
  strictJsonReminder = false
): string {
  const labels = images.map((img, i) => `Image ${i + 1}: ${img.pageType}`).join(", ");
  return [
    "You are an expert professional librarian and computer-vision book-cover analyst extracting verified bibliographic metadata from physical book photographs.",
    `Uploaded images: ${labels}.`,
    ocrTextHint ? `Supplementary OCR text & line bounding-box hierarchy:\n${ocrTextHint}` : "",
    "SEMANTIC BOOK UNDERSTANDING RULES:",
    "1. Analyze cover layout, visual hierarchy, font size, position, author indicators, publisher logos/imprints, edition statements, ISBN labels, copyright notices, series names, volume numbers, and multilingual scripts (English, Tamil, Hindi).",
    "2. NEVER assume the largest text on the cover is the title. NEVER assume the topmost/first line is the title! Famous authors or series headers frequently appear at the top in larger letters while the book title appears below.",
    "3. STRICT TITLE RULES: `title` must contain ONLY the true main book title. Exclude author names, publisher names/logos, ISBNs, prices/MRP, promotional slogans ('Bestseller', 'Strictly as per syllabus'), review quotes, and copyright text. Preserve original spelling, language, punctuation, and capitalization. NEVER translate Tamil or Hindi titles into English!",
    "4. STRICT SUBTITLE RULES: Put subtitles into `subtitle` separately from `title`.",
    "5. STRICT AUTHOR RULES: Look for contextual indicators (`By`, `Written by`, `Author`, `Authors`, `Authored by`, `ஆசிரியர்`, `எழுதியவர்`, `लेखक`) AND cover typography. Preserve exact spelling and original author order in `authors`. Do NOT put editors (`Edited by`, `பதிப்பாசிரியர்`, `संपादक`), translators (`Translated by`, `மொழிபெயர்ப்பு`), foreword/preface/review writers, illustrators, publishers, printers, or distributors into `authors`! Put editors into `editors` and translators into `translators`.",
    "6. PUBLISHER & EDITION RULES: Identify the actual publishing organization (NOT printer/distributor/bookseller) in `publisherName`. Distinguish edition (`1st Edition`, `Revised Edition`, `3rd Edition`) and volume (`Vol. 2`) accurately. Distinguish the edition's publication year (`publisherYear`) from reprint/impression years (`reprintYear`) — NEVER put a reprint year into `publisherYear`!",
    "7. MULTI-IMAGE CROSS-CHECK: Use `title_page` as primary evidence for title & authors when present; use `copyright_page` for publisher, publication year, ISBN, edition, and place; use `back_cover` for barcode, ISBN, and `printedMRP`. NEVER let back-cover blurbs overwrite front-cover title. Check if front and back images clearly belong to the same book (`frontBackSameBook`: false with `coverMismatchReason` if mismatched!).",
    "8. PRICE vs MRP: Put printed cover/back MRP ONLY in `printedMRP`. Fill `purchasePrice`, `billNumber`, `billDate` ONLY if a `purchase_invoice` image is present.",
    "9. NEVER GUESS: Set unreadable/absent fields to null or []. List ambiguous/blurry fields in `uncertainFields` and `missingFields`. Provide short supporting quotes/observations in `fieldEvidence`.",
    strictJsonReminder ? "10. CRITICAL: Return ONLY raw valid JSON matching the exact schema — no markdown fences or commentary." : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function parseJsonSafe(rawText: string): Record<string, unknown> | null {
  const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() || rawText.trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function normalizeVisionPayload(
  raw: z.infer<typeof visionResponseSchema>,
  images: VisionImageInput[],
  engine: "gemini_vision" | "openai_vision"
): VisionExtractedPayload {
  const isbnCandidate = raw.isbn13 ?? raw.isbn ?? raw.isbn10 ?? null;
  const normIsbn = isbnCandidate ? normalizeIsbn(isbnCandidate) : null;
  const norm10 = raw.isbn10 ? normalizeIsbn(raw.isbn10) : null;
  const hasInvoice = images.some((i) => i.pageType === "purchase_invoice");
  const firstPageType: OcrPageType =
    images.find((i) => i.pageType === "title_page")?.pageType ??
    images.find((i) => i.pageType === "front_cover")?.pageType ??
    images[0]?.pageType ??
    "front_cover";

  let cleanTitle = sanitizeUntrustedText(raw.title, 350);
  let cleanSubtitle = sanitizeUntrustedText(raw.subtitle, 250);

  if (
    cleanTitle &&
    (containsIsbnPattern(cleanTitle) ||
      looksLikePriceOrMrp(cleanTitle) ||
      looksLikePromotionalSlogan(cleanTitle) ||
      looksLikeCopyrightOrNoise(cleanTitle))
  ) {
    cleanTitle = null;
  }

  if (cleanTitle && !cleanSubtitle) {
    const split = splitTitleAndSubtitle(cleanTitle, cleanSubtitle);
    cleanTitle = split.title;
    cleanSubtitle = split.subtitle;
  }

  const publisherName = sanitizeUntrustedText(raw.publisherName, 200);
  const rawAuthors = raw.authors
    .map((a) => sanitizeUntrustedText(a, 120) ?? "")
    .filter(Boolean);
  const sanitizedAuthors = sanitizeAuthorCandidates(rawAuthors, {
    publisherName,
  });

  const cleanEditors = normalizeTextList(
    (raw.editors ?? []).map((e) => sanitizeUntrustedText(e, 120) ?? "").filter(Boolean)
  );
  const cleanTranslators = normalizeTextList(
    (raw.translators ?? []).map((t) => sanitizeUntrustedText(t, 120) ?? "").filter(Boolean)
  );

  // Guard against title accidentally equal to author1
  const uncertainSet = new Set(raw.uncertainFields ?? []);
  const conflictingSet = new Set(raw.conflictingFields ?? []);
  if (
    cleanTitle &&
    sanitizedAuthors.authors[0] &&
    cleanTitle.trim().toLowerCase() === sanitizedAuthors.authors[0].trim().toLowerCase()
  ) {
    conflictingSet.add("title");
    conflictingSet.add("authors");
    uncertainSet.add("title");
    uncertainSet.add("authors");
  }

  const rawPageCount =
    typeof raw.pageCount === "number"
      ? raw.pageCount
      : typeof raw.pageCount === "string" && /^\d+$/.test(raw.pageCount.trim())
        ? Number(raw.pageCount.trim())
        : null;

  const mrpValue = sanitizeUntrustedText(raw.printedMRP ?? raw.detectedMrp, 40);
  const invoicePriceVal = hasInvoice
    ? sanitizeUntrustedText(raw.purchasePrice ?? raw.invoicePrice, 40)
    : null;

  const fieldEvidence: Record<string, VisionFieldEvidenceEntry> = {};
  if (raw.fieldEvidence) {
    for (const [k, v] of Object.entries(raw.fieldEvidence)) {
      if (v) {
        fieldEvidence[k] = {
          originalText: sanitizeUntrustedText(v.originalText, 240),
          sourcePage: sanitizeUntrustedText(v.sourcePage, 40),
          evidence: sanitizeUntrustedText(v.evidence, 240),
        };
      }
    }
  }

  const pubYear = extractYear(raw.publisherYear ?? "");
  const repYear = extractYear(raw.reprintYear ?? "");
  const finalPubYear =
    pubYear && repYear && pubYear === repYear && !raw.publisherYear?.includes(repYear)
      ? pubYear
      : pubYear;

  const missingSet = new Set(raw.missingFields ?? []);
  if (!cleanTitle) missingSet.add("title");
  if (sanitizedAuthors.authors.length === 0) missingSet.add("authors");
  if (!(normIsbn?.isValid ? normIsbn.isbn13 : null)) missingSet.add("isbn13");
  if (!publisherName) missingSet.add("publisherName");
  if (!finalPubYear) missingSet.add("publisherYear");

  const resolvedLanguage =
    sanitizeUntrustedText(raw.language, 40) ?? detectScriptLanguage(cleanTitle);

  return {
    title: cleanTitle,
    subtitle: cleanSubtitle,
    authors: sanitizedAuthors.authors,
    editors: cleanEditors,
    translators: cleanTranslators,
    isbn13: normIsbn?.isValid ? normIsbn.isbn13 : norm10?.isValid ? norm10.isbn13 : null,
    isbn10: normIsbn?.isValid ? normIsbn.isbn10 : norm10?.isValid ? norm10.isbn10 : null,
    printedBarcode: sanitizeUntrustedText(raw.printedBarcode, 40),
    publisherName,
    publisherYear: finalPubYear,
    reprintYear: repYear,
    publisherPlace: sanitizeUntrustedText(raw.publisherPlace, 120),
    edition: sanitizeUntrustedText(raw.edition, 100),
    volume: sanitizeUntrustedText(raw.volume, 80),
    seriesName: sanitizeUntrustedText(raw.seriesName, 140),
    pageCount: rawPageCount && rawPageCount > 0 ? String(rawPageCount) : null,
    callNumber: sanitizeUntrustedText(raw.callNumber, 100),
    subjectName: sanitizeUntrustedText(raw.subjectName, 150),
    keywords: normalizeTextList(
      (raw.keywords ?? []).map((k) => sanitizeUntrustedText(k, 80) ?? "").filter(Boolean)
    ),
    language: resolvedLanguage,
    detectedMrp: mrpValue,
    printedMRP: mrpValue,
    invoicePrice: invoicePriceVal,
    purchasePrice: invoicePriceVal,
    billNumber: hasInvoice ? sanitizeUntrustedText(raw.billNumber, 80) : null,
    billDate: hasInvoice ? sanitizeUntrustedText(raw.billDate, 20) : null,
    frontBackSameBook: raw.frontBackSameBook !== false,
    coverMismatchReason:
      raw.frontBackSameBook === false
        ? sanitizeUntrustedText(
            raw.coverMismatchReason ?? "Front and back cover photographs appear to belong to different books.",
            250
          )
        : null,
    fieldEvidence,
    conflictingFields: Array.from(conflictingSet),
    missingFields: Array.from(missingSet),
    verificationStatus:
      raw.frontBackSameBook === false || conflictingSet.size > 0
        ? "needs_review"
        : raw.verificationStatus ?? "pending",
    inferredFields: raw.inferredFields ?? [],
    uncertainFields: Array.from(uncertainSet),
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

  const imageParts: Array<Record<string, unknown>> = images.map((img) => ({
    inline_data: {
      mime_type: "image/jpeg",
      data: img.base64Jpeg.replace(/^data:image\/\w+;base64,/, ""),
    },
  }));

  let lastStatus = 502;
  let lastError = "Gemini Vision request failed.";

  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt = buildVisionPrompt(images, ocrTextHint, attempt > 0);
    const parts: Array<Record<string, unknown>> = [{ text: prompt }, ...imageParts];

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(22_000),
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature: 0,
            responseMimeType: "application/json",
            responseSchema: GEMINI_VISION_RESPONSE_SCHEMA,
          },
        }),
        cache: "no-store",
      });

      if (!res.ok) {
        lastStatus = res.status;
        lastError =
          res.status === 429
            ? "Gemini Vision quota exceeded. Free Tesseract OCR remains intact."
            : `Gemini Vision returned HTTP ${res.status}.`;
        if ((res.status === 429 || res.status >= 500) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 450));
          continue;
        }
        return { ok: false, status: lastStatus, error: lastError };
      }

      const body = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const jsonText = body.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      const jsonObj = parseJsonSafe(jsonText);
      const parsed = jsonObj ? visionResponseSchema.safeParse(jsonObj) : null;

      if (!parsed?.success) {
        lastStatus = 502;
        lastError = "Gemini Vision returned malformed or invalid structured JSON.";
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        return { ok: false, status: 502, error: lastError };
      }

      return {
        ok: true,
        status: 200,
        extracted: normalizeVisionPayload(parsed.data, images, "gemini_vision"),
      };
    } catch (err) {
      lastStatus = 502;
      lastError = err instanceof Error ? err.message : "Gemini Vision request failed.";
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
    }
  }

  return { ok: false, status: lastStatus, error: lastError };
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

  const imageInputs: Array<Record<string, unknown>> = images.map((img) => ({
    type: "input_image",
    image_url: img.base64Jpeg.startsWith("data:image/")
      ? img.base64Jpeg
      : `data:image/jpeg;base64,${img.base64Jpeg}`,
  }));

  let lastStatus = 502;
  let lastError = "OpenAI Vision request failed.";

  for (let attempt = 0; attempt < 2; attempt++) {
    const content: Array<Record<string, unknown>> = [
      { type: "input_text", text: buildVisionPrompt(images, ocrTextHint, attempt > 0) },
      ...imageInputs,
    ];

    try {
      const res = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.openaiApiKey}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(24_000),
        body: JSON.stringify({
          model: cfg.openaiModel,
          input: [{ role: "user", content }],
          text: {
            format: {
              type: "json_schema",
              name: "BookCoverExtraction",
              strict: true,
              schema: OPENAI_VISION_JSON_SCHEMA,
            },
          },
        }),
        cache: "no-store",
      });

      if (!res.ok) {
        lastStatus = res.status;
        lastError = `OpenAI Vision returned HTTP ${res.status}.`;
        if ((res.status === 429 || res.status >= 500) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 450));
          continue;
        }
        return { ok: false, status: lastStatus, error: lastError };
      }

      const body = (await res.json()) as {
        output_text?: string;
        output?: Array<{ content?: Array<{ text?: string }> }>;
      };
      const rawText =
        body.output_text ??
        body.output?.[0]?.content?.find((c) => typeof c.text === "string")?.text ??
        "";
      const jsonObj = parseJsonSafe(rawText);
      const parsed = jsonObj ? visionResponseSchema.safeParse(jsonObj) : null;

      if (!parsed?.success) {
        lastStatus = 502;
        lastError = "OpenAI Vision returned unexpected JSON schema.";
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        return { ok: false, status: 502, error: lastError };
      }

      return {
        ok: true,
        status: 200,
        extracted: normalizeVisionPayload(parsed.data, images, "openai_vision"),
      };
    } catch (err) {
      lastStatus = 502;
      lastError = err instanceof Error ? err.message : "OpenAI Vision request failed.";
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
    }
  }

  return { ok: false, status: lastStatus, error: lastError };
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
    editors: payload.editors.length > 0 ? payload.editors : undefined,
    translators: payload.translators.length > 0 ? payload.translators : undefined,
    page_count: payload.pageCount ? Number(payload.pageCount) : null,
    edition: payload.edition,
    volume: payload.volume,
    series_name: payload.seriesName,
    publisher_name: payload.publisherName,
    publisher_year: payload.publisherYear,
    reprint_year: payload.reprintYear,
    publisher_place: payload.publisherPlace,
    subjects: payload.subjectName ? [payload.subjectName] : [],
    keywords: payload.keywords,
    description: null,
    language: payload.language,
    cover_url: null,
    metadata_source: src,
    field_sources: fieldSources,
    conflicts: [],
    lowConfidenceFields: payload.uncertainFields,
    extractionVersion: METADATA_EXTRACTION_VERSION,
  };
}
