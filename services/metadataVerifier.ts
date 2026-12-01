import type {
  EditionMatchVerdict,
  FieldEvidenceType,
  MetadataSource,
  NormalizedBookMetadata,
  SecondarySearchCandidate,
  SourceReference,
} from "@/types";
import { matchesQueriedIsbn } from "@/lib/metadata/normalize";

const INJECTION_PATTERNS = [
  /<script\b[\s\S]*?<\/script>/gi,
  /<[^>]+>/g,
  /ignore\s+(?:all\s+)?previous\s+instructions/gi,
  /system\s*prompt/gi,
  /javascript:/gi,
];

/**
 * Sanitizes external web/AI strings so untrusted content is treated purely as data.
 */
export function sanitizeUntrustedText(val?: string | null, maxLen = 400): string | null {
  if (!val) return null;
  let cleaned = val.replace(/[\u0000-\u001F\u007F]/g, " ").trim();
  for (const rx of INJECTION_PATTERNS) {
    cleaned = cleaned.replace(rx, "");
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, maxLen);
}

/**
 * Validates that external evidence includes at least one concrete URL or catalogue citation
 * when evaluating AI research results (never accept memory-only claims).
 */
export function hasSupportingEvidence(options: {
  sourceUrls?: SourceReference[] | string[];
  evidence?: string | null;
}): boolean {
  const urls = options.sourceUrls ?? [];
  const validHttp = urls.some((u) => {
    const raw = typeof u === "string" ? u : u.url;
    return Boolean(raw && /^https?:\/\//i.test(raw.trim()));
  });
  return validHttp;
}

/**
 * Verifies a barcode-discovered metadata record against the scanned ISBN (when present).
 */
export function verifyBarcodeCandidate(
  metadata: NormalizedBookMetadata,
  queriedIsbn13?: string | null,
  queriedIsbn10?: string | null,
  requireEvidence = false,
  sourceRefs?: SourceReference[]
): { accepted: boolean; reason?: string } {
  if (!metadata.title?.trim()) {
    return { accepted: false, reason: "Missing title in candidate metadata." };
  }

  if (requireEvidence && !hasSupportingEvidence({ sourceUrls: sourceRefs })) {
    return {
      accepted: false,
      reason: "Rejected AI response lacking supporting web source URLs.",
    };
  }

  if (queriedIsbn13) {
    const candidateIsbns = [metadata.isbn_13, metadata.isbn_10].filter(
      (x): x is string => Boolean(x)
    );
    if (
      candidateIsbns.length > 0 &&
      !matchesQueriedIsbn(queriedIsbn13, queriedIsbn10 ?? null, candidateIsbns)
    ) {
      return {
        accepted: false,
        reason: `Candidate ISBN (${candidateIsbns.join(", ")}) does not match scanned ISBN (${queriedIsbn13}).`,
      };
    }
  }

  return { accepted: true };
}

function tokenize(text?: string | null): Set<string> {
  if (!text) return new Set();
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 2)
  );
}

