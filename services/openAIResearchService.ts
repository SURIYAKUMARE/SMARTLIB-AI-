import { z } from "zod";
import type { NormalizedBookMetadata, SourceReference } from "@/types";
import { getServerAiConfig } from "@/lib/ai/config";
import { extractYear, normalizeTextList } from "@/lib/metadata/normalize";
import { normalizeIsbn } from "@/services/isbnValidator";
import { hasSupportingEvidence, sanitizeUntrustedText, verifyBarcodeCandidate } from "@/services/metadataVerifier";
import { containsIsbnPattern, sanitizeAuthorCandidates } from "@/lib/metadata/fieldGuards";

export interface OpenAIResearchResult {
  status: "found" | "partial_match" | "not_found" | "unavailable" | "api_error" | "skipped";
  metadata: NormalizedBookMetadata | null;
  sourceReferences: SourceReference[];
  error?: string;
}

const openaiBookSchema = z.object({
  identified: z.boolean(),
  title: z.string().nullable(),
  subtitle: z.string().nullable(),
  authors: z.array(z.string()),
  isbn13: z.string().nullable(),
  isbn10: z.string().nullable(),
  publisherName: z.string().nullable(),
  publisherYear: z.string().nullable(),
  publisherPlace: z.string().nullable(),
  edition: z.string().nullable(),
  volume: z.string().nullable(),
  pageCount: z.number().int().nullable(),
  subjects: z.array(z.string()),
  keywords: z.array(z.string()),
  evidenceSummary: z.string().nullable(),
  sourceUrls: z.array(z.string()),
});

const OPENAI_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "identified",
    "title",
    "subtitle",
    "authors",
    "isbn13",
    "isbn10",
    "publisherName",
    "publisherYear",
    "publisherPlace",
    "edition",
    "volume",
    "pageCount",
    "subjects",
    "keywords",
    "evidenceSummary",
    "sourceUrls",
  ],
  properties: {
    identified: { type: "boolean" },
    title: { type: ["string", "null"] },
    subtitle: { type: ["string", "null"] },
    authors: { type: "array", items: { type: "string" } },
    isbn13: { type: ["string", "null"] },
    isbn10: { type: ["string", "null"] },
    publisherName: { type: ["string", "null"] },
    publisherYear: { type: ["string", "null"] },
    publisherPlace: { type: ["string", "null"] },
    edition: { type: ["string", "null"] },
    volume: { type: ["string", "null"] },
    pageCount: { type: ["integer", "null"] },
    subjects: { type: "array", items: { type: "string" } },
    keywords: { type: "array", items: { type: "string" } },
    evidenceSummary: { type: ["string", "null"] },
    sourceUrls: { type: "array", items: { type: "string" } },
  },
};

interface OpenAIResponsesPayload {
  output_text?: string;
  output?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      text?: string;
      annotations?: Array<{ type?: string; url?: string; title?: string }>;
    }>;
  }>;
}

function extractCitationsAndText(payload: OpenAIResponsesPayload): {
  text: string;
  citations: SourceReference[];
} {
  let text = payload.output_text ?? "";
  const citations: SourceReference[] = [];
  const seenUrls = new Set<string>();

  for (const outItem of payload.output ?? []) {
    for (const contentItem of outItem.content ?? []) {
      if (!text && typeof contentItem.text === "string") {
        text = contentItem.text;
      }
      for (const ann of contentItem.annotations ?? []) {
        const url = ann.url?.trim();
        if (url && /^https?:\/\//i.test(url) && !seenUrls.has(url)) {
          seenUrls.add(url);
          citations.push({
            provider: "openai_research",
            label: sanitizeUntrustedText(ann.title ?? "OpenAI Web Citation", 120) || "Web Citation",
            url,
            title: sanitizeUntrustedText(ann.title ?? "", 160) || undefined,
            retrievedAt: new Date().toISOString(),
          });
        }
      }
    }
  }

  return { text, citations };
}

/**
 * Level 5 & Secondary Research via OpenAI Responses API (`tools: [{ type: "web_search" }]`).
 * Active ONLY when Advanced AI Mode is approved by an Administrator and configured.
 */
