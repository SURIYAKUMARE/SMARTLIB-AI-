import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  MetadataSource,
  NormalizedBookMetadata,
  SourceReference,
  TwoPassVerificationIssue,
  TwoPassVerificationReport,
} from "@/types";
import { canUseProviderWithinBudget, getLibraryAiPolicy, getServerAiConfig, logProviderUsage } from "@/lib/ai/config";
import { callGeminiGenerateContent } from "@/services/geminiClient";
import { normalizeTextList } from "@/lib/metadata/normalize";
import {
  hasNonLatinIndicScript,
  inspectMetadataAnomalies,
  looksLikePublisherOrOrg,
  sanitizeAuthorCandidates,
} from "@/lib/metadata/fieldGuards";
import { hasAuthoritativeOrPhysicalBacking, sanitizeUntrustedText } from "@/services/metadataVerifier";

export interface TwoPassVerificationInput {
  metadata: NormalizedBookMetadata;
  ocrTextHint?: string;
  onlineCandidates?: NormalizedBookMetadata[];
  sourceReferences?: SourceReference[];
  extractorProvider?: "gemini" | "openai" | "ocr" | "catalogue";
  hasPhysicalImages?: boolean;
  coverMismatchDetected?: boolean;
  coverMismatchReason?: string | null;
  skipAiCall?: boolean;
  supabase?: SupabaseClient | null;
  actorId?: string | null;
  signal?: AbortSignal;
}

export interface TwoPassVerificationResult {
  metadata: NormalizedBookMetadata;
  report: TwoPassVerificationReport;
}

const pass2AiSchema = z.object({
  isTitleValid: z.boolean(),
  areAuthorsValid: z.boolean(),
  titleAuthorSwapped: z.boolean(),
  publisherInAuthors: z.boolean(),
  editionYearConsistent: z.boolean(),
  proposedTitle: z.string().nullable().optional(),
  proposedSubtitle: z.string().nullable().optional(),
  proposedAuthors: z.array(z.string()).optional().default([]),
  proposedPublisher: z.string().nullable().optional(),
  evidenceReason: z.string().nullable().optional(),
  issues: z
    .array(
      z.object({
        field: z.string(),
        severity: z.enum(["error", "warning", "info"]).default("warning"),
        message: z.string(),
      })
    )
    .optional()
    .default([]),
});

const PASS2_GEMINI_SCHEMA = {
  type: "OBJECT",
  properties: {
    isTitleValid: { type: "BOOLEAN" },
    areAuthorsValid: { type: "BOOLEAN" },
    titleAuthorSwapped: { type: "BOOLEAN" },
    publisherInAuthors: { type: "BOOLEAN" },
    editionYearConsistent: { type: "BOOLEAN" },
    proposedTitle: { type: "STRING", nullable: true },
    proposedSubtitle: { type: "STRING", nullable: true },
    proposedAuthors: { type: "ARRAY", items: { type: "STRING" } },
    proposedPublisher: { type: "STRING", nullable: true },
    evidenceReason: { type: "STRING", nullable: true },
    issues: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          field: { type: "STRING" },
          severity: { type: "STRING" },
          message: { type: "STRING" },
        },
        required: ["field", "severity", "message"],
      },
    },
  },
  required: [
    "isTitleValid",
    "areAuthorsValid",
    "titleAuthorSwapped",
    "publisherInAuthors",
    "editionYearConsistent",
  ],
};

