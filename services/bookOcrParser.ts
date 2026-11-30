import type {
  NormalizedBookMetadata,
  OcrConfidenceLevel,
  OcrExtractionResult,
  OcrFieldResult,
  OcrPageType,
} from "@/types";
import { normalizeIsbn } from "@/services/isbnNormalizer";
import { normalizeTextList } from "@/lib/metadata/normalize";

export interface OcrPageInput {
  pageType: OcrPageType;
  text: string;
  confidence: number;
  rotationApplied: number;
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

  // Fallback: standalone 13-digit 978/979 sequence with hyphens/spaces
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

function extractYearFromCopyright(text: string): string | null {
  const explicit = text.match(
    /(?:©|copyright|\(c\)|published|reprint(?:ed)?|edition)\D{0,25}\b(19\d{2}|20\d{2})\b/i
  );
  if (explicit?.[1]) return explicit[1];
  const anyYear = text.match(/\b(19[5-9]\d|20[0-3]\d)\b/);
  return anyYear?.[1] ?? null;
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

function extractPageCount(pages: OcrPageInput[]): OcrFieldResult | undefined {
  // 1. Check Last Numbered Page first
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
      };
    }
  }

  // 2. Check separately numbered sections like "xvi + 412 p." or explicit "412 pages" / "412 pp."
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
        };
      }
    }
  }

  return undefined;
}

function extractCallNumber(text: string, sourcePage: OcrPageType, conf: number): OcrFieldResult | undefined {
  const labeled = text.match(
    /(?:Call\s*No\.?|DDC|Dewey|Classification|LC)\s*[:#]?\s*([A-Z]{0,3}\s*\d{1,4}(?:\.\d+)?(?:\s*[A-Z]\d*)?)/i
  );
  if (labeled?.[1]) {
    return {
      value: labeled[1].replace(/\s+/g, " ").trim(),
      confidence: toConfidenceLevel(conf),
      sourcePage,
    };
  }
  // Library of Congress CIP class pattern e.g. QA76.73.J38
  const lcPattern = text.match(/\b([A-Z]{1,2}\d{1,4}\.[A-Z]\d+(?:\.[A-Z0-9]+)?)\b/);
  if (lcPattern?.[1]) {
    return {
      value: lcPattern[1],
      confidence: toConfidenceLevel(conf, -5),
      sourcePage,
    };
  }
  return undefined;
}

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

  const KNOWN_PLACES = [
    "New Delhi",
    "Delhi",
    "Mumbai",
    "Chennai",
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
  ];

  let publisherName: OcrFieldResult | undefined;
  let publisherPlace: OcrFieldResult | undefined;

  for (const page of ordered) {
    if (!publisherName) {
      const pubMatch = page.text.match(
        /(?:Published\s+by|Publishers?\s*:)\s*([^\n\r.;]{3,80})/i
      );
      if (pubMatch?.[1]) {
        publisherName = {
          value: pubMatch[1].trim(),
          confidence: toConfidenceLevel(page.confidence),
          sourcePage: page.pageType,
        };
      } else {
        const lineMatch = page.text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) =>
            /(Press|Publications|Publishers|Publishing|McGraw|Pearson|O'Reilly|Addison|Prentice|Wiley|Springer|Elsevier|Oxford|Cambridge|PHI Learning|Tata McGraw|S\.?\s*Chand|Laxmi|BPB)/i.test(
              l
            ) && l.length <= 90
          );
        if (lineMatch) {
          publisherName = {
            value: lineMatch.replace(/^published\s+by\s+/i, "").trim(),
            confidence: toConfidenceLevel(page.confidence, -5),
            sourcePage: page.pageType,
          };
        }
      }
    }

    if (!publisherPlace) {
      for (const place of KNOWN_PLACES) {
        const regex = new RegExp(`\\b${place}\\b`, "i");
        if (regex.test(page.text)) {
          publisherPlace = {
            value: place,
            confidence: toConfidenceLevel(page.confidence),
            sourcePage: page.pageType,
          };
          break;
        }
      }
    }

    if (publisherName && publisherPlace) break;
  }

  return { publisherName, publisherPlace };
}