export async function researchBookWithOpenAI(options: {
  rawBarcode?: string;
  isbn13?: string | null;
  isbn10?: string | null;
  knownTitle?: string | null;
  knownAuthor?: string | null;
  knownPublisher?: string | null;
  knownEdition?: string | null;
  missingFields?: string[];
  queries?: string[];
  signal?: AbortSignal;
}): Promise<OpenAIResearchResult> {
  const cfg = getServerAiConfig();
  if (!cfg.enableOpenaiSearch) {
    return {
      status: "skipped",
      metadata: null,
      sourceReferences: [],
      error: "ENABLE_OPENAI_SEARCH is false.",
    };
  }

  if (!cfg.openaiApiKey) {
    return {
      status: "unavailable",
      metadata: null,
      sourceReferences: [],
      error: "OPENAI_API_KEY is not configured.",
    };
  }

  const prompt = [
    "Verify this physical book using web_search ONLY. Do NOT invent or assume any missing fields.",
    options.isbn13 ? `Target ISBN-13: ${options.isbn13}` : "",
    options.isbn10 ? `Target ISBN-10: ${options.isbn10}` : "",
    options.rawBarcode ? `Scanned Barcode: ${options.rawBarcode}` : "",
    options.knownTitle ? `Title: ${options.knownTitle}` : "",
    options.knownAuthor ? `Author: ${options.knownAuthor}` : "",
    options.knownPublisher ? `Publisher: ${options.knownPublisher}` : "",
    options.knownEdition ? `Edition: ${options.knownEdition}` : "",
    options.missingFields?.length ? `Missing Fields: ${options.missingFields.join(", ")}` : "",
    options.queries?.length ? `Search queries: ${options.queries.join(" | ")}` : "",
    "Put ONLY the main book title in title (never author names, publishers, ISBNs, or promotional slogans). Preserve original spelling and non-English (e.g. Tamil/Hindi) script without translating.",
    "Put ONLY primary authors in authors (never editors, translators, publishers, or years). Put the edition publication year (not reprint year) in publisherYear.",
    "Include supporting publisher, library catalogue, or bookseller URLs in sourceUrls.",
    options.isbn13 || options.isbn10 || options.rawBarcode
      ? "Set identified=false if web evidence does not confirm the exact edition/ISBN."
      : "Find the authoritative edition matching this Title and/or Author and fill all verifiable bibliographic fields (including ISBN-13, ISBN-10, subtitle, authors, publisher, year, place, edition, volume, pageCount, subjects, keywords). Set identified=false if no reliable web source confirms it.",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18_000);
    if (options.signal) {
      options.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }

    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.openaiApiKey}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: cfg.openaiModel,
        instructions:
          "You are an evidence-based library cataloguing research assistant. Never fabricate book metadata.",
        input: [
          {
            role: "user",
            content: [{ type: "input_text", text: prompt }],
          },
        ],
        tools: [{ type: "web_search" }],
        text: {
          format: {
            type: "json_schema",
            name: "VerifiedBookMetadata",
            strict: true,
            schema: OPENAI_JSON_SCHEMA,
          },
        },
      }),
      cache: "no-store",
    });
    clearTimeout(timer);

    if (!res.ok) {
      return {
        status: "api_error",
        metadata: null,
        sourceReferences: [],
        error:
          res.status === 429
            ? "OpenAI API quota exceeded (HTTP 429)."
            : `OpenAI API returned HTTP ${res.status}.`,
      };
    }

    const payload = (await res.json()) as OpenAIResponsesPayload;
    const { text, citations } = extractCitationsAndText(payload);

    let parsedRaw: unknown;
    try {
      parsedRaw = JSON.parse(text);
    } catch {
      return { status: "not_found", metadata: null, sourceReferences: citations };
    }

    const parsed = openaiBookSchema.safeParse(parsedRaw);
    if (!parsed.success || !parsed.data.identified || !parsed.data.title?.trim()) {
      return { status: "not_found", metadata: null, sourceReferences: citations };
    }

    const d = parsed.data;
    for (const u of d.sourceUrls) {
      if (/^https?:\/\//i.test(u.trim()) && !citations.some((c) => c.url === u.trim())) {
        citations.push({
          provider: "openai_research",
          label: "OpenAI Web Source",
          url: u.trim(),
          retrievedAt: new Date().toISOString(),
        });
      }
    }

    if (!hasSupportingEvidence({ sourceUrls: citations })) {
      return {
        status: "not_found",
        metadata: null,
        sourceReferences: [],
        error: "OpenAI response had no supporting web URLs and was rejected.",
      };
    }

    const cleanTitle = sanitizeUntrustedText(d.title, 350);
    if (!cleanTitle || containsIsbnPattern(cleanTitle)) {
      return { status: "not_found", metadata: null, sourceReferences: citations };
    }

    const normIsbn = d.isbn13
      ? normalizeIsbn(d.isbn13)
      : d.isbn10
        ? normalizeIsbn(d.isbn10)
        : null;
    const publisherName = sanitizeUntrustedText(d.publisherName, 200);
    const authors = sanitizeAuthorCandidates(
      d.authors.map((a) => sanitizeUntrustedText(a, 120) ?? "").filter(Boolean),
      { publisherName }
    ).authors;
    const publisherYear = extractYear(d.publisherYear ?? "");
    const publisherPlace = sanitizeUntrustedText(d.publisherPlace, 120);
    const edition = sanitizeUntrustedText(d.edition, 100);
    const volume = sanitizeUntrustedText(d.volume, 80);
    const subjects = normalizeTextList(
      d.subjects.map((s) => sanitizeUntrustedText(s, 100) ?? "").filter(Boolean)
    );
    const keywords = normalizeTextList([
      ...d.keywords.map((k) => sanitizeUntrustedText(k, 80) ?? "").filter(Boolean),
      ...subjects,
    ]);

    const fieldSources: Record<string, "openai_research"> = { title: "openai_research" };
    if (d.subtitle) fieldSources.subtitle = "openai_research";
    if (authors.length > 0) fieldSources.authors = "openai_research";
    if (publisherName) fieldSources.publisher_name = "openai_research";
    if (publisherYear) fieldSources.publisher_year = "openai_research";
    if (publisherPlace) fieldSources.publisher_place = "openai_research";
    if (edition) fieldSources.edition = "openai_research";
    if (volume) fieldSources.volume = "openai_research";
    if (d.pageCount && d.pageCount > 0) fieldSources.page_count = "openai_research";
    if (subjects.length > 0) fieldSources.subjects = "openai_research";
    if (keywords.length > 0) fieldSources.keywords = "openai_research";

    const metadata: NormalizedBookMetadata = {
      isbn_13: normIsbn?.isValid ? normIsbn.isbn13 : options.isbn13 ?? null,
      isbn_10: normIsbn?.isValid ? normIsbn.isbn10 : options.isbn10 ?? null,
      title: cleanTitle,
      subtitle: sanitizeUntrustedText(d.subtitle, 250),
      authors,
      page_count: d.pageCount && d.pageCount > 0 ? d.pageCount : null,
      edition,
      volume,
      publisher_name: publisherName,
      publisher_year: publisherYear,
      publisher_place: publisherPlace,
      subjects,
      keywords,
      description: sanitizeUntrustedText(d.evidenceSummary, 400),
      language: null,
      cover_url: null,
      metadata_source: "openai_research",
      field_sources: fieldSources,
      conflicts: [],
      sourceUrls: citations,
    };

    const verify = verifyBarcodeCandidate(
      metadata,
      options.isbn13,
      options.isbn10,
      true,
      citations
    );
    if (!verify.accepted) {
      return {
        status: "not_found",
        metadata: null,
        sourceReferences: citations,
        error: verify.reason,
      };
    }

    const complete = Boolean(metadata.title && metadata.authors.length > 0 && metadata.publisher_name);
    return {
      status: complete ? "found" : "partial_match",
      metadata,
      sourceReferences: citations,
    };
  } catch (err) {
    return {
      status: "api_error",
      metadata: null,
      sourceReferences: [],
      error: err instanceof Error ? err.message : "OpenAI research request failed.",
    };
  }
}
