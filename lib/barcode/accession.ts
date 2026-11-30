export interface AccessionValidationResult {
  valid: boolean;
  value: string;
  error?: string;
}

const ACCESSION_REGEX = /^[A-Za-z0-9][A-Za-z0-9\-_/.]{0,63}$/;

/**
 * Validates library Accession Number while preserving leading zeros and alphanumeric prefixes.
 */
export function validateAccessionNumber(raw: string): AccessionValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      valid: false,
      value: "",
      error: "Accession Number is required before scanning.",
    };
  }

  if (trimmed.length > 64) {
    return {
      valid: false,
      value: trimmed,
      error: "Accession Number must be 64 characters or fewer.",
    };
  }

  if (!ACCESSION_REGEX.test(trimmed)) {
    return {
      valid: false,
      value: trimmed,
      error: "Use letters, numbers, or - _ / . (must start with a letter or digit).",
    };
  }

  return {
    valid: true,
    value: trimmed,
  };
}

/**
 * Increments an Accession Number while preserving leading zeros and alphanumeric prefixes.
 * Examples:
 * - "1001" -> "1002"
 * - "000125" -> "000126"
 * - "LIB-2026-009" -> "LIB-2026-010"
 * - "LIB-2026-999" -> "LIB-2026-1000"
 */
export function incrementAccessionNumber(current: string, fallbackPrefix = ""): string {
  const trimmed = current.trim();
  if (!trimmed) {
    return fallbackPrefix ? `${fallbackPrefix}001` : "1";
  }

  const match = trimmed.match(/^(.*?)(\d+)$/);
  if (!match) {
    return `${trimmed}-1`;
  }

  const [, prefix, digits] = match;
  const nextNumber = BigInt(digits) + BigInt(1);
  const nextDigits = nextNumber.toString().padStart(digits.length, "0");
  return `${prefix}${nextDigits}`;
}