function extractTitleSubtitleAndAuthors(pages: OcrPageInput[]): {
  title?: OcrFieldResult;
  subtitle?: OcrFieldResult;
  authors: string[];
  authorsConfidence?: OcrConfidenceLevel;
} {
  const primaryPages = [
    ...pages.filter((p) => p.pageType === "title_page"),
    ...pages.filter((p) => p.pageType === "front_cover"),
    ...pages.filter((p) => p.pageType === "copyright_page"),
  ];

  let title: OcrFieldResult | undefined;
  let subtitle: OcrFieldResult | undefined;
  let authors: string[] = [];
  let authorsConfidence: OcrConfidenceLevel | undefined;

  for (const page of primaryPages) {
    const lines = page.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(
        (l) =>
          l.length >= 2 &&
          !/^(?:ISBN|copyright|©|all rights reserved|www\.|http)/i.test(l) &&
          !/^\d+$/.test(l)
      );

    if (!title && lines.length > 0) {
      const firstLine = lines[0];
      const colonIdx = firstLine.indexOf(":");
      if (colonIdx > 3 && colonIdx < firstLine.length - 3) {
        title = {
          value: firstLine.slice(0, colonIdx).trim(),
          confidence: toConfidenceLevel(page.confidence),
          sourcePage: page.pageType,
        };
        subtitle = {
          value: firstLine.slice(colonIdx + 1).trim(),
          confidence: toConfidenceLevel(page.confidence, -5),
          sourcePage: page.pageType,
        };
      } else {
        title = {
          value: firstLine,
          confidence: toConfidenceLevel(page.confidence),
          sourcePage: page.pageType,
        };
      }
    }

    if (authors.length === 0) {
      const byMatch = page.text.match(
        /(?:^|\n)\s*(?:By|Author[s]?|Edited\s+by|ஆசிரியர்|लेखक|संपादक)\s*[:\s]+([^\n\r]{3,120})/iu
      );
      if (byMatch?.[1]) {
        authors = normalizeTextList(
          byMatch[1]
            .split(/,|&|\band\b/i)
            .map((s) => s.trim())
            .filter((s) => s.length >= 2 && s.length <= 60)
        );
        authorsConfidence = toConfidenceLevel(page.confidence);
      } else if (lines.length >= 2) {
        const candidateLine = lines.find(
          (l, idx) =>
            idx > 0 &&
            idx <= 3 &&
            /^[A-Z][\p{L}.\s]+(?:,\s*[A-Z][\p{L}.\s]+)*$/u.test(l) &&
            !/(Edition|Press|Publishing|Publishers|University|India|Delhi|London|New York)/i.test(l)
        );
        if (candidateLine) {
          authors = normalizeTextList(
            candidateLine
              .split(/,|&|\band\b/i)
              .map((s) => s.trim())
              .filter((s) => s.length >= 3)
          );
          authorsConfidence = toConfidenceLevel(page.confidence, -12);
        }
      }
    }

    if (title && authors.length > 0) break;
  }

  return { title, subtitle, authors, authorsConfidence };
}

function extractPrintedMrp(pages: OcrPageInput[]): string | null {
  for (const page of pages) {
    if (page.pageType === "purchase_invoice") continue;
    const mrpMatch = page.text.match(
      /(?:M\.?R\.?P\.?|Retail\s+Price|Printed\s+Price|List\s+Price)\s*[:.]?\s*(?:Rs\.?|INR|₹|\$|£|EUR)?\s*(\d+(?:[.,]\d{1,2})?)/i
    );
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
    const cipMatches = page.text.matchAll(/\b\d+\.\s+([A-Z][A-Za-z0-9\s(),\-]{3,60}?)(?=\s+\d+\.|\r?\n|$)/g);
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
        }
      : undefined,
    keywords: deduped,
  };
}

/**
 * Parses extracted OCR text from one or more photographed book pages into structured fields.
 * Never fabricates missing data and strictly separates printed cover MRP from actual invoice price.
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
      };
    }
    if (!isbn10 && found.isbn10) {
      isbn10 = {
        value: found.isbn10,
        confidence: toConfidenceLevel(p.confidence, 5),
        sourcePage: p.pageType,
      };
    }
    if (isbn13 && isbn10) break;
  }

  const { title, subtitle, authors, authorsConfidence } = extractTitleSubtitleAndAuthors(pages);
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
  let edition: OcrFieldResult | undefined;
  let volume: OcrFieldResult | undefined;
  let callNumber: OcrFieldResult | undefined;

  for (const p of copyrightFirst) {
    if (!publisherYear) {
      const y = extractYearFromCopyright(p.text);
      if (y) {
        publisherYear = {
          value: y,
          confidence: toConfidenceLevel(p.confidence),
          sourcePage: p.pageType,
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
        };
      }
    }
    if (!callNumber && p.pageType === "copyright_page") {
      callNumber = extractCallNumber(p.text, p.pageType, p.confidence);
    }
  }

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

  return {
    rawTextByPage: pages,
    combinedText,
    title,
    subtitle,
    authors,
    authorsConfidence,
    isbn13,
    isbn10,
    publisherName,
    publisherYear,
    publisherPlace,
    edition,
    volume,
    pageCount,
    callNumber,
    subjectName,
    keywords,
    detectedMrp,
    invoicePrice,
    billNumber,
    billDate,
    lowConfidenceFields,
    engine: "tesseract",
    suggestedTitleQuery: title?.value ?? "",
    suggestedAuthorQuery: authors[0] ?? "",
  };
}

export function ocrExtractionToNormalizedMetadata(
  extraction: OcrExtractionResult
): NormalizedBookMetadata {
  const sourceTag =
    extraction.engine === "gemini_vision"
      ? "gemini_vision"
      : extraction.engine === "tesseract+gemini"
        ? "ocr_merged"
        : "ocr";

  const fieldSources: Record<string, "ocr" | "gemini_vision" | "ocr_merged"> = {};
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
    page_count: extraction.pageCount?.value ? Number(extraction.pageCount.value) : null,
    edition: extraction.edition?.value ?? null,
    volume: extraction.volume?.value ?? null,
    publisher_name: extraction.publisherName?.value ?? null,
    publisher_year: extraction.publisherYear?.value ?? null,
    publisher_place: extraction.publisherPlace?.value ?? null,
    subjects: extraction.subjectName?.value ? [extraction.subjectName.value] : [],
    keywords: extraction.keywords ?? [],
    description: null,
    language: null,
    cover_url: null,
    metadata_source: sourceTag,
    field_sources: fieldSources,
    conflicts: [],
    lowConfidenceFields: extraction.lowConfidenceFields,
  };
}
