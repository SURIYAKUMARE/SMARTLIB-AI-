import type { MetadataConflict, MetadataSource, NormalizedBookMetadata } from "@/types";
import { cleanIsbnInput, normalizeIsbn } from "@/services/isbnNormalizer";

export function extractYear(rawDate?: string | null): string | null {
  if (!rawDate) return null;
  const match = rawDate.match(/\b(1[4-9]\d{2}|20\d{2}|21\d{2})\b/);
  return match ? match[1] : null;
}

export function sanitizeCoverUrl(url?: string | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("http://books.google.com/")) {
    return trimmed.replace("http://", "https://");
  }
  if (trimmed.startsWith("http://covers.openlibrary.org/")) {
    return trimmed.replace("http://", "https://");
  }
  return trimmed;
}

export function normalizeTextList(values?: Array<string | null | undefined>): string[] {
  if (!values || values.length === 0) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const val of values) {
    const trimmed = val?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result;
}

/**
 * Checks if a set of candidate ISBN strings returned by an external provider
 * actually contains the exact queried ISBN (after normalizing ISBN-10 <-> ISBN-13).
 * Prevents silently picking a different edition!
 */
export function matchesQueriedIsbn(
  queriedIsbn13: string,
  queriedIsbn10: string | null,
  candidateIsbns: Array<string | null | undefined>
): boolean {
  const cleanTarget13 = cleanIsbnInput(queriedIsbn13);
  const cleanTarget10 = queriedIsbn10 ? cleanIsbnInput(queriedIsbn10) : null;

  for (const candidate of candidateIsbns) {
    if (!candidate) continue;
    const cleaned = cleanIsbnInput(candidate);
    if (!cleaned) continue;
    if (cleaned === cleanTarget13 || (cleanTarget10 && cleaned === cleanTarget10)) {
      return true;
    }
    const normalized = normalizeIsbn(cleaned);
    if (normalized.isValid && normalized.isbn13 === cleanTarget13) {
      return true;
    }
  }

  return false;
}

