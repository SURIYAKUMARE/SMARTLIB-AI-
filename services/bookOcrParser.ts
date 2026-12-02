import type {
  FieldVerificationLabel,
  NormalizedBookMetadata,
  OcrConfidenceLevel,
  OcrExtractionResult,
  OcrFieldResult,
  OcrLineBlock,
  OcrPageType,
} from "@/types";
import { normalizeIsbn } from "@/services/isbnNormalizer";
import { normalizeTextList } from "@/lib/metadata/normalize";
import {
  METADATA_EXTRACTION_VERSION,
  containsIsbnPattern,
  detectScriptLanguage,
  looksLikeAddressOrContact,
  looksLikeCopyrightOrNoise,
  looksLikeNonAuthorRoleCredit,
  looksLikePriceOrMrp,
  looksLikePromotionalSlogan,
  parseEditionAndReprintYears,
  photoTitleConflictsWithCredit,
  sanitizeAuthorCandidates,
  splitTitleAndSubtitle,
  stripAuthorIndicatorPrefix,
  stripNonAuthorIndicatorPrefix,
} from "@/lib/metadata/fieldGuards";

export interface OcrPageInput {
  pageType: OcrPageType;
  text: string;
  confidence: number;
  rotationApplied: number;
  imageWidth?: number;
  imageHeight?: number;
  lines?: OcrLineBlock[];
}

interface ClassifiedLine {
  text: string;
  pageType: OcrPageType;
  confidence: number;
  height: number;
  normalizedY: number;
  relativeSize: number;
  role:
    | "isbn"
    | "price"
    | "copyright"
    | "reprint"
    | "edition"
    | "volume"
    | "series"
    | "publisher"
    | "printer_distributor"
    | "place"
    | "author_label_only"
    | "author"
    | "editor"
    | "translator"
    | "other_credit"
    | "slogan"
    | "candidate";
}

function toConfidenceLevel(numericConf: number, bonus = 0): OcrConfidenceLevel {
  const adjusted = numericConf + bonus;
  if (adjusted >= 82) return "high";
  if (adjusted >= 65) return "medium";
  return "low";
}

