import type {
  FieldProvenance,
  MetadataConflict,
  MetadataSource,
  NormalizedBookMetadata,
  SourceReference,
} from "@/types";
import { mergeMultipleMetadata } from "@/lib/metadata/normalize";

export interface ProvenanceCandidate {
  metadata: NormalizedBookMetadata;
  sourceUrl?: string;
  imageReference?: string;
  evidence?: string;
  retrievedAt?: string;
  isVerifiedSource?: boolean;
}

const SOURCE_PRIORITY: Record<MetadataSource, number> = {
  local_db: 100,
  manual: 99,
  excel_import: 95,
  library_of_congress: 92,
  worldcat: 91,
  inflibnet_indcat: 90,
  indian_isbn_agency: 90,
  publisher_site: 89,
  university_library: 88,
  open_library: 87,
  isbndb: 85,
  crossref: 84,
  internet_archive: 82,
  google_books: 81,
  isbn_cache: 80,
  gemini_vision: 78,
  openai_vision: 77,
  ocr_merged: 75,
  ocr: 68,
  gemini_research: 64,
  openai_research: 62,
  google_search: 60,
  merged: 50,
};

function priorityScore(src: MetadataSource): number {
  return SOURCE_PRIORITY[src] ?? 40;
}

function toDisplaySourceRefs(candidates: ProvenanceCandidate[]): SourceReference[] {
  const seen = new Set<string>();
  const refs: SourceReference[] = [];
  for (const c of candidates) {
    const key = `${c.metadata.metadata_source}:${c.sourceUrl ?? c.imageReference ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({
      provider: c.metadata.metadata_source,
      label: c.metadata.metadata_source,
      url: c.sourceUrl,
      title: c.metadata.title,
      snippet: c.evidence,
      retrievedAt: c.retrievedAt ?? new Date().toISOString(),
    });
  }
  return refs;
}

import {
  classifyEvidenceType,
  hasAuthoritativeOrPhysicalBacking,
} from "@/services/metadataVerifier";

function buildFieldEntry(
  value: string,
  candidate: ProvenanceCandidate,
  hasConflict: boolean,
  allSupporting: Array<{ source: MetadataSource; sourceUrl?: string }>
): FieldProvenance {
  const src = candidate.metadata.metadata_source;
  const isOcr =
    src === "ocr" || src === "ocr_merged" || src === "gemini_vision" || src === "openai_vision";
  const isAiResearch = src === "gemini_research" || src === "openai_research";
  const backed = hasAuthoritativeOrPhysicalBacking(allSupporting);
  const evidenceType =
    isAiResearch && !backed
      ? "ai_consensus_unverified"
      : classifyEvidenceType(src, candidate.sourceUrl);

  const verificationStatus =
    isAiResearch && !backed
      ? "needs_review"
      : candidate.isVerifiedSource
        ? "verified"
        : isOcr
          ? "ocr_extracted"
          : candidate.sourceUrl
            ? "evidence_backed"
            : "needs_review";

  const verificationLabel =
    verificationStatus === "verified"
      ? "Verified"
      : verificationStatus === "ocr_extracted"
        ? "Extracted from image"
        : verificationStatus === "evidence_backed"
          ? "Online match"
          : "Needs review";

  return {
    value,
    originalOcrText: isOcr ? value : undefined,
    sourceProvider: src,
    sourceUrl: candidate.sourceUrl,
    imageReference: candidate.imageReference,
    evidence: candidate.evidence,
    evidenceType,
    verificationStatus,
    verificationLabel,
    conflictStatus: hasConflict ? "conflicting" : "none",
    retrievedAt: candidate.retrievedAt ?? new Date().toISOString(),
  };
}

/**
 * Unified Book Discovery aggregation across local catalogue, APIs, web search, AI research,
 * and book photo OCR/Vision while preserving full per-field provenance and conflicts.
 */
export function aggregateDiscoveryMetadata(
  candidates: ProvenanceCandidate[]
): {
  metadata: NormalizedBookMetadata | null;
  fieldProvenance: Record<string, FieldProvenance>;
  sourceReferences: SourceReference[];
} {
  const valid = candidates
    .filter((c) => c.metadata && (c.metadata.title?.trim() || c.metadata.isbn_13))
    .sort(
      (a, b) =>
        priorityScore(b.metadata.metadata_source) - priorityScore(a.metadata.metadata_source)
    );

  if (valid.length === 0) {
    return { metadata: null, fieldProvenance: {}, sourceReferences: [] };
  }

  const merged = mergeMultipleMetadata(valid.map((v) => v.metadata));
  if (!merged) {
    return { metadata: null, fieldProvenance: {}, sourceReferences: [] };
  }

  const conflictFields = new Set<string>(
    (merged.conflicts ?? []).map((c: MetadataConflict) => c.field)
  );
  const bySource = new Map<MetadataSource, ProvenanceCandidate>();
  for (const c of valid) {
    if (!bySource.has(c.metadata.metadata_source)) {
      bySource.set(c.metadata.metadata_source, c);
    }
  }

  const allSupporting = valid.map((v) => ({
    source: v.metadata.metadata_source,
    sourceUrl: v.sourceUrl,
  }));

  const fieldProvenance: Record<string, FieldProvenance> = {};
  const assignProv = (fieldKey: string, val?: string | number | null) => {
    if (val === undefined || val === null || String(val).trim() === "") return;
    const src = (merged.field_sources[fieldKey] as MetadataSource) ?? merged.metadata_source;
    const cand = bySource.get(src) ?? valid[0];
    fieldProvenance[fieldKey] = buildFieldEntry(
      String(val),
      cand,
      conflictFields.has(fieldKey),
      allSupporting
    );
  };

  assignProv("title", merged.title);
  assignProv("subtitle", merged.subtitle);
  assignProv("authors", merged.authors?.join(", "));
  assignProv("publisher_name", merged.publisher_name);
  assignProv("publisher_year", merged.publisher_year);
  assignProv("publisher_place", merged.publisher_place);
  assignProv("edition", merged.edition);
  assignProv("volume", merged.volume);
  assignProv("page_count", merged.page_count);
  assignProv("isbn_13", merged.isbn_13);
  assignProv("subjects", merged.subjects?.[0]);
  assignProv("keywords", merged.keywords?.join(", "));

  const sourceReferences = toDisplaySourceRefs(valid);
  merged.fieldProvenance = fieldProvenance;
  merged.sourceUrls = sourceReferences;

  return {
    metadata: merged,
    fieldProvenance,
    sourceReferences,
  };
}
