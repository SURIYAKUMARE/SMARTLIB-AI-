import type {
  ExcelBookEntry,
  MetadataExtractionVersion,
  NormalizedBookMetadata,
  OcrFieldResult,
  TwoPassVerificationIssue,
} from "@/types";
import { normalizeTextList } from "@/lib/metadata/normalize";
import { normalizeBookFieldValue } from "@/lib/excel/constants";

export const METADATA_EXTRACTION_VERSION: MetadataExtractionVersion = "v2.0-semantic-pipeline";

const PUBLISHER_INDICATOR_RX =
  /\b(?:press|publications?|publishers?|publishing|booksellers?|printers?|printed\s+by|distributed\s+by|distributors?|mcgraw[\s-]*hill|pearson|addison[\s-]*wesley|prentice[\s-]*hall|wiley|springer|elsevier|oxford\s+university\s+press|cambridge\s+university\s+press|o['’]reilly|penguin|harpercollins|macmillan|scholastic|s\.?\s*chand|laxmi\s+publications|bpb\s+publications|phi\s+learning|tata\s+mcgraw|vikas\s+publishing|jaico|rupa|orient\s+blackswan|kalyani\s+publishers|khanna\s+publishers|norton|cengage|sage\s+publications|routledge|taylor\s*&\s*francis|mit\s+press|pvt\.?\s*ltd\.?|ltd\.?|inc\.?|llc)\b/iu;

const NON_AUTHOR_ROLE_PREFIX_RX =
  /^\s*(?:edited\s+by|editor[s]?|ed\.?\s*by|compiled\s+by|translated\s+by|translator[s]?|trans\.?\s*by|reviewed\s+by|reviewer[s]?|foreword\s+by|preface\s+by|introduction\s+by|illustrated\s+by|illustrator[s]?|cover\s+design\s+by|பதிப்பாசிரியர்|தொகுப்பாளர்|மொழிபெயர்ப்பு|अनुवादक|संपादक)\s*[:\-]?\s*/iu;

const AUTHOR_ROLE_PREFIX_RX =
  /^\s*(?:authored\s+by|written\s+by|authors?|by|ஆசிரியர்|எழுதியவர்|நூலாசிரியர்|लेखक)(?=\s|[:\-–—]|$)\s*[:\-–—]?\s*/iu;

const PROMOTIONAL_SLOGAN_RX =
  /^(?:(?:a\s+)?#?1\s+(?:new\s+york\s+times\s+|international\s+|national\s+)?bestseller|bestseller|over\s+\d+[\w\s,+]*copies\s+sold|strictly\s+(?:as\s+per|according\s+to)\s+[\w\s]+syllabus|revised\s*(?:&|and)\s*enlarged|fully\s+revised|now\s+with\s+|includes\s+(?:free|online|cd|dvd|answers)|winner\s+of\s+the|all\s+rights\s+reserved|for\s+sale\s+in\s+india\s+only|low\s+price\s+edition|international\s+student\s+edition|special\s+indian\s+edition|free\s+sample|not\s+for\s+sale)\b/i;

const COPYRIGHT_NOISE_RX =
  /^(?:copyright\s*(?:©|\(c\))?|©|\(c\)|all\s+rights\s+reserved|first\s+published|reprinted\s+(?:in|by)|printed\s+(?:in|at|by)|typeset\s+by|isbn(?:-?(?:10|13))?\b|issn\b|cataloging[\s-]+in[\s-]+publication)/i;

const ISBN_PATTERN_RX = /\b(?:97[89][-\s]?(?:\d[-\s]?){10}|ISBN(?:-?(?:10|13))?\s*[:#]?\s*[0-9X\-]{9,17})\b/i;

const PRICE_PATTERN_RX =
  /^(?:M\.?R\.?P\.?|Price|Retail\s+Price|List\s+Price)?\s*(?:Rs\.?|INR|₹|\$|£|€)\s*\d+(?:[.,]\d{1,2})?\s*(?:only)?$/i;

const STANDALONE_YEAR_RX = /^(?:1[4-9]\d{2}|20[0-3]\d)$/;

const UNTITLED_PLACEHOLDER_RX =
  /^(?:untitled(?:\s+book)?|unmatched\s+barcode(?:\s*\([^)]*\))?|unknown\s+title|n\/?a|nil|none|test\s+book|\s*)$/i;

export function containsIsbnPattern(text?: string | null): boolean {
  if (!text) return false;
  return ISBN_PATTERN_RX.test(text.trim());
}

export function looksLikePriceOrMrp(text?: string | null): boolean {
  if (!text) return false;
  return PRICE_PATTERN_RX.test(text.trim());
}

export function looksLikePromotionalSlogan(text?: string | null): boolean {
  if (!text) return false;
  return PROMOTIONAL_SLOGAN_RX.test(text.trim());
}

export function looksLikeCopyrightOrNoise(text?: string | null): boolean {
  if (!text) return false;
  return COPYRIGHT_NOISE_RX.test(text.trim());
}

export function looksLikeAddressOrContact(text?: string | null): boolean {
  if (!text) return false;
  const line = text.trim().replace(/^[|¦\s]+/, "");
  return /^(?:address|p\.?\s*o\.?\s+box|pin\s*code|postal\s*code|tel(?:ephone)?\.?|phone|mobile|e-?mail|website)\s*[:.#]|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|^https?:\/\/|^www\./iu.test(line) ||
    /^\p{L}[\p{L}\p{M}.'’ (),/-]{1,64}(?:\s+|\s*[-–—,:]\s*)\d{3}[\s-]?\d{3}(?:[\s.,;|]+)?$/u.test(line);
}

export function looksLikePublisherOrOrg(text?: string | null): boolean {
  if (!text) return false;
  return PUBLISHER_INDICATOR_RX.test(text.trim());
}

export function looksLikeNonAuthorRoleCredit(text?: string | null): boolean {
  if (!text) return false;
  return NON_AUTHOR_ROLE_PREFIX_RX.test(text.trim());
}

export function stripAuthorIndicatorPrefix(text: string): string {
  return text.replace(AUTHOR_ROLE_PREFIX_RX, "").trim();
}

export function stripNonAuthorIndicatorPrefix(text: string): string {
  return text.replace(NON_AUTHOR_ROLE_PREFIX_RX, "").trim();
}

export function looksLikeUntitledPlaceholder(title?: string | null): boolean {
  if (!title) return true;
  return UNTITLED_PLACEHOLDER_RX.test(title.trim());
}

export function detectScriptLanguage(text?: string | null): string | null {
  if (!text) return null;
  const hasTamil = /[\u0B80-\u0BFF]/.test(text);
  const hasHindi = /[\u0900-\u097F]/.test(text);
  const hasLatin = /[A-Za-z]/.test(text);
  if (hasTamil && !hasHindi) return hasLatin ? "ta/en" : "ta";
  if (hasHindi && !hasTamil) return hasLatin ? "hi/en" : "hi";
  if (hasTamil && hasHindi) return "multilingual";
  if (hasLatin) return "en";
  return null;
}

export function hasNonLatinIndicScript(text?: string | null): boolean {
  if (!text) return false;
  return /[\u0B80-\u0BFF\u0900-\u097F\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F]/.test(text);
}

/**
 * Normalizes a list of personal author names:
 * - Strips leading "By / Author:" prefixes
 * - Rejects ISBNs, standalone years, prices, and obvious non-author roles (editor/translator/publisher)
 * - Deduplicates case-insensitively while preserving original order and spelling
 */
export function sanitizeAuthorCandidates(
  rawAuthors: Array<string | null | undefined>,
  options?: { publisherName?: string | null; allowCorporate?: boolean }
): {
  authors: string[];
  rejectedAsPublisher: string[];
  rejectedAsNonAuthorRole: string[];
  rejectedAsInvalidToken: string[];
} {
  const rejectedAsPublisher: string[] = [];
  const rejectedAsNonAuthorRole: string[] = [];
  const rejectedAsInvalidToken: string[] = [];
  const clean: string[] = [];

  const normPub = (options?.publisherName ?? "").trim().toLowerCase();

  for (const raw of rawAuthors) {
    const trimmed = (raw ?? "").trim().replace(/\s+/g, " ");
    if (!trimmed) continue;

    if (looksLikeNonAuthorRoleCredit(trimmed)) {
      rejectedAsNonAuthorRole.push(trimmed);
      continue;
    }

    const withoutPrefix = stripAuthorIndicatorPrefix(trimmed);
    if (!withoutPrefix || withoutPrefix.length < 2) continue;

    if (
      STANDALONE_YEAR_RX.test(withoutPrefix) ||
      containsIsbnPattern(withoutPrefix) ||
      looksLikePriceOrMrp(withoutPrefix) ||
      looksLikeCopyrightOrNoise(withoutPrefix) ||
      looksLikeAddressOrContact(withoutPrefix) ||
      looksLikePromotionalSlogan(withoutPrefix)
    ) {
      rejectedAsInvalidToken.push(withoutPrefix);
      continue;
    }

    const lower = withoutPrefix.toLowerCase();
    if (
      !options?.allowCorporate &&
      (looksLikePublisherOrOrg(withoutPrefix) || (normPub && lower === normPub))
    ) {
      rejectedAsPublisher.push(withoutPrefix);
      continue;
    }

    clean.push(withoutPrefix);
  }

  return {
    authors: normalizeTextList(clean),
    rejectedAsPublisher,
    rejectedAsNonAuthorRole,
    rejectedAsInvalidToken,
  };
}

/**
 * Distinguishes edition publication year from reprint / impression year in copyright text.
 */
export function parseEditionAndReprintYears(text: string, explicitOnly = false): {
  publicationYear: string | null;
  reprintYear: string | null;
} {
  if (!text) return { publicationYear: null, reprintYear: null };

  let publicationYear: string | null = null;
  let reprintYear: string | null = null;

  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const reprintMatch = line.match(
      /(?:reprint(?:ed)?|impression|printing)\D{0,25}\b(1[89]\d{2}|20[0-3]\d)\b/i
    );
    if (reprintMatch?.[1]) {
      reprintYear = reprintMatch[1];
    }

    // Prefer explicit edition / copyright / first published year on lines not solely about reprint
    const pubMatch = line.match(
      /(?:copyright|©|\(c\)|first\s+published|published\s+(?:in|by)?|(?:\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth|revised)\s+edition)\D{0,25}\b(1[89]\d{2}|20[0-3]\d)\b/i
    );
    if (pubMatch?.[1] && (!reprintMatch || line.indexOf(pubMatch[1]) !== line.indexOf(reprintMatch[1]))) {
      publicationYear = publicationYear ?? pubMatch[1];
    }
  }

  // Fallback to standalone 4-digit year only on lines that are NOT reprint lines
  if (!publicationYear && !explicitOnly) {
    for (const line of lines) {
      if (/\b(?:reprint(?:ed)?|impression|printing)\b/i.test(line)) continue;
      const y = line.match(/\b(19[5-9]\d|20[0-3]\d)\b/);
      if (y?.[1]) {
        publicationYear = y[1];
        break;
      }
    }
  }

  return { publicationYear, reprintYear };
}

/**
 * Cleans a candidate title string and checks if a subtitle is embedded after a colon or dash.
 * Preserves meaningful punctuation and Tamil/Hindi scripts verbatim.
 */
export function splitTitleAndSubtitle(
  rawTitle: string,
  existingSubtitle?: string | null
): { title: string; subtitle: string | null } {
  const clean = rawTitle.trim().replace(/\s+/g, " ");
  if (existingSubtitle && existingSubtitle.trim()) {
    return { title: clean, subtitle: existingSubtitle.trim() };
  }
  const colonIdx = clean.indexOf(":");
  if (colonIdx > 2 && colonIdx < clean.length - 3) {
    const left = clean.slice(0, colonIdx).trim();
    const right = clean.slice(colonIdx + 1).trim();
    if (left.length >= 2 && right.length >= 3 && !/^\d+$/.test(right)) {
      return { title: left, subtitle: right };
    }
  }
  return { title: clean, subtitle: null };
}

function comparableName(v?: string | null): string {
  return (v ?? "")
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function photoTitleConflictsWithCredit(title: string, credits: string[]): boolean {
  return (
    AUTHOR_ROLE_PREFIX_RX.test(title) ||
    looksLikeNonAuthorRoleCredit(title) ||
    credits.some((credit) => sameBookIdentityText(title, credit))
  );
}

export function sameBookIdentityText(left: string, right: string): boolean {
  const value = comparableName(left).replace(/\s/g, "");
  return value.length > 0 && value === comparableName(right).replace(/\s/g, "");
}

export function resolvePhotoBookTitle(
  ocrTitle: OcrFieldResult | undefined,
  visionTitle: OcrFieldResult | undefined,
  credits: string[]
): { title: OcrFieldResult | undefined; conflict: boolean } {
  const usable = (field: OcrFieldResult | undefined): field is OcrFieldResult => Boolean(
    field && field.confidence !== "low" && !photoTitleConflictsWithCredit(field.value, credits) &&
    !inspectMetadataAnomalies({ title: field.value }).some((issue) => issue.severity === "error")
  );
  const ocr = usable(ocrTitle) ? ocrTitle : undefined;
  const vision = usable(visionTitle) && ["title_page", "front_cover", "copyright_page"].includes(visionTitle.sourcePage)
    ? visionTitle : undefined;
  if (!ocr || !vision) return { title: ocr ?? vision, conflict: false };
  if (sameBookIdentityText(ocr.value, vision.value)) return { title: ocr, conflict: false };
  if (vision.sourcePage === "title_page" && ocr.sourcePage !== "title_page" &&
    vision.originalOcrText && sameBookIdentityText(vision.originalOcrText, vision.value)) {
    return { title: vision, conflict: true };
  }
  return { title: ocr, conflict: true };
}

/**
 * Deterministic field-level validation checks (Section 11) usable in extraction,
 * Pass 2 verification, live form feedback, and Admin Metadata Audit.
 */
export function inspectMetadataAnomalies(input: {
  title?: string | null;
  subtitle?: string | null;
  authors?: string[];
  publisherName?: string | null;
  publisherYear?: string | null;
  reprintYear?: string | null;
  isbn13?: string | null;
}): TwoPassVerificationIssue[] {
  const issues: TwoPassVerificationIssue[] = [];
  const title = (input.title ?? "").trim();
  const authors = (input.authors ?? []).map((a) => a.trim()).filter(Boolean);
  const normTitle = comparableName(title);

  if (!title || looksLikeUntitledPlaceholder(title)) {
    issues.push({
      field: "title",
      severity: "error",
      code: "missing_critical_field",
      message: "Book title is missing or contains a placeholder value.",
    });
  } else {
    if (containsIsbnPattern(title)) {
      issues.push({
        field: "title",
        severity: "error",
        code: "isbn_in_title",
        message: "Title field appears to contain an ISBN number — reject or correct mapping.",
      });
    }
    if (looksLikePriceOrMrp(title) || looksLikePromotionalSlogan(title) || looksLikeCopyrightOrNoise(title)) {
      issues.push({
        field: "title",
        severity: "error",
        code: "unsupported_claim",
        message: "Title field contains promotional slogan, price, or copyright notice instead of main title.",
      });
    }
    if (looksLikeAddressOrContact(title)) {
      issues.push({
        field: "title",
        severity: "error",
        code: "unsupported_claim",
        message: "Title appears to be an address or contact line. Use the printed book title.",
      });
    }
  }

  // Check duplicate authors
  const seenAuthors = new Set<string>();
  for (const auth of authors) {
    const normAuth = comparableName(auth);
    if (!normAuth) continue;
    if (seenAuthors.has(normAuth)) {
      issues.push({
        field: "authors",
        severity: "warning",
        code: "duplicate_authors",
        message: `Duplicate author name "${auth}" found across author fields.`,
      });
    }
    seenAuthors.add(normAuth);

    if (normTitle && normAuth === normTitle) {
      issues.push({
        field: "title",
        severity: "error",
        code: "title_equals_author",
        message: `Title ("${title}") is identical to Author ("${auth}") — verify title vs author mapping.`,
      });
    }

    if (STANDALONE_YEAR_RX.test(auth)) {
      issues.push({
        field: "authors",
        severity: "error",
        code: "year_in_author",
        message: `Publication year "${auth}" was placed inside an author field.`,
      });
    }

    if (containsIsbnPattern(auth)) {
      issues.push({
        field: "authors",
        severity: "error",
        code: "unsupported_claim",
        message: `ISBN "${auth}" was placed inside an author field.`,
      });
    }

    if (looksLikePublisherOrOrg(auth)) {
      issues.push({
        field: "authors",
        severity: "warning",
        code: "publisher_in_author",
        message: `"${auth}" looks like a publisher or press name — confirm whether it is genuinely a corporate author.`,
      });
    }

    if (looksLikeNonAuthorRoleCredit(auth)) {
      issues.push({
        field: "authors",
        severity: "warning",
        code: "editor_or_translator_as_author",
        message: `"${auth}" indicates an editor, translator, reviewer, or illustrator rather than primary author.`,
      });
    }
  }

  if (
    input.reprintYear &&
    input.publisherYear &&
    input.reprintYear.trim() === input.publisherYear.trim()
  ) {
    issues.push({
      field: "publisherYear",
      severity: "warning",
      code: "reprint_year_as_publication_year",
      message: `Publisher Year (${input.publisherYear}) matches reprint year — verify original edition publication year.`,
    });
  }

  return issues;
}

export function inspectExcelEntryAnomalies(entry: ExcelBookEntry): TwoPassVerificationIssue[] {
  return inspectMetadataAnomalies({
    title: entry.title,
    subtitle: entry.subTitle,
    authors: [entry.author1, entry.auth2, entry.auth3],
    publisherName: entry.publisherName,
    publisherYear: entry.publisherYear,
    isbn13: entry.isbn13,
  });
}

export function cleanCatalogueBookIdentity(metadata: NormalizedBookMetadata): NormalizedBookMetadata {
  const authors = sanitizeAuthorCandidates(
    (metadata.authors ?? []).map(normalizeBookFieldValue).filter(
      (name) => !/^(?:unknown(?:\s+authors?)?|n\/?a|none|not available)$/i.test(name)
    ),
    { allowCorporate: true }
  ).authors;
  const title = normalizeBookFieldValue(metadata.title ?? "");
  const invalidTitle = inspectMetadataAnomalies({ title, authors }).some(
    (issue) => issue.field === "title" && issue.severity === "error"
  );
  return {
    ...metadata,
    title: invalidTitle ? "" : title,
    subtitle: invalidTitle ? null : metadata.subtitle,
    authors,
  };
}

export function normalizedMetadataToComparable(meta: NormalizedBookMetadata): string {
  return `${comparableName(meta.title)}::${comparableName(meta.authors[0])}::${comparableName(meta.edition)}`;
}