const PASS2_OPENAI_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "isTitleValid",
    "areAuthorsValid",
    "titleAuthorSwapped",
    "publisherInAuthors",
    "editionYearConsistent",
    "proposedTitle",
    "proposedSubtitle",
    "proposedAuthors",
    "proposedPublisher",
    "evidenceReason",
    "issues",
  ],
  properties: {
    isTitleValid: { type: "boolean" },
    areAuthorsValid: { type: "boolean" },
    titleAuthorSwapped: { type: "boolean" },
    publisherInAuthors: { type: "boolean" },
    editionYearConsistent: { type: "boolean" },
    proposedTitle: { type: ["string", "null"] },
    proposedSubtitle: { type: ["string", "null"] },
    proposedAuthors: { type: "array", items: { type: "string" } },
    proposedPublisher: { type: ["string", "null"] },
    evidenceReason: { type: ["string", "null"] },
    issues: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["field", "severity", "message"],
        properties: {
          field: { type: "string" },
          severity: { type: "string", enum: ["error", "warning", "info"] },
          message: { type: "string" },
        },
      },
    },
  },
};

function normText(v?: string | null): string {
  return (v ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildPass2VerifierPrompt(input: TwoPassVerificationInput): string {
  const m = input.metadata;
  const onlineSummary = (input.onlineCandidates ?? [])
    .slice(0, 4)
    .map(
      (c, i) =>
        `Candidate ${i + 1} [${c.metadata_source}]: title="${c.title}", subtitle="${c.subtitle ?? ""}", authors=[${c.authors.join(", ")}], publisher="${c.publisher_name ?? ""}", year="${c.publisher_year ?? ""}", edition="${c.edition ?? ""}", isbn13="${c.isbn_13 ?? ""}"`
    )
    .join("\n");

  return [
    "You are Pass 2: Independent Book Metadata Verifier for a professional academic library.",
    "Critically audit Pass 1 extracted fields against physical OCR text and online catalogue records.",
    "EXTRACTED RECORD:",
    JSON.stringify({
      title: m.title,
      subtitle: m.subtitle,
      authors: m.authors,
      editors: m.editors ?? [],
      translators: m.translators ?? [],
      isbn13: m.isbn_13,
      publisherName: m.publisher_name,
      publisherYear: m.publisher_year,
      reprintYear: m.reprint_year ?? null,
      edition: m.edition,
      volume: m.volume,
      pageCount: m.page_count,
    }),
    input.ocrTextHint ? `OBSERVED OCR / COVER TEXT:\n${input.ocrTextHint.slice(0, 3500)}` : "",
    onlineSummary ? `ONLINE CATALOGUE CANDIDATES:\n${onlineSummary}` : "ONLINE CATALOGUE CANDIDATES: None",
    "AUDIT CHECKLIST:",
    "1. Is `title` genuinely the main book title (not an author name, publisher, ISBN, promotional slogan, or translated version of a Tamil/Hindi cover title)?",
    "2. Are `authors` genuinely primary authors (not editors, translators, reviewers, publishers, printers, or publication years)?",
    "3. Were Title and Author accidentally swapped because the author's name was larger or appeared first on the cover?",
    "4. Is any publisher/press misclassified in `authors`?",
    "5. Are edition, ISBN, and publication year consistent (without confusing reprint year for edition year)?",
    "6. Propose `proposedTitle` / `proposedAuthors` / `proposedPublisher` ONLY if directly proven by the observed OCR text or online catalogue candidates above. Never invent values.",
    "Return ONLY valid JSON.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function callGeminiVerifier(
  prompt: string,
  signal?: AbortSignal
): Promise<z.infer<typeof pass2AiSchema> | null> {
  const cfg = getServerAiConfig();
  if (!cfg.geminiApiKey) return null;

  try {
    const res = await callGeminiGenerateContent({
      apiKey: cfg.geminiApiKey,
      primaryModel: cfg.geminiModel,
      signal,
      timeoutMs: 14_000,
      stripSchemaOn400: true,
      buildBody: ({ useSchema }) => ({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: useSchema
          ? {
              temperature: 0,
              responseMimeType: "application/json",
              responseSchema: PASS2_GEMINI_SCHEMA,
            }
          : {
              temperature: 0,
              responseMimeType: "application/json",
            },
      }),
    });
    if (!res.ok || !res.data) return null;
    const body = res.data as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const raw = body.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    const parsed = pass2AiSchema.safeParse(JSON.parse(raw.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function callOpenAIVerifier(
  prompt: string,
  signal?: AbortSignal
): Promise<z.infer<typeof pass2AiSchema> | null> {
  const cfg = getServerAiConfig();
  if (!cfg.openaiApiKey) return null;

  try {
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.openaiApiKey}`,
        "Content-Type": "application/json",
      },
      signal: signal ?? AbortSignal.timeout(16_000),
      body: JSON.stringify({
        model: cfg.openaiModel,
        instructions:
          "You are an independent library cataloguing verifier. Reject unsupported claims and detect title/author swaps.",
        input: [{ role: "user", content: [{ type: "input_text", text: prompt }] }],
        text: {
          format: {
            type: "json_schema",
            name: "MetadataPass2Verification",
            strict: true,
            schema: PASS2_OPENAI_SCHEMA,
          },
        },
      }),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      output_text?: string;
      output?: Array<{ content?: Array<{ text?: string }> }>;
    };
    const raw =
      body.output_text ??
      body.output?.[0]?.content?.find((c) => typeof c.text === "string")?.text ??
      "";
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    const parsed = pass2AiSchema.safeParse(JSON.parse(raw.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Pass 2: Independent Book Metadata Verifier (Section 10).
 * Combines deterministic bibliographic guards, physical/online evidence checks,
 * and an independent Pass 2 AI verifier (dual-provider when configured, or independent Pass 2 prompt).
 */
export async function verifyBookMetadataTwoPass(
  input: TwoPassVerificationInput
): Promise<TwoPassVerificationResult> {
  let working: NormalizedBookMetadata = {
    ...input.metadata,
    authors: [...(input.metadata.authors ?? [])],
    field_sources: { ...(input.metadata.field_sources ?? {}) },
    conflicts: [...(input.metadata.conflicts ?? [])],
    lowConfidenceFields: [...(input.metadata.lowConfidenceFields ?? [])],
  };

  const issues: TwoPassVerificationIssue[] = [];
  const autoCorrectedFields: TwoPassVerificationReport["autoCorrectedFields"] = [];

  if (input.coverMismatchDetected) {
    issues.push({
      field: "title",
      severity: "error",
      code: "cover_mismatch",
      message:
        input.coverMismatchReason ??
        "Front and back cover photographs appear to belong to different books. Verify before saving.",
    });
  }

  // 1. Check whether physical or authoritative catalogue evidence backs the record
  const sourceList: Array<{ source: MetadataSource; sourceUrl?: string }> = [
    ...(input.hasPhysicalImages ? [{ source: "ocr" as MetadataSource }] : []),
    ...Object.values(working.field_sources)
      .filter((s): s is MetadataSource => s !== "manual")
      .map((s) => ({
        source: s,
        sourceUrl: input.sourceReferences?.[0]?.url ?? working.sourceUrls?.[0]?.url,
      })),
    ...(input.sourceReferences ?? [])
      .filter((r) => r.provider !== "manual")
      .map((r) => ({ source: r.provider as MetadataSource, sourceUrl: r.url })),
  ];

  const hasExternalOrPhysicalEvidence =
    Boolean(input.hasPhysicalImages) || hasAuthoritativeOrPhysicalBacking(sourceList);

  if (!hasExternalOrPhysicalEvidence) {
    issues.push({
      field: "title",
      severity: "warning",
      code: "unverified_ai_only",
      message:
        "Metadata lacks physical book photo or authoritative library/publisher backing — review manually.",
    });
  }

  // 2. Deterministic swap detection against online candidates (only when an authoritative candidate
  // matches both strings in reversed positions!)
  const nTitle = normText(working.title);
  const nAuthor1 = normText(working.authors[0]);
  if (nTitle && input.onlineCandidates && input.onlineCandidates.length > 0) {
    for (const cand of input.onlineCandidates) {
      const cTitle = normText(cand.title);
      const cAuthors = cand.authors.map(normText).filter(Boolean);
      const isSwappedInOnline =
        cTitle &&
        cAuthors.length > 0 &&
        cAuthors.some((ca) => ca === nTitle || (nTitle.length >= 4 && ca.includes(nTitle))) &&
        (cTitle === nAuthor1 || (input.ocrTextHint && normText(input.ocrTextHint).includes(cTitle)));

      if (isSwappedInOnline && hasAuthoritativeOrPhysicalBacking([{ source: cand.metadata_source, sourceUrl: cand.sourceUrls?.[0]?.url }])) {
        autoCorrectedFields.push({
          field: "title",
          previousValue: working.title,
          correctedValue: cand.title,
          reason: "Detected swapped title and author against verified catalogue record.",
          evidence: `${cand.metadata_source} confirms title "${cand.title}" and author "${cand.authors.join(", ")}"`,
        });
        autoCorrectedFields.push({
          field: "authors",
          previousValue: working.authors.join(", "),
          correctedValue: cand.authors.join(", "),
          reason: "Restored author from title field based on verified catalogue evidence.",
          evidence: `${cand.metadata_source} author record`,
        });
        working = {
          ...working,
          title: cand.title,
          subtitle: working.subtitle ?? cand.subtitle,
          authors: cand.authors,
          field_sources: {
            ...working.field_sources,
            title: cand.metadata_source,
            authors: cand.metadata_source,
          },
        };
        break;
      }
    }
  }

  // 3. Preserve non-Latin Tamil/Hindi cover title if AI/online substituted an English translation
  if (input.ocrTextHint && working.title && !hasNonLatinIndicScript(working.title)) {
    const ocrLines = input.ocrTextHint
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 3 && hasNonLatinIndicScript(l));
    if (
      ocrLines.length > 0 &&
      (working.language === "ta" || working.language === "hi" || ocrLines.some((l) => /[\u0B80-\u0BFF]/.test(l)))
    ) {
      issues.push({
        field: "title",
        severity: "warning",
        code: "translated_non_english_title",
        message:
          "Physical image contains Tamil/Hindi script text while title appears in English. Preserve original cover script unless translation was requested.",
      });
    }
  }

  // 4. Deterministic publisher-in-author cleanup when publisher_name matches author entry
  const authCheck = sanitizeAuthorCandidates(working.authors, {
    publisherName: working.publisher_name,
  });
  if (authCheck.rejectedAsPublisher.length > 0) {
    if (!working.publisher_name && authCheck.rejectedAsPublisher[0]) {
      autoCorrectedFields.push({
        field: "publisherName",
        previousValue: "",
        correctedValue: authCheck.rejectedAsPublisher[0],
        reason: "Moved misclassified publisher/press name out of authors.",
        evidence: "Publisher organization indicator detected in author field",
      });
      working.publisher_name = authCheck.rejectedAsPublisher[0];
    }
    if (authCheck.authors.length !== working.authors.length) {
      autoCorrectedFields.push({
        field: "authors",
        previousValue: working.authors.join(", "),
        correctedValue: authCheck.authors.join(", "),
        reason: "Removed publisher/organization entry from personal authors list.",
        evidence: "Publisher indicator guard",
      });
      working.authors = authCheck.authors;
    }
  }

  // 5. Run deterministic field anomaly inspection
  issues.push(
    ...inspectMetadataAnomalies({
      title: working.title,
      subtitle: working.subtitle,
      authors: working.authors,
      publisherName: working.publisher_name,
      publisherYear: working.publisher_year,
      reprintYear: working.reprint_year,
      isbn13: working.isbn_13,
    })
  );

  // 6. Independent Pass 2 AI Verifier (when configured and not skipped)
  let verifierProvider: TwoPassVerificationReport["verifierProvider"] = "rule_engine";

  if (!input.skipAiCall && !input.signal?.aborted) {
    const cfg = getServerAiConfig();
    const policy = await getLibraryAiPolicy(input.supabase);
    const prompt = buildPass2VerifierPrompt({ ...input, metadata: working });

    const openaiAllowed =
      Boolean(cfg.openaiApiKey) &&
      (
        await canUseProviderWithinBudget({
          provider: "openai_research",
          billable: true,
          policy,
          supabase: input.supabase,
        })
      ).allowed;

    const geminiAllowed =
      Boolean(cfg.geminiApiKey) &&
      (
        await canUseProviderWithinBudget({
          provider: "gemini_research",
          billable: false,
          policy,
          supabase: input.supabase,
        })
      ).allowed;

    let aiVerdict: z.infer<typeof pass2AiSchema> | null = null;
    const preferOpenAiFirst = input.extractorProvider === "gemini" && openaiAllowed;

    if (preferOpenAiFirst) {
      aiVerdict = await callOpenAIVerifier(prompt, input.signal);
      if (aiVerdict) {
        verifierProvider = "openai";
        void logProviderUsage({
          provider: "openai_research",
          mode: policy.mode,
          operation: "pass2_verifier",
          querySummary: working.title.slice(0, 80),
          status: "found",
          billable: true,
          actorId: input.actorId,
          supabase: input.supabase,
        });
      }
    }

    if (!aiVerdict && geminiAllowed) {
      aiVerdict = await callGeminiVerifier(prompt, input.signal);
      if (aiVerdict) {
        verifierProvider = verifierProvider === "openai" ? "gemini+openai" : "gemini";
        void logProviderUsage({
          provider: "gemini_research",
          mode: policy.mode,
          operation: "pass2_verifier",
          querySummary: working.title.slice(0, 80),
          status: "found",
          billable: false,
          actorId: input.actorId,
          supabase: input.supabase,
        });
      }
    }

    if (!aiVerdict && !preferOpenAiFirst && openaiAllowed) {
      aiVerdict = await callOpenAIVerifier(prompt, input.signal);
      if (aiVerdict) {
        verifierProvider = "openai";
      }
    }

    if (aiVerdict) {
      for (const aiIssue of aiVerdict.issues) {
        issues.push({
          field: aiIssue.field,
          severity: aiIssue.severity,
          code: "unsupported_claim",
          message: aiIssue.message,
          evidence: aiVerdict.evidenceReason ?? undefined,
        });
      }

      // Only auto-correct title/author swap when Pass 2 explicitly flags swap AND provides
      // proposed values grounded in OCR text or online candidates (never blind AI hallucination!)
      if (aiVerdict.titleAuthorSwapped && aiVerdict.proposedTitle) {
        const cleanPropTitle = sanitizeUntrustedText(aiVerdict.proposedTitle, 350);
        const propAuthors = normalizeTextList(
          aiVerdict.proposedAuthors.map((a) => sanitizeUntrustedText(a, 120) ?? "").filter(Boolean)
        );
        const groundedInOcr = Boolean(
          cleanPropTitle &&
            input.ocrTextHint &&
            normText(input.ocrTextHint).includes(normText(cleanPropTitle))
        );
        const groundedInOnline = Boolean(
          cleanPropTitle &&
            input.onlineCandidates?.some((c) => normText(c.title) === normText(cleanPropTitle))
        );

        if (cleanPropTitle && (groundedInOcr || groundedInOnline || hasExternalOrPhysicalEvidence)) {
          autoCorrectedFields.push({
            field: "title",
            previousValue: working.title,
            correctedValue: cleanPropTitle,
            reason: "Pass 2 Verifier detected swapped title and author on cover.",
            evidence: aiVerdict.evidenceReason ?? "Cover OCR / online evidence",
          });
          working.title = cleanPropTitle;
          if (propAuthors.length > 0) {
            autoCorrectedFields.push({
              field: "authors",
              previousValue: working.authors.join(", "),
              correctedValue: propAuthors.join(", "),
              reason: "Pass 2 Verifier restored primary authors.",
              evidence: aiVerdict.evidenceReason ?? "Cover OCR / online evidence",
            });
            working.authors = propAuthors;
          }
          if (aiVerdict.proposedSubtitle) {
            working.subtitle = sanitizeUntrustedText(aiVerdict.proposedSubtitle, 250);
          }
        } else {
          issues.push({
            field: "title",
            severity: "error",
            code: "title_equals_author",
            message:
              "Pass 2 Verifier suspects Title and Author may be swapped — verify against the physical title page.",
            suggestedValue: cleanPropTitle ?? undefined,
          });
        }
      }

      if (aiVerdict.publisherInAuthors && aiVerdict.proposedPublisher && !working.publisher_name) {
        const cleanPub = sanitizeUntrustedText(aiVerdict.proposedPublisher, 200);
        if (cleanPub && looksLikePublisherOrOrg(cleanPub)) {
          working.publisher_name = cleanPub;
          working.authors = working.authors.filter(
            (a) => normText(a) !== normText(cleanPub)
          );
        }
      }

      if (!aiVerdict.editionYearConsistent) {
        issues.push({
          field: "publisherYear",
          severity: "warning",
          code: "reprint_year_as_publication_year",
          message:
            "Pass 2 Verifier flagged a possible edition vs publication year inconsistency.",
          evidence: aiVerdict.evidenceReason ?? undefined,
        });
      }

      // If Pass 2 auto-corrected swapped title/authors cleanly, resolve pre-swap swap errors to info
      const correctedFieldSet = new Set(autoCorrectedFields.map((c) => c.field));
      if (correctedFieldSet.size > 0) {
        const postCorrectionErrors = inspectMetadataAnomalies({
          title: working.title,
          subtitle: working.subtitle,
          authors: working.authors,
          publisherName: working.publisher_name,
          publisherYear: working.publisher_year,
          reprintYear: working.reprint_year,
          isbn13: working.isbn_13,
        }).filter((i) => i.severity === "error");

        if (postCorrectionErrors.length === 0) {
          for (let i = 0; i < issues.length; i++) {
            const iss = issues[i];
            if (iss.severity === "error" && correctedFieldSet.has(iss.field)) {
              issues[i] = {
                ...iss,
                severity: "info",
                message: `${iss.message} (Resolved by Pass 2 auto-correction)`,
              };
            }
          }
        }
      }
    }
  }

  // Deduplicate issues by code + field + message
  const dedupedIssues: TwoPassVerificationIssue[] = [];
  const seenIssueKeys = new Set<string>();
  for (const iss of issues) {
    const key = `${iss.field}:${iss.code}:${iss.message}`;
    if (!seenIssueKeys.has(key)) {
      seenIssueKeys.add(key);
      dedupedIssues.push(iss);
    }
  }

  const hasErrors = dedupedIssues.some((i) => i.severity === "error");
  const verified = !hasErrors && hasExternalOrPhysicalEvidence && Boolean(working.title?.trim());

  const flaggedLow = new Set(working.lowConfidenceFields ?? []);
  for (const iss of dedupedIssues) {
    if (iss.severity === "error" || iss.severity === "warning") {
      if (iss.field === "title") flaggedLow.add("title");
      if (iss.field === "authors") flaggedLow.add("authors");
      if (iss.field === "publisherYear") flaggedLow.add("publisher_year");
    }
  }
  working.lowConfidenceFields = flaggedLow.size > 0 ? Array.from(flaggedLow) : undefined;

  return {
    metadata: working,
    report: {
      verified,
      verifierProvider,
      hasExternalOrPhysicalEvidence,
      issues: dedupedIssues,
      autoCorrectedFields,
      checkedAt: new Date().toISOString(),
    },
  };
}
