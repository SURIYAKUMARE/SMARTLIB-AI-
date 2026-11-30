export {
  cleanIsbnInput,
  computeIsbn10CheckDigit,
  computeIsbn13CheckDigit,
  isValidIsbn10,
  isValidIsbn13,
  isbn10ToIsbn13,
  isbn13ToIsbn10,
  normalizeIsbn,
  type NormalizedIsbnResult,
} from "@/services/isbnNormalizer";
export { validateBarcode, type BarcodeValidationResult } from "@/services/barcodeValidator";

import { normalizeIsbn } from "@/services/isbnNormalizer";
import { validateBarcode, type BarcodeValidationResult } from "@/services/barcodeValidator";

export interface ScannedBarcodeInspection {
  rawBarcode: string;
  validation: BarcodeValidationResult;
  isbn13: string | null;
  isbn10: string | null;
  checksumValid: boolean;
  preservesRawOnError: boolean;
}

/**
 * Inspects a scanned physical barcode while preserving the original raw value
 * verbatim (never mutating invalid-checksum digits into a silent correction).
 */
export function inspectScannedBarcode(
  rawBarcode: string,
  hintedFormat?: string | null
): ScannedBarcodeInspection {
  const trimmed = rawBarcode.trim();
  const validation = validateBarcode(trimmed, hintedFormat);
  const norm = validation.isIsbn ? normalizeIsbn(validation.normalizedBarcode) : null;

  return {
    rawBarcode: trimmed,
    validation,
    isbn13: norm?.isValid ? norm.isbn13 : validation.isbn13,
    isbn10: norm?.isValid ? norm.isbn10 : validation.isbn10,
    checksumValid: validation.isValid && !validation.checksumFailed,
    preservesRawOnError: Boolean(validation.checksumFailed || !validation.isValid),
  };
}
