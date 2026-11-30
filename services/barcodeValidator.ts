import type { BarcodeFormat } from "@/types";
import { cleanIsbnInput, normalizeIsbn } from "@/services/isbnNormalizer";

export interface BarcodeValidationResult {
  isValid: boolean;
  checksumFailed?: boolean;
  rawBarcode: string;
  normalizedBarcode: string;
  format: BarcodeFormat;
  isIsbn: boolean;
  isbn13: string | null;
  isbn10: string | null;
  containsUrl: boolean;
  reason?: string;
}

function isValidMod10Gtin(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  const body = digits.slice(0, -1);
  const expectedCheck = Number(digits[digits.length - 1]);
  let sum = 0;
  // Standard GS1 weight from right-to-left on body: odd positions * 3, even positions * 1
  for (let i = body.length - 1, pos = 1; i >= 0; i--, pos++) {
    sum += Number(body[i]) * (pos % 2 === 1 ? 3 : 1);
  }
  const computedCheck = (10 - (sum % 10)) % 10;
  return computedCheck === expectedCheck;
}

export function mapZxingFormatName(zxingFormatName?: string | null): BarcodeFormat | undefined {
  if (!zxingFormatName) return undefined;
  const upper = zxingFormatName.toUpperCase().replace(/_/g, "-");
  if (upper.includes("EAN-13") || upper === "EAN13") return "EAN-13";
  if (upper.includes("EAN-8") || upper === "EAN8") return "EAN-8";
  if (upper.includes("UPC-A") || upper === "UPCA") return "UPC-A";
  if (upper.includes("CODE-128") || upper === "CODE128") return "CODE-128";
  if (upper.includes("CODE-39") || upper === "CODE39") return "CODE-39";
  if (upper.includes("QR")) return "QR-CODE";
  return undefined;
}

/**
 * Validates and classifies scanned or manually entered barcodes.
 * Preserves leading zeros, checks ISBN-10/ISBN-13 checksums, detects non-ISBN barcodes,
 * and never auto-opens or trusts URLs inside QR codes.
 */
