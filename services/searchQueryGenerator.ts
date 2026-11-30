export interface BarcodeSearchQueries {
  isbn13: string | null;
  isbn10: string | null;
  rawBarcode: string;
  queries: string[];
}

export interface SecondaryBookQueryInput {
  title?: string | null;
  subtitle?: string | null;
  author?: string | null;
  publisher?: string | null;
  edition?: string | null;
  year?: string | null;
  isbn?: string | null;
}

/**
 * Generates targeted search queries for Level 3–5 barcode web discovery.
 */
export function generateBarcodeSearchQueries(
  rawBarcode: string,
  isbn13?: string | null,
  isbn10?: string | null
): BarcodeSearchQueries {
  const primary = isbn13?.trim() || rawBarcode.trim();
  const candidates = [
    `"${primary}"`,
    `ISBN ${primary}`,
    `${primary} book author publisher`,
    `${primary} Indian textbook`,
    `${primary} book edition price`,
  ];

  if (isbn10?.trim() && isbn10.trim() !== primary) {
    candidates.push(`"${isbn10.trim()}"`, `ISBN ${isbn10.trim()} book`);
  }

  return {
    isbn13: isbn13 ?? null,
    isbn10: isbn10 ?? null,
    rawBarcode: rawBarcode.trim(),
    queries: Array.from(new Set(candidates)),
  };
}

/**
 * Generates dynamic secondary web search queries after book cover/title-page OCR.
 */
export function generateSecondaryBookQueries(input: SecondaryBookQueryInput): string[] {
  const title = input.title?.trim() || "";
  const author = input.author?.trim() || "";
  const publisher = input.publisher?.trim() || "";
  const edition = input.edition?.trim() || "";
  const year = input.year?.trim() || "";
  const isbn = input.isbn?.trim() || "";

  const queries: string[] = [];

  if (title && author) queries.push(`"${title}" "${author}"`);
  if (title && publisher) queries.push(`"${title}" "${publisher}"`);
  if (title && edition) queries.push(`"${title}" "${edition}"`);
  if (title && isbn) queries.push(`"${title}" ${isbn}`);
  if (title && author && publisher && year) {
    queries.push(`"${title}" ${author} ${publisher} ${year}`);
  }
  if (isbn && queries.length === 0) {
    queries.push(`ISBN ${isbn}`);
  }
  if (title && queries.length === 0) {
    queries.push(`"${title}" book`);
  }

  return Array.from(new Set(queries)).slice(0, 6);
}