function comparableString(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Merges two edition-verified metadata records (e.g., Google Books + Open Library).
 * Never fabricates fields; preserves conflicts so librarians can pick the exact value.
 */
export function mergeNormalizedMetadata(
  primary: NormalizedBookMetadata | null,
  secondary: NormalizedBookMetadata | null
): NormalizedBookMetadata | null {
  if (!primary && !secondary) return null;
  if (primary && !secondary) return primary;
  if (!primary && secondary) return secondary;

  const p = primary!;
  const s = secondary!;

  const conflicts: MetadataConflict[] = [];
  const fieldSources: Record<string, MetadataSource | "manual"> = {
    ...s.field_sources,
    ...p.field_sources,
  };

  function pickScalar(
    fieldKey: string,
    label: string,
    pVal: string | null,
    sVal: string | null,
    pSrc: MetadataSource,
    sSrc: MetadataSource
  ): string | null {
    const pClean = pVal?.trim() || null;
    const sClean = sVal?.trim() || null;

    if (pClean && sClean) {
      if (comparableString(pClean) !== comparableString(sClean)) {
        const existingConflict = conflicts.find((c) => c.field === fieldKey);
        if (existingConflict) {
          if (
            !existingConflict.values.some(
              (v) => comparableString(v.value) === comparableString(sClean)
            )
          ) {
            existingConflict.values.push({ source: sSrc, value: sClean });
          }
        } else {
          conflicts.push({
            field: fieldKey,
            label,
            values: [
              { source: pSrc, value: pClean },
              { source: sSrc, value: sClean },
            ],
          });
        }
      }
      fieldSources[fieldKey] = p.field_sources[fieldKey] ?? pSrc;
      return pClean;
    }
    if (pClean) {
      fieldSources[fieldKey] = p.field_sources[fieldKey] ?? pSrc;
      return pClean;
    }
    if (sClean) {
      fieldSources[fieldKey] = s.field_sources[fieldKey] ?? sSrc;
      return sClean;
    }
    return null;
  }

  const title =
    pickScalar("title", "Title", p.title, s.title, p.metadata_source, s.metadata_source) ??
    p.title ??
    s.title;
  const subtitle = pickScalar(
    "subtitle",
    "Sub-Title",
    p.subtitle,
    s.subtitle,
    p.metadata_source,
    s.metadata_source
  );
  const publisherName = pickScalar(
    "publisher_name",
    "Publisher Name",
    p.publisher_name,
    s.publisher_name,
    p.metadata_source,
    s.metadata_source
  );
  const publisherYear = pickScalar(
    "publisher_year",
    "Publisher Year",
    p.publisher_year,
    s.publisher_year,
    p.metadata_source,
    s.metadata_source
  );
  const publisherPlace = pickScalar(
    "publisher_place",
    "Publisher Place",
    p.publisher_place,
    s.publisher_place,
    p.metadata_source,
    s.metadata_source
  );
  const edition = pickScalar(
    "edition",
    "Edition",
    p.edition,
    s.edition,
    p.metadata_source,
    s.metadata_source
  );
  const volume = pickScalar(
    "volume",
    "Volume",
    p.volume,
    s.volume,
    p.metadata_source,
    s.metadata_source
  );

  let pageCount: number | null = p.page_count ?? s.page_count ?? null;
  if (p.page_count && s.page_count && p.page_count !== s.page_count) {
    const pPageSrc = (p.field_sources.page_count as MetadataSource) ?? p.metadata_source;
    const sPageSrc = (s.field_sources.page_count as MetadataSource) ?? s.metadata_source;
    conflicts.push({
      field: "page_count",
      label: "Page",
      values: [
        { source: pPageSrc, value: String(p.page_count) },
        { source: sPageSrc, value: String(s.page_count) },
      ],
    });
    fieldSources.page_count = p.field_sources.page_count ?? p.metadata_source;
    pageCount = p.page_count;
  } else if (p.page_count) {
    fieldSources.page_count = p.field_sources.page_count ?? p.metadata_source;
  } else if (s.page_count) {
    fieldSources.page_count = s.field_sources.page_count ?? s.metadata_source;
  }

  const authors = p.authors.length > 0 ? p.authors : s.authors;
  if (
    p.authors.length > 0 &&
    s.authors.length > 0 &&
    comparableString(p.authors.join(", ")) !== comparableString(s.authors.join(", "))
  ) {
    const pAuthSrc = (p.field_sources.authors as MetadataSource) ?? p.metadata_source;
    const sAuthSrc = (s.field_sources.authors as MetadataSource) ?? s.metadata_source;
    conflicts.push({
      field: "authors",
      label: "Authors",
      values: [
        { source: pAuthSrc, value: p.authors.join(", ") },
        { source: sAuthSrc, value: s.authors.join(", ") },
      ],
    });
  }
  if (authors.length > 0) {
    fieldSources.authors =
      p.authors.length > 0
        ? p.field_sources.authors ?? p.metadata_source
        : s.field_sources.authors ?? s.metadata_source;
  }

  const subjects = normalizeTextList([...p.subjects, ...s.subjects]);
  const keywords = normalizeTextList([...p.keywords, ...s.keywords, ...subjects]);
  if (subjects.length > 0) {
    fieldSources.subjects =
      p.subjects.length > 0
        ? p.field_sources.subjects ?? p.metadata_source
        : s.field_sources.subjects ?? s.metadata_source;
  }
  if (keywords.length > 0) {
    fieldSources.keywords =
      p.keywords.length > 0
        ? p.field_sources.keywords ?? p.metadata_source
        : s.field_sources.keywords ?? s.metadata_source;
  }

  const coverUrl = p.cover_url ?? s.cover_url ?? null;
  if (coverUrl) {
    fieldSources.cover_url = p.cover_url
      ? p.field_sources.cover_url ?? p.metadata_source
      : s.field_sources.cover_url ?? s.metadata_source;
  }

  const mergedLowConf = normalizeTextList([
    ...(p.lowConfidenceFields ?? []),
    ...(s.lowConfidenceFields ?? []),
  ]);
  const editors = normalizeTextList([...(p.editors ?? []), ...(s.editors ?? [])]);
  const translators = normalizeTextList([...(p.translators ?? []), ...(s.translators ?? [])]);

  return {
    isbn_13: p.isbn_13 ?? s.isbn_13,
    isbn_10: p.isbn_10 ?? s.isbn_10,
    title,
    subtitle,
    authors,
    editors: editors.length > 0 ? editors : undefined,
    translators: translators.length > 0 ? translators : undefined,
    page_count: pageCount,
    edition,
    volume,
    series_name: p.series_name ?? s.series_name ?? null,
    publisher_name: publisherName,
    publisher_year: publisherYear,
    reprint_year: p.reprint_year ?? s.reprint_year ?? null,
    publisher_place: publisherPlace,
    subjects,
    keywords,
    description: p.description ?? s.description ?? null,
    language: p.language ?? s.language ?? null,
    cover_url: coverUrl,
    metadata_source: "merged",
    field_sources: fieldSources,
    conflicts: [...(p.conflicts ?? []), ...conflicts],
    lowConfidenceFields: mergedLowConf.length > 0 ? mergedLowConf : undefined,
    extractionVersion: p.extractionVersion ?? s.extractionVersion,
  };
}

/**
 * Merges 1..N edition-verified metadata records in priority order while preserving
 * per-field provenance and flagging any conflicting values.
 */
export function mergeMultipleMetadata(
  candidates: Array<NormalizedBookMetadata | null | undefined>
): NormalizedBookMetadata | null {
  const valid = candidates.filter((c): c is NormalizedBookMetadata => Boolean(c));
  if (valid.length === 0) return null;
  if (valid.length === 1) return valid[0];

  let acc = valid[0];
  for (let i = 1; i < valid.length; i++) {
    acc = mergeNormalizedMetadata(acc, valid[i])!;
  }

  // Deduplicate conflicts per field
  const dedupedConflicts: MetadataConflict[] = [];
  const seenFields = new Map<string, MetadataConflict>();
  for (const conflict of acc.conflicts) {
    const existing = seenFields.get(conflict.field);
    if (!existing) {
      const cloned: MetadataConflict = {
        field: conflict.field,
        label: conflict.label,
        values: [...conflict.values],
      };
      seenFields.set(conflict.field, cloned);
      dedupedConflicts.push(cloned);
    } else {
      for (const item of conflict.values) {
        if (
          !existing.values.some(
            (v) => comparableString(v.value) === comparableString(item.value)
          )
        ) {
          existing.values.push(item);
        }
      }
    }
  }

  return {
    ...acc,
    conflicts: dedupedConflicts,
  };
}
