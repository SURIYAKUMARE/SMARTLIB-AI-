import type { SupabaseClient } from "@supabase/supabase-js";
import type { MetadataCorrectionRecord, NormalizedBookMetadata } from "@/types";
import { METADATA_EXTRACTION_VERSION } from "@/lib/metadata/fieldGuards";
import { clearMemoryIsbnCache } from "@/services/bookCacheService";
import { normalizeIsbn } from "@/services/isbnNormalizer";

export interface CorrectionDiffInput {
  field: string;
  previousValue: string | null | undefined;
  correctedValue: string | null | undefined;
  previousSource?: string | null;
}

/**
 * Computes field-level changes made by a librarian compared to the AI/lookup baseline.
 */
export function computeCorrectionDiffs(
  baseline: {
    title?: string | null;
    subtitle?: string | null;
    authors?: string[];
    publisher_name?: string | null;
    publisher_year?: string | null;
    publisher_place?: string | null;
    edition?: string | null;
    volume?: string | null;
    page_count?: number | string | null;
    isbn_13?: string | null;
    subjects?: string[];
    keywords?: string[];
  },
  updated: {
    title?: string | null;
    subtitle?: string | null;
    authors?: string[];
    publisher_name?: string | null;
    publisher_year?: string | null;
    publisher_place?: string | null;
    edition?: string | null;
    volume?: string | null;
    page_count?: number | string | null;
    isbn_13?: string | null;
    subjects?: string[];
    keywords?: string[];
  },
  previousSource?: string | null
): CorrectionDiffInput[] {
  const diffs: CorrectionDiffInput[] = [];
  const norm = (v: unknown) => String(v ?? "").trim();

  const scalarPairs: Array<[string, unknown, unknown]> = [
    ["title", baseline.title, updated.title],
    ["subtitle", baseline.subtitle, updated.subtitle],
    ["authors", (baseline.authors ?? []).join(", "), (updated.authors ?? []).join(", ")],
    ["publisher_name", baseline.publisher_name, updated.publisher_name],
    ["publisher_year", baseline.publisher_year, updated.publisher_year],
    ["publisher_place", baseline.publisher_place, updated.publisher_place],
    ["edition", baseline.edition, updated.edition],
    ["volume", baseline.volume, updated.volume],
    ["page_count", baseline.page_count, updated.page_count],
    ["isbn_13", baseline.isbn_13, updated.isbn_13],
    ["subjects", (baseline.subjects ?? []).join(", "), (updated.subjects ?? []).join(", ")],
    ["keywords", (baseline.keywords ?? []).join(", "), (updated.keywords ?? []).join(", ")],
  ];

  for (const [field, prevVal, nextVal] of scalarPairs) {
    const p = norm(prevVal);
    const n = norm(nextVal);
    if (p !== n && n !== "") {
      diffs.push({
        field,
        previousValue: p || null,
        correctedValue: n,
        previousSource: previousSource ?? null,
      });
    }
  }

  return diffs;
}

/**
 * Records verified librarian corrections in `metadata_corrections`, updates `books`
 * extraction version & fields, and invalidates stale `isbn_cache` / in-memory cache
 * so wrong cached AI outputs are never reused. (Does NOT claim to retrain underlying AI models.)
 */
export async function savePermanentCorrectionMemory(options: {
  supabase?: SupabaseClient | null;
  bookId?: string | null;
  bookCopyId?: string | null;
  isbn13?: string | null;
  edition?: string | null;
  rawBarcode?: string | null;
  corrections: CorrectionDiffInput[];
  actorId?: string | null;
}): Promise<{ recordedCount: number; error?: string }> {
  const { supabase, corrections } = options;
  const cleanIsbn = options.isbn13 ? normalizeIsbn(options.isbn13).isbn13 ?? options.isbn13.trim() : null;

  if (cleanIsbn) {
    clearMemoryIsbnCache(cleanIsbn);
  }
  if (!supabase) {
    return { recordedCount: 0 };
  }

  // Always purge stale ISBN cache row whenever a correction is saved
  if (cleanIsbn) {
    try {
      await supabase.from("isbn_cache").delete().eq("isbn_13", cleanIsbn);
    } catch {
      // Safe no-op in mocked or minimal schemas
    }
  }

  if (options.bookId) {
    // Non-fatal attempt to stamp current extraction version (safe if migration 008 not applied yet)
    try {
      const booksTable = supabase.from("books");
      if (typeof booksTable?.update === "function") {
        await booksTable
          .update({ metadata_extraction_version: METADATA_EXTRACTION_VERSION })
          .eq("id", options.bookId);
      }
    } catch {
      // Safe no-op in mocked or minimal schemas
    }
  }

  if (corrections.length === 0) {
    return { recordedCount: 0 };
  }

  const rows: MetadataCorrectionRecord[] = corrections.map((c) => ({
    book_id: options.bookId ?? null,
    book_copy_id: options.bookCopyId ?? null,
    isbn_13: cleanIsbn,
    edition: options.edition?.trim() || null,
    raw_barcode: options.rawBarcode?.trim() || null,
    field_name: c.field,
    previous_value: c.previousValue ?? null,
    corrected_value: c.correctedValue ?? null,
    previous_source: c.previousSource ?? null,
    extraction_version: METADATA_EXTRACTION_VERSION,
    corrected_by: options.actorId ?? null,
  }));

  try {
    const { error } = await supabase.from("metadata_corrections").insert(rows);
    if (error) {
      return { recordedCount: 0, error: error.message };
    }
    return { recordedCount: rows.length };
  } catch (err) {
    return {
      recordedCount: 0,
      error: err instanceof Error ? err.message : "Failed to save correction memory",
    };
  }
}