function extractValidIsbnsFromText(text: string): {
  isbn13?: string;
  isbn10?: string;
} {
  const candidates: string[] = [];

  const labeledMatches = text.matchAll(
    /ISBN(?:-?(?:13|10))?\s*[:#]?\s*([0-9X][0-9\-\s]{8,20}[0-9Xx])/gi
  );
  for (const m of labeledMatches) {
    if (m[1]) candidates.push(m[1]);
  }

  const standalone13 = text.matchAll(/\b(97[89][\s-]*(?:\d[\s-]*){10})\b/g);
  for (const m of standalone13) {
    if (m[1]) candidates.push(m[1]);
  }

  let isbn13: string | undefined;
  let isbn10: string | undefined;

  for (const raw of candidates) {
    const cleaned = raw.replace(/[\s-]+/g, "").toUpperCase();
    const norm = normalizeIsbn(cleaned);
    if (norm.isValid && norm.isbn13) {
      isbn13 = isbn13 ?? norm.isbn13;
      isbn10 = isbn10 ?? norm.isbn10 ?? undefined;
      if (isbn13 && isbn10) break;
    }
  }

  return { isbn13, isbn10 };
}

function extractEdition(text: string): string | null {
  const match = text.match(
    /\b((?:\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|revised|updated|international|indian|student)\s+(?:edition|ed\.?))\b/i
  );
  if (match?.[1]) return match[1].replace(/\s+/g, " ").trim();
  const shortEd = text.match(/\bEd(?:ition)?\s*[:.]?\s*(\d{1,2}(?:st|nd|rd|th)?)\b/i);
  return shortEd?.[1] ? `${shortEd[1]} Edition` : null;
}

function extractVolume(text: string): string | null {
  const match = text.match(/\bVol(?:ume)?\.?\s*[-:]?\s*([IVXLCDM]+|\d{1,3})\b/i);
  return match?.[1] ? match[1].trim() : null;
}

function extractSeries(text: string): string | null {
  const labeled = text.match(/(?:Series)\s*[:\-]\s*([^\r\n]{3,80})/i);
  if (labeled?.[1]) return labeled[1].trim();
  const named = text.match(
    /\b([A-Z][A-Za-z0-9'’\s\-]{2,55}\s+(?:Outline\s+Series|Book\s+Series|Lecture\s+Notes|Classics|Series))\b/
  );
  return named?.[1] ? named[1].trim() : null;
}

function extractPageCount(pages: OcrPageInput[]): OcrFieldResult | undefined {
  const lastPageInputs = pages.filter((p) => p.pageType === "last_page");
  for (const page of lastPageInputs) {
    const nums = Array.from(page.text.matchAll(/\b(\d{2,4})\b/g))
      .map((m) => Number(m[1]))
      .filter((n) => n >= 10 && n <= 4000);
    if (nums.length > 0) {
      const maxNum = Math.max(...nums);
      return {
        value: String(maxNum),
        confidence: toConfidenceLevel(page.confidence, 5),
        sourcePage: "last_page",
        originalOcrText: page.text.slice(0, 120),
        evidence: "Last numbered page OCR",
      };
    }
  }

  for (const page of pages) {
    const romanPlus = page.text.match(
      /\b[ivxlcdm]+\s*(?:\+|,|and)\s*(\d{2,4})\s*(?:pages|pp\.?|p\.)\b/i
    );
    if (romanPlus?.[1]) {
      const val = Number(romanPlus[1]);
      if (val >= 10 && val <= 4000) {
        return {
          value: String(val),
          confidence: toConfidenceLevel(page.confidence, -5),
          sourcePage: page.pageType,
          originalOcrText: romanPlus[0],
          evidence: `Front-matter + main pages notation (${romanPlus[0]})`,
        };
      }
    }

    const match = page.text.match(/\b(\d{2,4})\s*(?:pages|pp\.?)\b/i);
    if (match?.[1]) {
      const val = Number(match[1]);
      if (val >= 10 && val <= 4000) {
        return {
          value: String(val),
          confidence: toConfidenceLevel(page.confidence),
          sourcePage: page.pageType,
          originalOcrText: match[0],
          evidence: `Explicit page count text (${match[0]})`,
        };
      }
    }
  }

  return undefined;
}

function extractCallNumber(
  text: string,
  sourcePage: OcrPageType,
  conf: number
): OcrFieldResult | undefined {
  const labeled = text.match(
    /(?:Call\s*No\.?|DDC|Dewey|Classification|LC)\s*[:#]?\s*([A-Z]{0,3}\s*\d{1,4}(?:\.\d+)?(?:\s*[A-Z]\d*)?)/i
  );
  if (labeled?.[1]) {
    return {
      value: labeled[1].replace(/\s+/g, " ").trim(),
      confidence: toConfidenceLevel(conf),
      sourcePage,
      originalOcrText: labeled[0],
      evidence: "Call/Classification number label",
    };
  }
  const lcPattern = text.match(/\b([A-Z]{1,2}\d{1,4}\.[A-Z]\d+(?:\.[A-Z0-9]+)?)\b/);
  if (lcPattern?.[1]) {
    return {
      value: lcPattern[1],
      confidence: toConfidenceLevel(conf, -5),
      sourcePage,
      originalOcrText: lcPattern[0],
      evidence: "CIP Library of Congress class pattern",
    };
  }
  return undefined;
}

const KNOWN_PLACES = [
  "New Delhi",
  "Delhi",
  "Mumbai",
  "Chennai",
  "சென்னை",
  "மதுரை",
  "கோயம்புத்தூர்",
  "Bengaluru",
  "Bangalore",
  "Hyderabad",
  "Kolkata",
  "Pune",
  "Noida",
  "London",
  "New York",
  "Boston",
  "Cambridge",
  "Oxford",
  "Upper Saddle River",
  "Hoboken",
  "Singapore",
  "San Francisco",
  "Cham",
  "Berlin",
  "Tokyo",
  "Sebastopol",
];

const INDIC_PUBLISHER_RX =
  /(?:Press|Publications?|Publishers?|Publishing|McGraw|Pearson|O['’]Reilly|Addison|Prentice|Wiley|Springer|Elsevier|Oxford|Cambridge|PHI\s+Learning|Tata\s+McGraw|S\.?\s*Chand|Laxmi|BPB|Khanna|Penguin|HarperCollins|Macmillan|Vikas|Jaico|Rupa|Cengage|Sage|Routledge|MIT\s+Press|பதிப்பகம்|வெளியீடு|நூலகம்|प्रकाशन|पब्लिशर्स)/iu;

function extractPublisherAndPlace(pages: OcrPageInput[]): {
  publisherName?: OcrFieldResult;
  publisherPlace?: OcrFieldResult;
} {
  const ordered = [
    ...pages.filter((p) => p.pageType === "copyright_page"),
    ...pages.filter((p) => p.pageType === "title_page"),
    ...pages.filter((p) => p.pageType === "back_cover"),
    ...pages.filter((p) => p.pageType === "front_cover"),
  ];

  let publisherName: OcrFieldResult | undefined;
  let publisherPlace: OcrFieldResult | undefined;

  for (const page of ordered) {
    if (!publisherName) {
      const cleanImprint = (value: string) => value.replace(/\b(publishers?|press|publications?)\s+of\s*$/i, "$1").trim();
      const pubMatch = page.text.match(
        /^[ \t]*(?:Published[ \t]+by|Publishers?[ \t]*[:\-]|Imprint[ \t]*[:\-])([ \t][^\r\n]*)?(?:\r?\n[ \t]*([^\r\n]+))?/im
      );
      const inlineImprint = pubMatch?.[1]?.replace(/^[\s.:|]+/, "").trim() ?? "";
      const nextLineImprint = pubMatch?.[2]?.trim() ?? "";
      const imprint = INDIC_PUBLISHER_RX.test(nextLineImprint) && !INDIC_PUBLISHER_RX.test(inlineImprint)
        ? nextLineImprint : inlineImprint || nextLineImprint;
      if (/\p{L}{3}/u.test(imprint) && !/^(?:printed|distributed)\b/i.test(imprint) && imprint.length <= 90) {
        publisherName = {
          value: cleanImprint(imprint),
          confidence: toConfidenceLevel(page.confidence),
          sourcePage: page.pageType,
          originalOcrText: pubMatch?.[0],
          evidence: `Publisher label on ${page.pageType.replace(/_/g, " ")}`,
        };
      } else {
        const lineMatch = page.text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find(
            (l) =>
              INDIC_PUBLISHER_RX.test(l) &&
              !/^(?:printed\s+(?:by|at)|distributed\s+by|sold\s+by|email|phone|cell|web)\b|@|https?:\/\//i.test(l) &&
              l.length <= 90
          );
        if (lineMatch) {
          publisherName = {
            value: cleanImprint(lineMatch.replace(/^(?:published\s+by|©\s*\d{4})\s+/i, "")),
            confidence: toConfidenceLevel(page.confidence, -5),
            sourcePage: page.pageType,
            originalOcrText: lineMatch,
            evidence: `Publisher imprint detected on ${page.pageType.replace(/_/g, " ")}`,
          };
        }
      }
    }

    if (!publisherPlace) {
      for (const place of KNOWN_PLACES) {
        const isAscii = /^[A-Za-z\s]+$/.test(place);
        const matched = isAscii
          ? new RegExp(`\\b${place}\\b`, "i").test(page.text)
          : page.text.includes(place);
        if (matched) {
          publisherPlace = {
            value: place,
            confidence: toConfidenceLevel(page.confidence),
            sourcePage: page.pageType,
            originalOcrText: place,
            evidence: `Publication location matched on ${page.pageType.replace(/_/g, " ")}`,
          };
          break;
        }
      }
    }

    if (publisherName && publisherPlace) break;
  }

  return { publisherName, publisherPlace };
}

function buildClassifiedLines(page: OcrPageInput): ClassifiedLine[] {
  const rawBlocks: Array<{
    text: string;
    height: number;
    normalizedY: number;
    confidence: number;
  }> = [];

  if (page.lines && page.lines.length > 0) {
    const imgH = page.imageHeight && page.imageHeight > 0 ? page.imageHeight : 1000;
    for (const ln of page.lines) {
      const txt = ln.text.replace(/\s+/g, " ").trim();
      if (!txt) continue;
      const h =
        ln.height ??
        (ln.bbox ? Math.max(1, ln.bbox.y1 - ln.bbox.y0) : 24);
      const y = ln.bbox ? Math.min(1, Math.max(0, ln.bbox.y0 / imgH)) : 0.5;
      rawBlocks.push({
        text: txt,
        height: h,
        normalizedY: y,
        confidence: ln.confidence ?? page.confidence,
      });
    }
  } else {
    const split = page.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const total = Math.max(1, split.length);
    split.forEach((txt, idx) => {
      rawBlocks.push({
        text: txt,
        height: 24,
        normalizedY: (idx + 0.5) / total,
        confidence: page.confidence,
      });
    });
  }

  const heights = rawBlocks.map((b) => b.height).sort((a, b) => a - b);
  const medianHeight = heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 24;

  const classified: ClassifiedLine[] = [];
  for (let i = 0; i < rawBlocks.length; i++) {
    const b = rawBlocks[i];
    const t = b.text;
    const rel = medianHeight > 0 ? b.height / medianHeight : 1;
    let role: ClassifiedLine["role"] = "candidate";

    if (/^\d+$/.test(t) || t.length < 2) {
      continue;
    } else if (looksLikeAddressOrContact(t)) {
      continue;
    } else if (containsIsbnPattern(t)) {
      role = "isbn";
    } else if (looksLikePriceOrMrp(t) || /\b(?:M\.?R\.?P\.?|Retail\s+Price)\b/i.test(t)) {
      role = "price";
    } else if (/\b(?:reprint(?:ed)?|impression)\b/i.test(t)) {
      role = "reprint";
    } else if (looksLikeCopyrightOrNoise(t)) {
      role = "copyright";
    } else if (looksLikePromotionalSlogan(t)) {
      role = "slogan";
    } else if (/^\s*(?:authored\s+by|written\s+by|authors?|by|ஆசிரியர்|எழுதியவர்|நூலாசிரியர்|लेखक)\s*[:\-]?\s*$/iu.test(t)) {
      role = "author_label_only";
    } else if (/^\s*(?:authored\s+by|written\s+by|authors?|by|ஆசிரியர்|எழுதியவர்|நூலாசிரியர்|लेखक)\s*[:\s]+/iu.test(t)) {
      role = "author";
    } else if (/^\s*(?:edited\s+by|editor[s]?|ed\.?\s*by|compiled\s+by|பதிப்பாசிரியர்|தொகுப்பாளர்|संपादक)\b/iu.test(t)) {
      role = "editor";
    } else if (/^\s*(?:translated\s+by|translator[s]?|trans\.?\s*by|மொழிபெயர்ப்பு|अनुवादक)\b/iu.test(t)) {
      role = "translator";
    } else if (looksLikeNonAuthorRoleCredit(t)) {
      role = "other_credit";
    } else if (/^(?:printed\s+(?:by|at)|distributed\s+by|booksellers?)\b/i.test(t)) {
      role = "printer_distributor";
    } else if (
      /^(?:published\s+by|publishers?\s*:)/i.test(t) ||
      (INDIC_PUBLISHER_RX.test(t) && t.split(/\s+/).length <= 7)
    ) {
      role = "publisher";
    } else if (
      /^(?:(?:\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth|revised|updated|international|indian|student)\s+(?:edition|ed\.?)|ed\.?\s*\d+)$/i.test(
        t
      )
    ) {
      role = "edition";
    } else if (/^vol(?:ume)?\.?\s*[-:]?\s*(?:[IVXLCDM]+|\d{1,3})$/i.test(t)) {
      role = "volume";
    } else if (
      /^(?:series\s*:|[A-Z][A-Za-z0-9'’\s\-]{2,55}\s+(?:Outline\s+Series|Book\s+Series|Series))$/i.test(
        t
      )
    ) {
      role = "series";
    } else if (KNOWN_PLACES.some((pl) => pl.toLowerCase() === t.toLowerCase())) {
      role = "place";
    }

    classified.push({
      text: t,
      pageType: page.pageType,
      confidence: b.confidence,
      height: b.height,
      normalizedY: b.normalizedY,
      relativeSize: rel,
      role,
    });
  }

  for (let i = 0; i < classified.length - 1; i++) {
    if (classified[i].role === "author_label_only" && classified[i + 1].role === "candidate") {
      classified[i + 1].role = "author";
    }
  }

  return classified;
}

const BOOK_TITLE_NOUNS_RX =
  /\b(?:introduction|principles|fundamentals|handbook|guide|manual|textbook|concepts|theory|practice|engineering|mathematics|algebra|calculus|physics|chemistry|biology|programming|algorithms|structures|architecture|networks|systems|database|operating|compilers|learning|intelligence|analytics|economics|management|accounting|history|philosophy|grammar|dictionary|encyclopedia|stories|poems|novel|chronicles|anatomy|physiology|law|constitution|studies|code|hidden|language|design|patterns|refactoring|clean|effective|modern|complete|essentials|elements|art|craft|science|world|life|journey|biography|war|peace|india|tamil|hindi)\b/i;

const TITLE_CONNECTORS_RX = /\b(?:of|the|and|for|to|in|with|on|at|from|into|a|an)\b/i;

function scoreAuthorVsTitleLikelihood(line: ClassifiedLine): {
  authorScore: number;
  titleScore: number;
} {
  const t = line.text.trim();
  const words = t.split(/\s+/).filter(Boolean);
  let authorScore = 0;
  let titleScore = 0;

  const isPartOrSubheading =
    /^(?:part(?=\s|:|$|\d)|பாகம்(?=\s|:|$|\d)|भाग(?=\s|:|$|\d)|section(?=\s|:|$|\d)|chapter(?=\s|:|$|\d)|book(?=\s|:|$|\d)|sub-?title(?=\s|:|$))/iu.test(
      t
    );

  if (!isPartOrSubheading && (t.includes(":") || /\s[-–—]\s/.test(t))) {
    titleScore += 45;
  }
  if (isPartOrSubheading) {
    titleScore -= 25;
  }

  if (BOOK_TITLE_NOUNS_RX.test(t)) {
    titleScore += 40;
  }

  if (TITLE_CONNECTORS_RX.test(t) && !/,\s*[^,]+,\s*/.test(t) && !/\b(?:Dr|Prof)\.?\b/i.test(t)) {
    titleScore += 22;
  }

  if (words.length >= 4 && !t.includes(",") && !isPartOrSubheading) {
    titleScore += 18;
  }

  if (/[\u0B80-\u0BFF\u0900-\u097F]/.test(t) && !isPartOrSubheading) {
    titleScore += 16;
  }

  if (line.relativeSize >= 1.2) {
    titleScore += 8;
  }

  if (line.normalizedY >= 0.22 && line.normalizedY <= 0.72) {
    titleScore += 10;
  }

  if (/^(?:Dr|Prof|Sri|Smt|Mr|Mrs|Ms|Sir|Rev|Er|Col|Gen)\.?\s+/i.test(t)) {
    authorScore += 55;
  }
  if (/\b(?:[A-Z]\.\s*){1,3}[A-Z][a-z]{2,}\b/.test(t) || /\b(?:[A-Z]\.\s*){1,3}[A-Z]{2,}\b/.test(t)) {
    authorScore += 50;
  }
  if (
    t.includes(",") &&
    words.length >= 2 &&
    words.length <= 10 &&
    !BOOK_TITLE_NOUNS_RX.test(t) &&
    !TITLE_CONNECTORS_RX.test(t)
  ) {
    authorScore += 42;
  }

  const hasIndicScript = /[\u0B80-\u0BFF\u0900-\u097F]/.test(t);
  const isAllTitleOrUpperWords =
    !hasIndicScript &&
    words.length >= 2 &&
    words.length <= 3 &&
    words.every((w) => /^[A-Z][A-Za-z.'-]*$/.test(w));

  if (isAllTitleOrUpperWords && !BOOK_TITLE_NOUNS_RX.test(t) && !TITLE_CONNECTORS_RX.test(t)) {
    if (line.normalizedY < 0.25 || line.normalizedY > 0.7) {
      authorScore += 32;
    } else {
      authorScore += 14;
    }
  }

  return { authorScore, titleScore };
}

function splitAuthorNames(raw: string): string[] {
  return raw
    .split(/,|;|\s+&\s+|\s+and\s+/i)
    .map((s) => stripAuthorIndicatorPrefix(s).trim())
    .filter((s) => s.length >= 2 && s.length <= 80);
}

function identityFromMatchingCopyrightAndBackCover(pages: OcrPageInput[]) {
  const copyright = pages.find((page) => page.pageType === "copyright_page");
  const backCover = pages.find((page) => page.pageType === "back_cover");
  if (!copyright || !backCover || !/\b(?:ISBN|edition|copyright)\b/i.test(copyright.text)) return;

  const headerLines = copyright.text.split(/\r?\n/).filter((line) => line.trim()).slice(0, 5);
  for (const header of headerLines) {
    const title = header.trim().replace(/[^\p{L}\p{M}\p{N})!?]+$/u, "");
    if (!/^\p{L}[\p{L}\p{M}\p{N} &'’–-]{4,100}$/u.test(title) || looksLikeCopyrightOrNoise(title)) continue;
    const matchingRow = backCover.text.split(/\r?\n/).find((line) => {
      const row = line.trim().replace(/^\W*\d{1,3}[\s.|)]+/, "").trim();
      return row.toLowerCase().startsWith(`${title.toLowerCase()} `) &&
        /^(?:Dr|Prof)\.?\s+\p{L}/iu.test(row.slice(title.length).trim());
    });
    if (!matchingRow) continue;
    const credit = matchingRow.slice(matchingRow.toLowerCase().indexOf(title.toLowerCase()) + title.length)
      .trim().replace(/[^\p{L}\p{M}.]+$/u, "");
    return {
      title: {
        value: title,
        confidence: "medium" as const,
        sourcePage: "copyright_page" as const,
        originalOcrText: header.trim(),
        evidence: "Copyright title corroborated by the same title on the back cover",
      },
      authors: splitAuthorNames(credit).filter((name) => /^(?:Dr|Prof)\.?\s+\p{L}[\p{L}\p{M}. '\u2019-]*$/iu.test(name)),
    };
  }
}

function effectiveSourcePage(pages: OcrPageInput[]): OcrPageType {
  return (
    pages.find((p) => p.pageType === "title_page")?.pageType ??
    pages.find((p) => p.pageType === "front_cover")?.pageType ??
    pages[0]?.pageType ??
    "front_cover"
  );
}

function extractSemanticTitleAuthorsAndRoles(pages: OcrPageInput[]): {
  title?: OcrFieldResult;
  subtitle?: OcrFieldResult;
  authors: string[];
  editors: string[];
  translators: string[];
  seriesName?: OcrFieldResult;
  authorsConfidence?: OcrConfidenceLevel;
  ambiguousTitleAuthor: boolean;
} {
  const primaryPages = [
    ...pages.filter((p) => p.pageType === "title_page"),
    ...pages.filter((p) => p.pageType === "front_cover"),
    ...pages.filter((p) => p.pageType === "copyright_page"),
  ];

  const effectivePages = primaryPages;

  const classifiedPages = effectivePages.map((page) => ({ page, lines: buildClassifiedLines(page) }));
  const explicitAuthors = classifiedPages.flatMap(({ lines }) =>
    lines.filter((line) => line.role === "author").flatMap((line) => splitAuthorNames(line.text))
  );
  const editors: string[] = [];
  const translators: string[] = [];
  let seriesName: OcrFieldResult | undefined;
  let authorsConfidence: OcrConfidenceLevel | undefined;

  let chosenTitle: OcrFieldResult | undefined;
  let chosenSubtitle: OcrFieldResult | undefined;
  const inferredCoverAuthors: string[] = [];
  let ambiguousTitleAuthor = false;

  for (const { page, lines: classified } of classifiedPages) {
    for (const line of classified) {
      if (line.role === "author") {
        authorsConfidence = authorsConfidence ?? toConfidenceLevel(line.confidence);
      } else if (line.role === "editor") {
        editors.push(...splitAuthorNames(stripNonAuthorIndicatorPrefix(line.text)));
      } else if (line.role === "translator") {
        translators.push(...splitAuthorNames(stripNonAuthorIndicatorPrefix(line.text)));
      } else if (line.role === "series" && !seriesName) {
        seriesName = {
          value: line.text.replace(/^series\s*:\s*/i, "").trim(),
          confidence: toConfidenceLevel(line.confidence, -5),
          sourcePage: page.pageType,
          originalOcrText: line.text,
          evidence: "Series line detected",
        };
      }
    }

    if (
      (!chosenTitle || chosenTitle.confidence === "low") &&
      (page.pageType === "title_page" || page.pageType === "front_cover")
    ) {
      const titleLabel = /^(?:book\s+title|title)\s*[:：]\s*(.+)$/iu;
      const labeled = classified.find((line) => titleLabel.test(line.text));
      const printedTitle = labeled?.text.match(titleLabel)?.[1];
      const candidates = (labeled && printedTitle
        ? [{ ...labeled, text: printedTitle }]
        : classified).filter(
        (line) => line.role === "candidate" &&
          !/^(?:department\s+of|professor\b|head\s+of|(?:assistant|associate)\s+professor\b)|\binstitute\s+of\b/i.test(line.text) &&
          !photoTitleConflictsWithCredit(line.text, explicitAuthors)
      );
      if (candidates.length === 1) {
        const only = candidates[0];
        const scores = scoreAuthorVsTitleLikelihood(only);
        if (!printedTitle && scores.authorScore >= 50 && scores.authorScore > scores.titleScore) continue;
        const split = splitTitleAndSubtitle(only.text);
        chosenSubtitle = undefined;
        chosenTitle = {
          value: split.title,
          confidence: toConfidenceLevel(only.confidence),
          sourcePage: page.pageType,
          originalOcrText: only.text,
          evidence: `Primary candidate on ${page.pageType.replace(/_/g, " ")}`,
        };
        if (split.subtitle) {
          chosenSubtitle = {
            value: split.subtitle,
            confidence: toConfidenceLevel(only.confidence, -5),
            sourcePage: page.pageType,
            originalOcrText: only.text,
            evidence: "Subtitle separated at colon",
          };
        }
      } else if (candidates.length >= 2) {
        const scored = candidates.map((c, idx) => ({
          line: c,
          idx,
          ...scoreAuthorVsTitleLikelihood(c),
        }));

        const bestTitleRanked = [...scored].sort(
          (a, b) => b.titleScore - b.authorScore - (a.titleScore - a.authorScore)
        );
        const topPick = bestTitleRanked[0];
        if (topPick.authorScore >= 50 && topPick.authorScore > topPick.titleScore) continue;

        if (explicitAuthors.length === 0) {
          const authorCandidates = scored
            .filter(
              (s) =>
                s.idx !== topPick.idx &&
                s.authorScore >= 25 &&
                s.authorScore > s.titleScore
            )
            .sort((a, b) => a.idx - b.idx);
          if (authorCandidates.length > 0) {
            inferredCoverAuthors.push(...authorCandidates.map((s) => s.line.text));
          } else if (
            topPick.titleScore <= 15 &&
            scored.some((s) => s.idx !== topPick.idx && s.authorScore >= 14)
          ) {
            ambiguousTitleAuthor = true;
          }
        }

        let rawTitleText = topPick.line.text;
        let rawSubtitleText: string | null = null;
        const previousCandidate = scored.find((s) => s.idx === topPick.idx - 1);
        const precedingTitleWord = previousCandidate && previousCandidate.authorScore < 25 &&
          /^[A-Z]{3,}$/.test(previousCandidate.line.text) && /^[A-Z]{3,}$/.test(rawTitleText) &&
          previousCandidate.line.height / Math.max(1, topPick.line.height) >= 0.8 &&
          previousCandidate.line.height / Math.max(1, topPick.line.height) <= 1.25;
        if (precedingTitleWord) rawTitleText = `${previousCandidate.line.text} ${rawTitleText}`;
        const nextCandidate = scored.find((s) => s.idx === topPick.idx + 1);
        if (
          !precedingTitleWord &&
          nextCandidate &&
          nextCandidate.authorScore < 25 &&
          nextCandidate.line.role === "candidate"
        ) {
          const nextIsSubheading =
            /^(?:part(?=\s|:|$|\d)|பாகம்(?=\s|:|$|\d)|भाग(?=\s|:|$|\d)|section(?=\s|:|$|\d)|chapter(?=\s|:|$|\d)|book(?=\s|:|$|\d)|sub-?title(?=\s|:|$))/iu.test(
              nextCandidate.line.text.trim()
            );
          const sizeRatio = nextCandidate.line.height / Math.max(1, topPick.line.height);
          if (
            !nextIsSubheading &&
            (page.lines?.some((line) => line.bbox) || explicitAuthors.length > 0) &&
            sizeRatio >= 0.85 &&
            sizeRatio <= 1.18 &&
            !rawTitleText.includes(":") &&
            !nextCandidate.line.text.includes(":") &&
            nextCandidate.line.text.length <= 60
          ) {
            rawTitleText = `${rawTitleText} ${nextCandidate.line.text}`;
          } else if (
            nextIsSubheading ||
            (sizeRatio < 0.85 && nextCandidate.titleScore >= 10)
          ) {
            rawSubtitleText = nextCandidate.line.text;
          }
        }

        const split = splitTitleAndSubtitle(rawTitleText, rawSubtitleText);
        chosenSubtitle = undefined;
        chosenTitle = {
          value: split.title,
          confidence: ambiguousTitleAuthor
            ? "low"
            : toConfidenceLevel(topPick.line.confidence, topPick.titleScore >= 35 ? 0 : -10),
          sourcePage: page.pageType,
          originalOcrText: rawTitleText,
          evidence: `Semantic layout classification on ${page.pageType.replace(/_/g, " ")}`,
        };
        if (split.subtitle) {
          chosenSubtitle = {
            value: split.subtitle,
            confidence: toConfidenceLevel(topPick.line.confidence, -5),
            sourcePage: page.pageType,
            originalOcrText: rawSubtitleText ?? rawTitleText,
            evidence: rawSubtitleText
              ? "Secondary smaller title-zone line"
              : "Subtitle separated from title",
          };
        }
      }
    }
  }

  if (explicitAuthors.length === 0 && inferredCoverAuthors.length > 0) {
    for (const rawAuthor of inferredCoverAuthors) {
      explicitAuthors.push(...splitAuthorNames(rawAuthor));
    }
    authorsConfidence = authorsConfidence ?? "medium";
  }

  if (explicitAuthors.length === 0) {
    for (const page of effectivePages) {
      const byMatch = page.text.match(
        /(?:^|\n)\s*(?:Authored\s+by|Written\s+by|Author[s]?|By|ஆசிரியர்|எழுதியவர்|लेखक)\s*[:\s]+([^\n\r]{2,120})/iu
      );
      if (byMatch?.[1]) {
        explicitAuthors.push(...splitAuthorNames(byMatch[1]));
        authorsConfidence = toConfidenceLevel(page.confidence);
        break;
      }
    }
  }

  const sanitizedAuthors = sanitizeAuthorCandidates(explicitAuthors);
  const sanitizedEditors = normalizeTextList(editors);
  const sanitizedTranslators = normalizeTextList(translators);

  if (ambiguousTitleAuthor) {
    authorsConfidence = "low";
  }

  const matchedIdentity = identityFromMatchingCopyrightAndBackCover(pages);
  if (matchedIdentity && (!chosenTitle || chosenTitle.confidence === "low" ||
    matchedIdentity.title.value.toLowerCase().includes(chosenTitle.value.toLowerCase()))) {
    if (chosenTitle?.value.toLowerCase() !== matchedIdentity.title.value.toLowerCase()) chosenSubtitle = undefined;
    chosenTitle = matchedIdentity.title;
    if (sanitizedAuthors.authors.length === 0 || authorsConfidence === "low") {
      sanitizedAuthors.authors = matchedIdentity.authors;
      authorsConfidence = "medium";
    }
  }

  return {
    title: chosenTitle,
    subtitle: chosenSubtitle,
    authors: sanitizedAuthors.authors,
    editors: sanitizedEditors,
    translators: sanitizedTranslators,
    seriesName,
    authorsConfidence,
    ambiguousTitleAuthor,
  };
}

function extractPrintedMrp(pages: OcrPageInput[]): string | null {
  for (const page of pages) {
    if (page.pageType === "purchase_invoice") continue;
    const mrpMatch = page.text.match(
      /(?:M\.?R\.?P\.?|Retail\s+Price|Printed\s+Price|List\s+Price)\s*[:.]?\s*(?:Rs\.?|INR|₹|\$|£|EUR)?\s*(\d+(?:[.,]\d{1,2})?)/i
    ) ?? page.text.match(/^[ \t]*Price[ \t.:]*(?:Rs\.?|INR|₹|\$|£|EUR)[ \t]*\d+(?:[.,]\d{1,2})?/im);
    if (mrpMatch?.[0]) {
      return mrpMatch[0].replace(/\s+/g, " ").trim();
    }
  }
  return null;
}

function normalizeInvoiceDate(rawDate: string): string | null {
  const iso = rawDate.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = rawDate.match(/\b(\d{2})[/\-.](\d{2})[/\-.](\d{4})\b/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return null;
}

function extractInvoiceFields(pages: OcrPageInput[]): {
  invoicePrice?: OcrFieldResult;
  billNumber?: OcrFieldResult;
  billDate?: OcrFieldResult;
} {
  const invoicePages = pages.filter((p) => p.pageType === "purchase_invoice");
  if (invoicePages.length === 0) return {};

  let invoicePrice: OcrFieldResult | undefined;
  let billNumber: OcrFieldResult | undefined;
  let billDate: OcrFieldResult | undefined;

  for (const page of invoicePages) {
    if (!invoicePrice) {
      const priceMatch = page.text.match(
        /(?:Net\s+Price|Unit\s+Price|Book\s+Price|Amount|Rate|Total)\s*[:.]?\s*(?:Rs\.?|INR|₹)?\s*(\d+(?:\.\d{1,2})?)/i
      );
      if (priceMatch?.[1]) {
        invoicePrice = {
          value: Number(priceMatch[1]).toFixed(2),
          confidence: toConfidenceLevel(page.confidence, -8),
          sourcePage: "purchase_invoice",
          originalOcrText: priceMatch[0],
          evidence: "Purchase invoice net/unit price",
        };
      }
    }

    if (!billNumber) {
      const billMatch = page.text.match(
        /(?:Invoice\s*(?:No\.?|#)|Bill\s*(?:No\.?|#))\s*[:.]?\s*([A-Z0-9\-/]{3,32})/i
      );
      if (billMatch?.[1]) {
        billNumber = {
          value: billMatch[1].trim(),
          confidence: toConfidenceLevel(page.confidence),
          sourcePage: "purchase_invoice",
          originalOcrText: billMatch[0],
          evidence: "Purchase invoice number",
        };
      }
    }

    if (!billDate) {
      const dateMatch = page.text.match(
        /(?:Invoice\s*Date|Bill\s*Date|Date)\s*[:.]?\s*(\d{4}-\d{2}-\d{2}|\d{2}[/\-.]\d{2}[/\-.]\d{4})/i
      );
      const normalized = dateMatch?.[1] ? normalizeInvoiceDate(dateMatch[1]) : null;
      if (normalized) {
        billDate = {
          value: normalized,
          confidence: toConfidenceLevel(page.confidence),
          sourcePage: "purchase_invoice",
          originalOcrText: dateMatch?.[0],
          evidence: "Purchase invoice date",
        };
      }
    }
  }

  return { invoicePrice, billNumber, billDate };
}

function extractSubjectsAndKeywords(pages: OcrPageInput[]): {
  subjectName?: OcrFieldResult;
  keywords: string[];
} {
  const ordered = [
    ...pages.filter((p) => p.pageType === "copyright_page"),
    ...pages.filter((p) => p.pageType === "table_of_contents"),
    ...pages.filter((p) => p.pageType === "back_cover"),
  ];

  const collected: string[] = [];
  let sourcePage: OcrPageType = "copyright_page";
  let conf = 75;

  for (const page of ordered) {
    const cipMatches = page.pageType === "copyright_page" && /catalogu?ing[ -]+in[ -]+publication/i.test(page.text)
      ? page.text.matchAll(/\b\d+\.\s+([A-Z][A-Za-z0-9 \t(),\-]{3,60}?)(?=\s+\d+\.|\r?\n|$)/g)
      : [];
    for (const m of cipMatches) {
      if (m[1]) {
        collected.push(m[1].trim());
        sourcePage = page.pageType;
        conf = page.confidence;
      }
    }

    const kwLine = page.text.match(/(?:Subjects?|Keywords?|Categories?)\s*[:]\s*([^\r\n]+)/i);
    if (kwLine?.[1]) {
      collected.push(
        ...kwLine[1]
          .split(/[;,]/)
          .map((s) => s.trim())
          .filter(Boolean)
      );
      sourcePage = page.pageType;
      conf = page.confidence;
    }
  }

  const deduped = normalizeTextList(collected).slice(0, 8);
  return {
    subjectName: deduped[0]
      ? {
          value: deduped[0],
          confidence: toConfidenceLevel(conf, -5),
          sourcePage,
          originalOcrText: deduped[0],
          evidence: `Subject/CIP heading from ${sourcePage.replace(/_/g, " ")}`,
        }
      : undefined,
    keywords: deduped,
  };
}

/**
 * Formats bounding-box & visual hierarchy summary for downstream AI Vision calls
 * so Gemini/OpenAI receive font-size & vertical-position context alongside images.
 */
export function formatOcrLayoutHint(pages: OcrPageInput[]): string {
  const sections: string[] = [];
  for (const p of pages) {
    const header = `[${p.pageType.toUpperCase()} | OCR avg conf ${Math.round(p.confidence)}%]`;
    if (p.lines && p.lines.length > 0) {
      const imgH = p.imageHeight && p.imageHeight > 0 ? p.imageHeight : 1000;
      const lineStrs = p.lines.slice(0, 35).map((ln) => {
        const yPct = ln.bbox ? Math.round((ln.bbox.y0 / imgH) * 100) : null;
        const hPx = ln.height ?? (ln.bbox ? Math.round(ln.bbox.y1 - ln.bbox.y0) : null);
        const posLabel =
          yPct !== null ? (yPct < 28 ? "top" : yPct > 70 ? "bottom" : "middle") : "unknown";
        return `  - "${ln.text.trim()}" [region=${posLabel}${yPct !== null ? ` y=${yPct}%` : ""}${hPx !== null ? ` h=${hPx}px` : ""}]`;
      });
      sections.push(`${header}\n${lineStrs.join("\n")}`);
    } else {
      sections.push(`${header}\n${p.text.trim()}`);
    }
  }
  return sections.join("\n\n");
}

/**
 * Parses extracted OCR text (and optional bounding boxes) from photographed book pages
 * using semantic & visual-hierarchy classification rather than assuming lines[0] is Title.
 */
export function parseOcrBookPages(pages: OcrPageInput[]): OcrExtractionResult {
  const combinedText = pages
    .map((p) => `[${p.pageType.toUpperCase()}]\n${p.text.trim()}`)
    .join("\n\n");

  const isbnSearchOrder = [
    ...pages.filter((p) => p.pageType === "copyright_page"),
    ...pages.filter((p) => p.pageType === "back_cover"),
    ...pages,
  ];
  let isbn13: OcrFieldResult | undefined;
  let isbn10: OcrFieldResult | undefined;
  for (const p of isbnSearchOrder) {
    const found = extractValidIsbnsFromText(p.text);
    if (!isbn13 && found.isbn13) {
      isbn13 = {
        value: found.isbn13,
        confidence: toConfidenceLevel(p.confidence, 5),
        sourcePage: p.pageType,
        originalOcrText: found.isbn13,
        evidence: `Validated ISBN-13 checksum from ${p.pageType.replace(/_/g, " ")}`,
      };
    }
    if (!isbn10 && found.isbn10) {
      isbn10 = {
        value: found.isbn10,
        confidence: toConfidenceLevel(p.confidence, 5),
        sourcePage: p.pageType,
        originalOcrText: found.isbn10,
        evidence: `Validated ISBN-10 checksum from ${p.pageType.replace(/_/g, " ")}`,
      };
    }
    if (isbn13 && isbn10) break;
  }

  const {
    title,
    subtitle,
    authors,
    editors,
    translators,
    seriesName: lineSeries,
    authorsConfidence,
  } = extractSemanticTitleAuthorsAndRoles(pages);
  const { publisherName, publisherPlace } = extractPublisherAndPlace(pages);
  const pageCount = extractPageCount(pages);
  const { subjectName, keywords } = extractSubjectsAndKeywords(pages);
  const detectedMrp = extractPrintedMrp(pages);
  const { invoicePrice, billNumber, billDate } = extractInvoiceFields(pages);

  const copyrightFirst = [
    ...pages.filter((p) => p.pageType === "copyright_page"),
    ...pages.filter((p) => p.pageType === "title_page"),
    ...pages,
  ];

  let publisherYear: OcrFieldResult | undefined;
  let reprintYear: OcrFieldResult | undefined;
  let edition: OcrFieldResult | undefined;
  let volume: OcrFieldResult | undefined;
  let seriesName: OcrFieldResult | undefined = lineSeries;
  let callNumber: OcrFieldResult | undefined;

  for (const p of copyrightFirst) {
    if (!publisherYear || !reprintYear) {
      const years = parseEditionAndReprintYears(p.text, true);
      if (!publisherYear && years.publicationYear) {
        publisherYear = {
          value: years.publicationYear,
          confidence: toConfidenceLevel(p.confidence),
          sourcePage: p.pageType,
          originalOcrText: years.publicationYear,
          evidence: `Edition/copyright year from ${p.pageType.replace(/_/g, " ")}`,
        };
      }
      if (!reprintYear && years.reprintYear) {
        reprintYear = {
          value: years.reprintYear,
          confidence: toConfidenceLevel(p.confidence),
          sourcePage: p.pageType,
          originalOcrText: years.reprintYear,
          evidence: `Reprint/impression year kept separate from edition year`,
        };
      }
    }
    if (!edition) {
      const ed = extractEdition(p.text);
      if (ed) {
        edition = {
          value: ed,
          confidence: toConfidenceLevel(p.confidence),
          sourcePage: p.pageType,
          originalOcrText: ed,
          evidence: `Edition statement on ${p.pageType.replace(/_/g, " ")}`,
        };
      }
    }
    if (!volume) {
      const vol = extractVolume(p.text);
      if (vol) {
        volume = {
          value: vol,
          confidence: toConfidenceLevel(p.confidence),
          sourcePage: p.pageType,
          originalOcrText: vol,
          evidence: `Volume indicator on ${p.pageType.replace(/_/g, " ")}`,
        };
      }
    }
    if (!seriesName) {
      const sr = extractSeries(p.text);
      if (sr) {
        seriesName = {
          value: sr,
          confidence: toConfidenceLevel(p.confidence, -5),
          sourcePage: p.pageType,
          originalOcrText: sr,
          evidence: `Series label on ${p.pageType.replace(/_/g, " ")}`,
        };
      }
    }
    if (!callNumber && p.pageType === "copyright_page") {
      callNumber = extractCallNumber(p.text, p.pageType, p.confidence);
    }
  }

  const finalAuthors = sanitizeAuthorCandidates(authors, {
    publisherName: publisherName?.value ?? null,
  }).authors;

  const lowConfidenceFields: string[] = [];
  if (title?.confidence === "low") lowConfidenceFields.push("title");
  if (subtitle?.confidence === "low") lowConfidenceFields.push("subtitle");
  if (authorsConfidence === "low") lowConfidenceFields.push("authors");
  if (publisherName?.confidence === "low") lowConfidenceFields.push("publisher_name");
  if (publisherYear?.confidence === "low") lowConfidenceFields.push("publisher_year");
  if (publisherPlace?.confidence === "low") lowConfidenceFields.push("publisher_place");
  if (edition?.confidence === "low") lowConfidenceFields.push("edition");
  if (volume?.confidence === "low") lowConfidenceFields.push("volume");
  if (pageCount?.confidence === "low") lowConfidenceFields.push("page_count");
  if (callNumber?.confidence === "low") lowConfidenceFields.push("call_number");
  if (invoicePrice?.confidence === "low") lowConfidenceFields.push("price");

  const fieldEvidence: Record<
    string,
    {
      originalOcrText?: string;
      sourcePage?: OcrPageType;
      evidence?: string;
      status?: FieldVerificationLabel;
    }
  > = {};

  const recordEv = (key: string, field?: OcrFieldResult) => {
    if (!field?.value) return;
    fieldEvidence[key] = {
      originalOcrText: field.originalOcrText ?? field.value,
      sourcePage: field.sourcePage,
      evidence: field.evidence,
      status: field.confidence === "low" ? "Needs review" : "Extracted from image",
    };
  };

  recordEv("title", title);
  recordEv("subtitle", subtitle);
  if (finalAuthors.length > 0) {
    fieldEvidence.authors = {
      originalOcrText: finalAuthors.join(", "),
      sourcePage: title?.sourcePage ?? effectiveSourcePage(pages),
      evidence: "Identified via author indicator or cover layout separation",
      status: authorsConfidence === "low" ? "Needs review" : "Extracted from image",
    };
  }
  recordEv("isbn_13", isbn13);
  recordEv("publisher_name", publisherName);
  recordEv("publisher_year", publisherYear);
  recordEv("publisher_place", publisherPlace);
  recordEv("edition", edition);
  recordEv("volume", volume);
  recordEv("page_count", pageCount);
  recordEv("call_number", callNumber);
  recordEv("subjects", subjectName);

  const missingFields: string[] = [];
  if (!title?.value) missingFields.push("title");
  if (finalAuthors.length === 0) missingFields.push("authors");
  if (!isbn13?.value) missingFields.push("isbn13");
  if (!publisherName?.value) missingFields.push("publisherName");
  if (!publisherYear?.value) missingFields.push("publisherYear");
  if (!pageCount?.value) missingFields.push("pageCount");

  const detectedLang = detectScriptLanguage(title?.value ?? combinedText);

  return {
    rawTextByPage: pages,
    combinedText,
    title,
    subtitle,
    authors: finalAuthors,
    editors,
    translators,
    authorsConfidence,
    isbn13,
    isbn10,
    publisherName,
    publisherYear,
    reprintYear,
    publisherPlace,
    edition,
    volume,
    seriesName,
    pageCount,
    callNumber,
    subjectName,
    keywords,
    language: detectedLang,
    detectedMrp,
    invoicePrice,
    billNumber,
    billDate,
    lowConfidenceFields,
    missingFields,
    fieldEvidence,
    extractionVersion: METADATA_EXTRACTION_VERSION,
    engine: "tesseract",
    suggestedTitleQuery: title?.value ?? "",
    suggestedAuthorQuery: finalAuthors[0] ?? "",
  };
}

export function parseEditedBookOcr(text: string, fallbackPage: OcrPageType): OcrExtractionResult {
  const sections = text.split(/(?:^|\r?\n)\[(front_cover|back_cover|title_page|copyright_page|table_of_contents|last_page|purchase_invoice)\][ \t]*(?=\r?\n|$)/gi);
  const pages: OcrPageInput[] = [];
  if (sections[0]?.trim()) {
    pages.push({ pageType: fallbackPage, text: sections[0], confidence: 85, rotationApplied: 0 });
  }
  for (let i = 1; i < sections.length; i += 2) {
    pages.push({
      pageType: sections[i].toLowerCase() as OcrPageType,
      text: sections[i + 1] ?? "",
      confidence: 85,
      rotationApplied: 0,
    });
  }
  return parseOcrBookPages(pages);
}

export function ocrExtractionToNormalizedMetadata(
  extraction: OcrExtractionResult
): NormalizedBookMetadata {
  const sourceTag =
    extraction.engine === "gemini_vision"
      ? "gemini_vision"
      : extraction.engine === "openai_vision"
        ? "openai_vision"
        : extraction.engine === "tesseract+gemini" ||
            extraction.engine === "tesseract+openai" ||
            extraction.engine === "tesseract+vision"
          ? "ocr_merged"
          : "ocr";

  const fieldSources: Record<string, "ocr" | "gemini_vision" | "openai_vision" | "ocr_merged"> = {};
  if (extraction.title?.value) fieldSources.title = sourceTag;
  if (extraction.subtitle?.value) fieldSources.subtitle = sourceTag;
  if (extraction.authors.length > 0) fieldSources.authors = sourceTag;
  if (extraction.publisherName?.value) fieldSources.publisher_name = sourceTag;
  if (extraction.publisherYear?.value) fieldSources.publisher_year = sourceTag;
  if (extraction.publisherPlace?.value) fieldSources.publisher_place = sourceTag;
  if (extraction.edition?.value) fieldSources.edition = sourceTag;
  if (extraction.volume?.value) fieldSources.volume = sourceTag;
  if (extraction.pageCount?.value) fieldSources.page_count = sourceTag;
  if (extraction.subjectName?.value) fieldSources.subjects = sourceTag;
  if (extraction.keywords.length > 0) fieldSources.keywords = sourceTag;

  return {
    isbn_13: extraction.isbn13?.value ?? null,
    isbn_10: extraction.isbn10?.value ?? null,
    title: extraction.title?.value ?? "",
    subtitle: extraction.subtitle?.value ?? null,
    authors: extraction.authors ?? [],
    editors: extraction.editors,
    translators: extraction.translators,
    page_count: extraction.pageCount?.value ? Number(extraction.pageCount.value) : null,
    edition: extraction.edition?.value ?? null,
    volume: extraction.volume?.value ?? null,
    series_name: extraction.seriesName?.value ?? null,
    publisher_name: extraction.publisherName?.value ?? null,
    publisher_year: extraction.publisherYear?.value ?? null,
    reprint_year: extraction.reprintYear?.value ?? null,
    publisher_place: extraction.publisherPlace?.value ?? null,
    subjects: extraction.subjectName?.value ? [extraction.subjectName.value] : [],
    keywords: extraction.keywords ?? [],
    description: null,
    language: extraction.language ?? null,
    cover_url: null,
    metadata_source: sourceTag,
    field_sources: fieldSources,
    conflicts: [],
    lowConfidenceFields: extraction.lowConfidenceFields,
    extractionVersion: extraction.extractionVersion ?? METADATA_EXTRACTION_VERSION,
  };
}