function tokenOverlapRatio(a?: string | null, b?: string | null): number {
  const sa = tokenize(a);
  const sb = tokenize(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let hits = 0;
  for (const tok of sa) {
    if (sb.has(tok)) hits++;
  }
  return hits / Math.max(sa.size, sb.size);
}

const EDITION_NOISE = /\b(?:edition|ed\.?|revised|rev\.?|printing|reprint|international|indian|student)\b/gi;
const WORD_ORDINALS: Record<string, string> = {
  first: "1",
  second: "2",
  third: "3",
  fourth: "4",
  fifth: "5",
  sixth: "6",
  seventh: "7",
  eighth: "8",
  ninth: "9",
  tenth: "10",
};

function normalizeEditionCore(val?: string | null): string {
  if (!val) return "";
  let s = val.toLowerCase().replace(EDITION_NOISE, " ").replace(/\s+/g, " ").trim();
  for (const [word, num] of Object.entries(WORD_ORDINALS)) {
    s = s.replace(new RegExp(`\\b${word}\\b`, "g"), num);
  }
  s = s.replace(/\b(\d+)(?:st|nd|rd|th)\b/g, "$1").trim();
  return s || val.toLowerCase().trim();
}

export interface CapturedBookReference {
  title?: string | null;
  authors?: string[];
  publisher?: string | null;
  edition?: string | null;
  year?: string | null;
  isbn13?: string | null;
}

/**
 * Compares online candidate metadata against physical cover/title-page captures so an
 * incorrect edition with a similar title is never auto-selected silently.
 */
export function evaluateEditionMatch(
  candidate: NormalizedBookMetadata,
  captured: CapturedBookReference,
  sourceUrl?: string
): SecondarySearchCandidate {
  const matchReasons: string[] = [];
  const mismatchReasons: string[] = [];

  // Exact ISBN match is the strongest edition proof
  const isbnMatched =
    captured.isbn13 &&
    matchesQueriedIsbn(
      captured.isbn13,
      null,
      [candidate.isbn_13, candidate.isbn_10].filter((x): x is string => Boolean(x))
    );

  if (isbnMatched) {
    matchReasons.push(`Exact ISBN match (${captured.isbn13})`);
  } else if (captured.isbn13 && candidate.isbn_13 && captured.isbn13 !== candidate.isbn_13) {
    mismatchReasons.push(
      `ISBN differs: cover ${captured.isbn13} vs online ${candidate.isbn_13}`
    );
  }

  const titleOverlap = tokenOverlapRatio(captured.title, candidate.title);
  if (titleOverlap >= 0.65) {
    matchReasons.push("Strong title match");
  } else if (captured.title && titleOverlap < 0.35) {
    mismatchReasons.push(`Title divergence ("${candidate.title}")`);
  }

  if (captured.authors && captured.authors.length > 0 && candidate.authors.length > 0) {
    const authOverlap = tokenOverlapRatio(
      captured.authors.join(" "),
      candidate.authors.join(" ")
    );
    if (authOverlap >= 0.4) {
      matchReasons.push("Author name aligns");
    } else {
      mismatchReasons.push("Author mismatch");
    }
  }

  if (captured.edition && candidate.edition) {
    const capEd = normalizeEditionCore(captured.edition);
    const candEd = normalizeEditionCore(candidate.edition);
    const capTokens = capEd.split(/\s+/).filter(Boolean);
    const candTokens = new Set(candEd.split(/\s+/).filter(Boolean));
    const edMatches =
      capEd === candEd || capTokens.some((tok) => candTokens.has(tok));
    if (edMatches) {
      matchReasons.push(`Edition aligns (${candidate.edition})`);
    } else {
      mismatchReasons.push(
        `Edition mismatch: cover "${captured.edition}" vs online "${candidate.edition}"`
      );
    }
  }

  if (captured.publisher && candidate.publisher_name) {
    const pubOverlap = tokenOverlapRatio(captured.publisher, candidate.publisher_name);
    if (pubOverlap >= 0.4) {
      matchReasons.push("Publisher aligns");
    }
  }

  if (captured.year && candidate.publisher_year && !isbnMatched) {
    const capY = Number(captured.year);
    const candY = Number(candidate.publisher_year);
    if (Number.isFinite(capY) && Number.isFinite(candY)) {
      if (capY === candY) {
        matchReasons.push(`Publication year aligns (${candY})`);
      } else if (Math.abs(capY - candY) > 2 && !(captured.edition && candidate.edition)) {
        mismatchReasons.push(
          `Year differs (${captured.year} vs ${candidate.publisher_year}) — possible different edition`
        );
      }
    }
  }

  // Detect possible title/author swap on captured cover when online candidate aligns in reverse
  if (
    captured.title &&
    candidate.authors.length > 0 &&
    titleOverlap < 0.3 &&
    tokenOverlapRatio(captured.title, candidate.authors.join(" ")) >= 0.5 &&
    (captured.authors?.length
      ? tokenOverlapRatio(captured.authors.join(" "), candidate.title) >= 0.4
      : true)
  ) {
    mismatchReasons.push("Possible swapped title/author in captured cover");
  }

  let verdict: EditionMatchVerdict = "unverified";
  if (
    mismatchReasons.some(
      (m) =>
        m.startsWith("Edition mismatch") ||
        m.startsWith("ISBN differs") ||
        m.startsWith("Year differs")
    )
  ) {
    verdict = "edition_mismatch";
  } else if (isbnMatched && titleOverlap >= 0.4) {
    verdict = "exact_edition_match";
  } else if (titleOverlap >= 0.65 && matchReasons.length >= 2 && mismatchReasons.length === 0) {
    verdict = "exact_edition_match";
  } else if (matchReasons.length >= 1) {
    verdict = "partial_match";
  }

  return {
    metadata: candidate,
    verdict,
    matchReasons,
    mismatchReasons,
    sourceUrl,
  };
}

const AUTHORITATIVE_URL_HOSTS = [
  /loc\.gov/i,
  /openlibrary\.org/i,
  /worldcat\.org/i,
  /isbn\.gov\.in/i,
  /crossref\.org/i,
  /archive\.org/i,
  /books\.google\./i,
  /\.edu(?:\.|$)/i,
  /\.ac\.in(?:\.|$)/i,
  /\.gov(?:\.|$)/i,
];

const RETAILER_URL_HOSTS = [/amazon\./i, /flipkart\./i, /abebooks\./i, /bookdepository\./i];

export function classifyEvidenceType(
  source: MetadataSource,
  sourceUrl?: string
): FieldEvidenceType {
  if (
    source === "ocr" ||
    source === "ocr_merged" ||
    source === "gemini_vision" ||
    source === "openai_vision"
  ) {
    return "physical_photo";
  }
  if (source === "manual") return "manual";
  if (
    source === "local_db" ||
    source === "library_of_congress" ||
    source === "worldcat" ||
    source === "inflibnet_indcat" ||
    source === "indian_isbn_agency" ||
    source === "open_library" ||
    source === "crossref" ||
    source === "internet_archive" ||
    source === "university_library"
  ) {
    return "authoritative_catalogue";
  }
  if (source === "publisher_site" || source === "isbndb" || source === "google_books") {
    return "publisher_record";
  }
  if (sourceUrl) {
    if (AUTHORITATIVE_URL_HOSTS.some((rx) => rx.test(sourceUrl))) {
      return "authoritative_catalogue";
    }
    if (RETAILER_URL_HOSTS.some((rx) => rx.test(sourceUrl))) {
      return "retailer_listing";
    }
  }
  return "ai_grounded_citation";
}

/**
 * Section 6 enforcement: Agreement between AI models alone (Gemini + OpenAI without a physical
 * book photo or authoritative catalogue/publisher evidence) is NOT sufficient to auto-verify.
 */
export function hasAuthoritativeOrPhysicalBacking(
  sources: Array<{ source: MetadataSource; sourceUrl?: string }>
): boolean {
  return sources.some((s) => {
    const kind = classifyEvidenceType(s.source, s.sourceUrl);
    return (
      kind === "physical_photo" ||
      kind === "authoritative_catalogue" ||
      kind === "publisher_record" ||
      kind === "manual"
    );
  });
}