/**
 * Reads librarian-verified corrections for a given ISBN/edition or raw barcode and applies
 * them on top of lookup metadata so future scans of the same edition reuse verified values.
 */
export async function applyPermanentCorrectionMemory(options: {
  metadata: NormalizedBookMetadata;
  isbn13?: string | null;
  edition?: string | null;
  rawBarcode?: string | null;
  supabase?: SupabaseClient | null;
}): Promise<{ metadata: NormalizedBookMetadata; appliedFields: string[] }> {
  const { metadata, supabase } = options;
  if (!supabase) return { metadata, appliedFields: [] };

  const cleanIsbn = options.isbn13
    ? normalizeIsbn(options.isbn13).isbn13 ?? options.isbn13.trim()
    : metadata.isbn_13;
  const rawBarcode = options.rawBarcode?.trim() || null;

  if (!cleanIsbn && !rawBarcode) {
    return { metadata, appliedFields: [] };
  }

  try {
    let query = supabase
      .from("metadata_corrections")
      .select("field_name, corrected_value, edition, isbn_13, raw_barcode, created_at")
      .order("created_at", { ascending: true })
      .limit(50);

    if (cleanIsbn && rawBarcode) {
      query = query.or(`isbn_13.eq.${cleanIsbn},raw_barcode.eq.${rawBarcode}`);
    } else if (cleanIsbn) {
      query = query.eq("isbn_13", cleanIsbn);
    } else if (rawBarcode) {
      query = query.eq("raw_barcode", rawBarcode);
    }

    const { data, error } = await query;
    if (error || !data || data.length === 0) {
      return { metadata, appliedFields: [] };
    }

    const targetEdition = (options.edition ?? metadata.edition ?? "").trim().toLowerCase();
    const updated: NormalizedBookMetadata = {
      ...metadata,
      authors: [...(metadata.authors ?? [])],
      subjects: [...(metadata.subjects ?? [])],
      keywords: [...(metadata.keywords ?? [])],
      field_sources: { ...(metadata.field_sources ?? {}) },
      fieldProvenance: { ...(metadata.fieldProvenance ?? {}) },
    };
    const appliedFields: string[] = [];

    for (const row of data as Array<{
      field_name: string;
      corrected_value: string | null;
      edition: string | null;
      raw_barcode: string | null;
      created_at: string;
    }>) {
      const val = row.corrected_value?.trim();
      if (!val) continue;

      // Associate corrections strictly with same edition when both editions are known
      const rowEd = (row.edition ?? "").trim().toLowerCase();
      if (targetEdition && rowEd && targetEdition !== rowEd) {
        continue;
      }

      switch (row.field_name) {
        case "title":
          updated.title = val;
          break;
        case "subtitle":
          updated.subtitle = val;
          break;
        case "authors":
          updated.authors = val
            .split(",")
            .map((a) => a.trim())
            .filter(Boolean);
          break;
        case "publisher_name":
          updated.publisher_name = val;
          break;
        case "publisher_year":
          updated.publisher_year = val;
          break;
        case "publisher_place":
          updated.publisher_place = val;
          break;
        case "edition":
          updated.edition = val;
          break;
        case "volume":
          updated.volume = val;
          break;
        case "page_count": {
          const p = Number(val);
          if (Number.isInteger(p) && p > 0) updated.page_count = p;
          break;
        }
        case "subjects":
          updated.subjects = val
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          break;
        case "keywords":
          updated.keywords = val
            .split(",")
            .map((k) => k.trim())
            .filter(Boolean);
          break;
        default:
          continue;
      }

      updated.field_sources[row.field_name] = "local_db";
      updated.fieldProvenance![row.field_name] = {
        value: val,
        sourceProvider: "local_db",
        evidence: "Verified librarian correction memory for this ISBN/edition",
        evidenceType: "librarian_correction",
        verificationStatus: "verified",
        verificationLabel: "Verified",
        conflictStatus: "resolved",
        retrievedAt: row.created_at,
      };
      if (!appliedFields.includes(row.field_name)) {
        appliedFields.push(row.field_name);
      }
    }

    if (appliedFields.length > 0) {
      updated.extractionVersion = METADATA_EXTRACTION_VERSION;
    }
    return { metadata: updated, appliedFields };
  } catch {
    return { metadata, appliedFields: [] };
  }
}
