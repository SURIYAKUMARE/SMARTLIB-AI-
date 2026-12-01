export {
  parseOcrBookPages,
  ocrExtractionToNormalizedMetadata,
  formatOcrLayoutHint,
  type OcrPageInput,
} from "@/services/bookOcrParser";

import type { OcrExtractionResult, OcrPageType } from "@/types";
import { parseOcrBookPages, type OcrPageInput } from "@/services/bookOcrParser";

export interface ObservedVsInferredOcrSummary {
  observedRawLines: Array<{ pageType: OcrPageType; line: string }>;
  structuredFields: OcrExtractionResult;
  uncertainFields: string[];
}

/**
 * Separates raw visible OCR text observed on each book page from inferred structured
 * bibliographic mappings and flags uncertain fields requiring manual librarian verification.
 */
export function extractStructuredOcrSummary(
  pages: OcrPageInput[]
): ObservedVsInferredOcrSummary {
  const structuredFields = parseOcrBookPages(pages);
  const observedRawLines: Array<{ pageType: OcrPageType; line: string }> = [];

  for (const p of pages) {
    const lines = p.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const line of lines.slice(0, 30)) {
      observedRawLines.push({ pageType: p.pageType, line });
    }
  }

  const uncertainFields = new Set<string>(structuredFields.lowConfidenceFields);
  if (structuredFields.detectedMrp && !structuredFields.invoicePrice) {
    uncertainFields.add("price");
  }

  return {
    observedRawLines,
    structuredFields,
    uncertainFields: Array.from(uncertainFields),
  };
}