export function validateBarcode(
  rawInput: string,
  hintedFormat?: BarcodeFormat | string | null
): BarcodeValidationResult {
  const rawTrimmed = rawInput.trim();
  const normalizedWhitespace = rawTrimmed.replace(/[\r\n\t]+/g, "").trim();

  if (!normalizedWhitespace) {
    return {
      isValid: false,
      rawBarcode: rawInput,
      normalizedBarcode: "",
      format: "UNKNOWN",
      isIsbn: false,
      isbn13: null,
      isbn10: null,
      containsUrl: false,
      reason: "Barcode value is empty.",
    };
  }

  const containsUrl = /^(https?:\/\/|www\.)/i.test(normalizedWhitespace);
  const mappedHint =
    typeof hintedFormat === "string"
      ? mapZxingFormatName(hintedFormat) ?? (hintedFormat as BarcodeFormat)
      : hintedFormat ?? undefined;

  // Never treat arbitrary URLs or QR codes containing URLs as ISBNs
  if (containsUrl || mappedHint === "QR-CODE") {
    // Only if QR code is explicitly NOT a URL and happens to be a valid ISBN string
    if (!containsUrl) {
      const isbnCheck = normalizeIsbn(normalizedWhitespace);
      if (isbnCheck.isValid && isbnCheck.isbn13) {
        return {
          isValid: true,
          rawBarcode: rawTrimmed,
          normalizedBarcode: isbnCheck.isbn13,
          format: isbnCheck.format ?? "ISBN-13",
          isIsbn: true,
          isbn13: isbnCheck.isbn13,
          isbn10: isbnCheck.isbn10,
          containsUrl: false,
        };
      }
    }

    return {
      isValid: true,
      rawBarcode: rawTrimmed,
      normalizedBarcode: normalizedWhitespace,
      format: "QR-CODE",
      isIsbn: false,
      isbn13: null,
      isbn10: null,
      containsUrl,
      reason: containsUrl
        ? "QR code contains a URL. External URLs are never opened automatically; search local barcode mappings or link manually."
        : "QR code is not an ISBN. Searching local barcode mappings.",
    };
  }

  // Strip hyphens/spaces for numeric/ISBN check while preserving original digits for non-ISBN barcodes
  const isbnCandidate = cleanIsbnInput(normalizedWhitespace);

  // Check ISBN-13 (978 or 979 prefix)
  if (/^(978|979)\d{10}$/.test(isbnCandidate)) {
    const isbnResult = normalizeIsbn(isbnCandidate);
    if (isbnResult.isValid && isbnResult.isbn13) {
      return {
        isValid: true,
        rawBarcode: rawTrimmed,
        normalizedBarcode: isbnResult.isbn13,
        format: "ISBN-13",
        isIsbn: true,
        isbn13: isbnResult.isbn13,
        isbn10: isbnResult.isbn10,
        containsUrl: false,
      };
    }
    return {
      isValid: false,
      checksumFailed: true,
      rawBarcode: rawTrimmed,
      normalizedBarcode: rawTrimmed,
      format: "ISBN-13",
      isIsbn: false,
      isbn13: null,
      isbn10: null,
      containsUrl: false,
      reason:
        isbnResult.error ??
        "Invalid ISBN-13 checksum. Original barcode preserved — verify digits or link manually.",
    };
  }

  // Check ISBN-10 (either 10 chars or hyphenated ISBN-10)
  if (/^\d{9}[\dX]$/.test(isbnCandidate)) {
    const isbnResult = normalizeIsbn(isbnCandidate);
    if (isbnResult.isValid && isbnResult.isbn13) {
      return {
        isValid: true,
        rawBarcode: rawTrimmed,
        normalizedBarcode: isbnResult.isbn13,
        format: "ISBN-10",
        isIsbn: true,
        isbn13: isbnResult.isbn13,
        isbn10: isbnResult.isbn10,
        containsUrl: false,
      };
    }
    return {
      isValid: false,
      checksumFailed: true,
      rawBarcode: rawTrimmed,
      normalizedBarcode: rawTrimmed,
      format: "ISBN-10",
      isIsbn: false,
      isbn13: null,
      isbn10: null,
      containsUrl: false,
      reason:
        isbnResult.error ??
        "Invalid ISBN-10 checksum. Original barcode preserved — verify digits or link manually.",
    };
  }

  // Check non-ISBN EAN-13 (13 digits not starting with 978/979)
  if (/^\d{13}$/.test(normalizedWhitespace)) {
    const valid = isValidMod10Gtin(normalizedWhitespace);
    return {
      isValid: valid,
      rawBarcode: rawTrimmed,
      normalizedBarcode: normalizedWhitespace,
      format: "EAN-13",
      isIsbn: false,
      isbn13: null,
      isbn10: null,
      containsUrl: false,
      reason: valid
        ? "Valid non-ISBN EAN-13 barcode. Search local barcode mappings or link manually."
        : "Invalid EAN-13 checksum.",
    };
  }

  // Check UPC-A (12 digits)
  if (/^\d{12}$/.test(normalizedWhitespace)) {
    const valid = isValidMod10Gtin(normalizedWhitespace);
    return {
      isValid: valid,
      rawBarcode: rawTrimmed,
      normalizedBarcode: normalizedWhitespace,
      format: "UPC-A",
      isIsbn: false,
      isbn13: null,
      isbn10: null,
      containsUrl: false,
      reason: valid
        ? "UPC-A barcode detected (not an ISBN). Search local barcode mappings or link manually."
        : "Invalid UPC-A checksum.",
    };
  }

  // Check EAN-8 (8 digits)
  if (/^\d{8}$/.test(normalizedWhitespace)) {
    const valid = isValidMod10Gtin(normalizedWhitespace);
    return {
      isValid: valid,
      rawBarcode: rawTrimmed,
      normalizedBarcode: normalizedWhitespace,
      format: "EAN-8",
      isIsbn: false,
      isbn13: null,
      isbn10: null,
      containsUrl: false,
      reason: valid
        ? "EAN-8 barcode detected (not an ISBN). Search local barcode mappings or link manually."
        : "Invalid EAN-8 checksum.",
    };
  }

  // Check Code 39 / Code 128 alphanumeric library/asset barcodes
  if (mappedHint === "CODE-39" || /^[A-Z0-9\-. $/+%]+$/.test(normalizedWhitespace)) {
    const format: BarcodeFormat =
      mappedHint === "CODE-39"
        ? "CODE-39"
        : mappedHint === "CODE-128"
          ? "CODE-128"
          : /^[A-Z0-9\-. $/+%]+$/.test(normalizedWhitespace) && normalizedWhitespace.length <= 24
            ? "CODE-39"
            : "CODE-128";
    return {
      isValid: true,
      rawBarcode: rawTrimmed,
      normalizedBarcode: normalizedWhitespace,
      format,
      isIsbn: false,
      isbn13: null,
      isbn10: null,
      containsUrl: false,
      reason: `${format} non-ISBN barcode detected. Searching local barcode mappings.`,
    };
  }

  if (/^[\x20-\x7E]{2,128}$/.test(normalizedWhitespace)) {
    return {
      isValid: true,
      rawBarcode: rawTrimmed,
      normalizedBarcode: normalizedWhitespace,
      format: mappedHint ?? "CODE-128",
      isIsbn: false,
      isbn13: null,
      isbn10: null,
      containsUrl: false,
      reason: "Non-ISBN barcode detected. Searching local barcode mappings.",
    };
  }

  return {
    isValid: false,
    rawBarcode: rawTrimmed,
    normalizedBarcode: normalizedWhitespace,
    format: "UNKNOWN",
    isIsbn: false,
    isbn13: null,
    isbn10: null,
    containsUrl: false,
    reason: "Unsupported or unrecognized barcode format.",
  };
}
