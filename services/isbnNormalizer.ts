export interface NormalizedIsbnResult {
  isValid: boolean;
  isbn13: string | null;
  isbn10: string | null;
  format: "ISBN-13" | "ISBN-10" | null;
  error?: string;
}

/**
 * Removes surrounding whitespace and ISBN separator hyphens while preserving digits and trailing X.
 */
export function cleanIsbnInput(raw: string): string {
  return raw
    .trim()
    .replace(/^isbn(?:-?(?:10|13))?[:\s]*/i, "")
    .replace(/[\s-]+/g, "")
    .toUpperCase();
}

export function computeIsbn10CheckDigit(firstNineDigits: string): string | null {
  if (!/^\d{9}$/.test(firstNineDigits)) return null;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(firstNineDigits[i]) * (10 - i);
  }
  const remainder = (11 - (sum % 11)) % 11;
  return remainder === 10 ? "X" : String(remainder);
}

export function computeIsbn13CheckDigit(firstTwelveDigits: string): string | null {
  if (!/^\d{12}$/.test(firstTwelveDigits)) return null;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(firstTwelveDigits[i]) * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  return String(check);
}

export function isValidIsbn10(raw: string): boolean {
  const cleaned = cleanIsbnInput(raw);
  if (!/^\d{9}[\dX]$/.test(cleaned)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const ch = cleaned[i];
    const value = ch === "X" ? 10 : Number(ch);
    sum += value * (10 - i);
  }
  return sum % 11 === 0;
}

export function isValidIsbn13(raw: string): boolean {
  const cleaned = cleanIsbnInput(raw);
  if (!/^(978|979)\d{10}$/.test(cleaned)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i++) {
    sum += Number(cleaned[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return sum % 10 === 0;
}

export function isbn10ToIsbn13(raw: string): string | null {
  const cleaned = cleanIsbnInput(raw);
  if (!isValidIsbn10(cleaned)) return null;
  const body = `978${cleaned.slice(0, 9)}`;
  const check = computeIsbn13CheckDigit(body);
  return check ? `${body}${check}` : null;
}

export function isbn13ToIsbn10(raw: string): string | null {
  const cleaned = cleanIsbnInput(raw);
  if (!isValidIsbn13(cleaned)) return null;
  if (!cleaned.startsWith("978")) return null; // 979 ISBNs have no ISBN-10 equivalent
  const body = cleaned.slice(3, 12);
  const check = computeIsbn10CheckDigit(body);
  return check ? `${body}${check}` : null;
}

export function normalizeIsbn(raw: string): NormalizedIsbnResult {
  const cleaned = cleanIsbnInput(raw);
  if (!cleaned) {
    return {
      isValid: false,
      isbn13: null,
      isbn10: null,
      format: null,
      error: "Empty ISBN input",
    };
  }

  if (cleaned.length === 13) {
    if (!/^(978|979)\d{10}$/.test(cleaned)) {
      return {
        isValid: false,
        isbn13: null,
        isbn10: null,
        format: null,
        error: "ISBN-13 must be 13 digits starting with 978 or 979",
      };
    }
    if (!isValidIsbn13(cleaned)) {
      return {
        isValid: false,
        isbn13: null,
        isbn10: null,
        format: null,
        error: "Invalid ISBN-13 checksum",
      };
    }
    return {
      isValid: true,
      isbn13: cleaned,
      isbn10: isbn13ToIsbn10(cleaned),
      format: "ISBN-13",
    };
  }

  if (cleaned.length === 10) {
    if (!/^\d{9}[\dX]$/.test(cleaned)) {
      return {
        isValid: false,
        isbn13: null,
        isbn10: null,
        format: null,
        error: "ISBN-10 must be 9 digits followed by a digit or X",
      };
    }
    if (!isValidIsbn10(cleaned)) {
      return {
        isValid: false,
        isbn13: null,
        isbn10: null,
        format: null,
        error: "Invalid ISBN-10 checksum",
      };
    }
    return {
      isValid: true,
      isbn13: isbn10ToIsbn13(cleaned),
      isbn10: cleaned,
      format: "ISBN-10",
    };
  }

  return {
    isValid: false,
    isbn13: null,
    isbn10: null,
    format: null,
    error: `Expected 10 or 13 characters for ISBN, received ${cleaned.length}`,
  };
}
