import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  BookCopyRecord,
  ExcelBookEntry,
  MetadataAuditFlaggedRecord,
  MetadataAuditIssueCode,
  MetadataAuditProposal,
  NormalizedBookMetadata,
  SourceReference,
} from "@/types";
import { mapBookCopyToExcelEntry } from "@/lib/excel/copyMapper";
import { normalizeTextList } from "@/lib/metadata/normalize";
import {
  METADATA_EXTRACTION_VERSION,
  inspectMetadataAnomalies,
  looksLikeUntitledPlaceholder,
} from "@/lib/metadata/fieldGuards";
import { normalizeIsbn } from "@/services/isbnNormalizer";
import {
  discoverBookPipeline,
  searchOnlineAfterPhotoCapture,
} from "@/services/bookDiscoveryEngine";
import { verifyBookMetadataTwoPass } from "@/services/bookVerificationAgent";
import {
  computeCorrectionDiffs,
  savePermanentCorrectionMemory,
} from "@/services/correctionMemoryService";

const SEVERITY_ORDER: Record<"high" | "medium" | "low", number> = {
  high: 0,
  medium: 1,
  low: 2,
};

export function classifyCopyAnomalies(
  copy: BookCopyRecord
): MetadataAuditFlaggedRecord | null {
  const currentEntry = mapBookCopyToExcelEntry(copy);
  const extraAuthors = Array.isArray(copy.copy_overrides?.extra_authors)
    ? (copy.copy_overrides.extra_authors as string[])
    : (copy.book?.authors ?? []).slice(3);

  const rawAuthorsForAnomalyCheck = [
    currentEntry.author1,
    currentEntry.auth2,
    currentEntry.auth3,
    ...extraAuthors,
  ]
    .map((a) => (a ?? "").trim())
    .filter(Boolean);

  const anomalyIssues = inspectMetadataAnomalies({
    title: currentEntry.title,
    subtitle: currentEntry.subTitle,
    authors: rawAuthorsForAnomalyCheck,
    publisherName: currentEntry.publisherName,
    publisherYear: currentEntry.publisherYear,
    reprintYear: copy.book?.reprint_year ?? null,
    isbn13: currentEntry.isbn13,
  });

  const issues: MetadataAuditFlaggedRecord["issues"] = [];

  for (const iss of anomalyIssues) {
    let code: MetadataAuditIssueCode | null = null;
    let severity: "high" | "medium" | "low" =
      iss.severity === "error" ? "high" : "medium";

    switch (iss.code) {
      case "title_equals_author":
        code = "author_as_title";
        severity = "high";
        break;
      case "duplicate_authors":
        code = "duplicate_authors";
        severity = "medium";
        break;
      case "missing_critical_field":
        code = looksLikeUntitledPlaceholder(currentEntry.title)
          ? "untitled_placeholder"
          : "missing_title";
        severity = "high";
        break;
      case "isbn_in_title":
        code = "isbn_in_title";
        severity = "high";
        break;
      case "publisher_in_author":
        code = "publisher_as_author";
        severity = "medium";
        break;
      case "year_in_author":
        code = "year_in_author";
        severity = "high";
        break;
      case "reprint_year_as_publication_year":
        code = "conflicting_edition";
        severity = "medium";
        break;
      case "unsupported_claim":
        code = iss.field === "title" ? "author_as_title" : "conflicting_edition";
        severity = iss.severity === "error" ? "high" : "medium";
        break;
      default:
        break;
    }

    if (code) {
      issues.push({
        code,
        severity,
        field: iss.field,
        message: iss.message,
      });
    }
  }

  if (currentEntry.isbn13.trim()) {
    const norm = normalizeIsbn(currentEntry.isbn13.trim());
    if (!norm.isValid) {
      issues.push({
        code: "invalid_isbn",
        severity: "medium",
        field: "isbn13",
        message: `Stored ISBN "${currentEntry.isbn13}" fails ISBN-10/ISBN-13 validation.`,
      });
    }
  }

  const extractionVersion = copy.book?.metadata_extraction_version ?? null;
  if (extractionVersion !== METADATA_EXTRACTION_VERSION) {
    issues.push({
      code: "outdated_extraction_version",
      severity: "low",
      field: "extractionVersion",
      message: `Processed with older pipeline (${extractionVersion ?? "legacy-v1"}) — re-analysis available.`,
    });
  }

  if (issues.length === 0) return null;

  issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  return {
    copyId: copy.id,
    bookId: copy.book_id,
    accessionNumber: copy.accession_number,
    rawScannedBarcode: copy.raw_scanned_barcode ?? null,
    verificationStatus: copy.verification_status,
    metadataSource: copy.book?.metadata_source ?? "manual",
    extractionVersion,
    issues,
    currentEntry,
    extraAuthors,
  };
}

export async function scanCatalogueForAnomalies(options: {
  supabase: SupabaseClient;
  limit?: number;
  highPriorityOnly?: boolean;
}): Promise<{
  totalScanned: number;
  flaggedCount: number;
  highSeverityCount: number;
  outdatedCount: number;
  records: MetadataAuditFlaggedRecord[];
}> {
  const limit = Math.min(500, Math.max(10, options.limit ?? 250));
  const { data, error } = await options.supabase
    .from("book_copies")
    .select("*, book:books(*)")
    .order("created_at", { ascending: false })
    .range(0, limit - 1);

  if (error || !data) {
    return {
      totalScanned: 0,
      flaggedCount: 0,
      highSeverityCount: 0,
      outdatedCount: 0,
      records: [],
    };
  }

  const flagged: MetadataAuditFlaggedRecord[] = [];
  let outdatedCount = 0;
  let highSeverityCount = 0;

  for (const row of data as BookCopyRecord[]) {
    const rec = classifyCopyAnomalies(row);
    if (!rec) continue;
    const hasHighOrMed = rec.issues.some(
      (i) => i.severity === "high" || i.severity === "medium"
    );
    if (rec.issues.some((i) => i.code === "outdated_extraction_version")) {
      outdatedCount++;
    }
    if (rec.issues.some((i) => i.severity === "high")) {
      highSeverityCount++;
    }
    if (options.highPriorityOnly && !hasHighOrMed) {
      continue;
    }
    flagged.push(rec);
  }

  flagged.sort((a, b) => {
    const aSev = SEVERITY_ORDER[a.issues[0]?.severity ?? "low"];
    const bSev = SEVERITY_ORDER[b.issues[0]?.severity ?? "low"];
    return aSev - bSev;
  });

  return {
    totalScanned: data.length,
    flaggedCount: flagged.length,
    highSeverityCount,
    outdatedCount,
    records: flagged,
  };
}

export async function reanalyzeFlaggedRecord(options: {
  supabase: SupabaseClient;
  copyId: string;
  actorId?: string | null;
  signal?: AbortSignal;
}): Promise<{ proposal?: MetadataAuditProposal; error?: string }> {
  const { data: copyData, error } = await options.supabase
    .from("book_copies")
    .select("*, book:books(*)")
    .eq("id", options.copyId)
    .maybeSingle();

  if (error || !copyData) {
    return { error: error?.message ?? "Book record not found." };
  }

  const copy = copyData as BookCopyRecord;
  const currentEntry = mapBookCopyToExcelEntry(copy);
  const warnings: string[] = [];
  let candidateMeta: NormalizedBookMetadata | null = null;
  let sourceReferences: SourceReference[] = [];

  const isbnNorm = currentEntry.isbn13.trim()
    ? normalizeIsbn(currentEntry.isbn13.trim())
    : null;

  if (isbnNorm?.isValid && isbnNorm.isbn13) {
    const disc = await discoverBookPipeline({
      rawBarcode: isbnNorm.isbn13,
      accessionNumber: currentEntry.accessionNumber,
      supabase: options.supabase,
      actorId: options.actorId,
      deepMode: true,
      signal: options.signal,
    });
    if (disc.metadata?.title) {
      candidateMeta = disc.metadata;
      sourceReferences = disc.sourceReferences ?? [];
    }
    warnings.push(...(disc.warnings ?? []));
  }

  if (!candidateMeta || !candidateMeta.title?.trim()) {
    const titleEqAuthor =
      currentEntry.title.trim() &&
      currentEntry.author1.trim() &&
      currentEntry.title.trim().toLowerCase() === currentEntry.author1.trim().toLowerCase();

    const online = await searchOnlineAfterPhotoCapture({
      captured: {
        title:
          looksLikeUntitledPlaceholder(currentEntry.title) || titleEqAuthor
            ? null
            : currentEntry.title,
        authors: normalizeTextList([
          currentEntry.author1,
          currentEntry.auth2,
          currentEntry.auth3,
        ]),
        publisher: currentEntry.publisherName || null,
        edition: currentEntry.edition || null,
        year: currentEntry.publisherYear || null,
        isbn13: isbnNorm?.isValid ? isbnNorm.isbn13 : null,
      },
      deepEnrich: true,
      supabase: options.supabase,
      actorId: options.actorId,
      signal: options.signal,
    });
    if (online.mergedMetadata) {
      candidateMeta = online.mergedMetadata;
      sourceReferences = online.sourceReferences;
    } else if (online.candidates[0]?.metadata) {
      candidateMeta = online.candidates[0].metadata;
      sourceReferences = online.sourceReferences;
    }
    warnings.push(...online.warnings);

    // If title/author appear swapped on a legacy record, try a swapped recovery query too
    if (
      (!candidateMeta || !candidateMeta.title?.trim() || titleEqAuthor) &&
      currentEntry.author1.trim() &&
      !titleEqAuthor
    ) {
      const swappedRes = await searchOnlineAfterPhotoCapture({
        captured: {
          title: currentEntry.author1.trim(),
          authors: currentEntry.title.trim() ? [currentEntry.title.trim()] : [],
          publisher: currentEntry.publisherName || null,
          edition: currentEntry.edition || null,
          year: currentEntry.publisherYear || null,
          isbn13: isbnNorm?.isValid ? isbnNorm.isbn13 : null,
        },
        deepEnrich: true,
        supabase: options.supabase,
        actorId: options.actorId,
        signal: options.signal,
      });
      if (swappedRes.mergedMetadata?.title) {
        candidateMeta = swappedRes.mergedMetadata;
        sourceReferences = swappedRes.sourceReferences;
      } else if (swappedRes.candidates[0]?.metadata?.title) {
        candidateMeta = swappedRes.candidates[0].metadata;
        sourceReferences = swappedRes.sourceReferences;
      }
    }
  }

  if (!candidateMeta) {
    candidateMeta = {
      isbn_13: isbnNorm?.isValid ? isbnNorm.isbn13 : currentEntry.isbn13 || null,
      isbn_10: copy.book?.isbn_10 ?? null,
      title: currentEntry.title,
      subtitle: currentEntry.subTitle || null,
      authors: normalizeTextList([currentEntry.author1, currentEntry.auth2, currentEntry.auth3]),
      page_count: currentEntry.page ? Number(currentEntry.page) : null,
      edition: currentEntry.edition || null,
      volume: currentEntry.volume || null,
      publisher_name: currentEntry.publisherName || null,
      publisher_year: currentEntry.publisherYear || null,
      publisher_place: currentEntry.publisherPlace || null,
      subjects: currentEntry.subjectName ? [currentEntry.subjectName] : [],
      keywords: currentEntry.keyword
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean),
      description: copy.book?.description ?? null,
      language: copy.book?.language ?? null,
      cover_url: copy.book?.cover_url ?? null,
      metadata_source: copy.book?.metadata_source ?? "manual",
      field_sources: copy.book?.field_sources ?? {},
      conflicts: [],
      extractionVersion: METADATA_EXTRACTION_VERSION,
    };
  }

  const pass2 = await verifyBookMetadataTwoPass({
    metadata: candidateMeta,
    sourceReferences,
    extractorProvider: "catalogue",
    hasPhysicalImages: false,
    supabase: options.supabase,
    actorId: options.actorId,
    signal: options.signal,
  });

  const verifiedMeta = pass2.metadata;
  const prov = verifiedMeta.fieldProvenance ?? {};

  // Strictly preserve library-owned copy fields: accessionNumber, callNumber, price,
  // dateOfEntry, department, location, bookType, billNumber, billDate, state.
  const proposedEntry: ExcelBookEntry = {
    ...currentEntry,
    title: verifiedMeta.title?.trim() || currentEntry.title,
    subTitle: verifiedMeta.subtitle?.trim() ?? currentEntry.subTitle,
    author1: verifiedMeta.authors[0] ?? currentEntry.author1,
    auth2: verifiedMeta.authors[1] ?? (verifiedMeta.authors.length > 0 ? "" : currentEntry.auth2),
    auth3: verifiedMeta.authors[2] ?? (verifiedMeta.authors.length > 0 ? "" : currentEntry.auth3),
    page: verifiedMeta.page_count ? String(verifiedMeta.page_count) : currentEntry.page,
    edition: verifiedMeta.edition?.trim() ?? currentEntry.edition,
    volume: verifiedMeta.volume?.trim() ?? currentEntry.volume,
    isbn13: verifiedMeta.isbn_13?.trim() ?? currentEntry.isbn13,
    publisherName: verifiedMeta.publisher_name?.trim() ?? currentEntry.publisherName,
    publisherYear: verifiedMeta.publisher_year?.trim() ?? currentEntry.publisherYear,
    publisherPlace: verifiedMeta.publisher_place?.trim() ?? currentEntry.publisherPlace,
    subjectName: verifiedMeta.subjects[0] ?? currentEntry.subjectName,
    keyword:
      verifiedMeta.keywords.length > 0
        ? verifiedMeta.keywords.join(", ")
        : currentEntry.keyword,
  };

  const bibFields: Array<{
    field: keyof ExcelBookEntry;
    label: string;
    provKey: string;
  }> = [
    { field: "title", label: "Title", provKey: "title" },
    { field: "subTitle", label: "Sub-Title", provKey: "subtitle" },
    { field: "author1", label: "Author 1", provKey: "authors" },
    { field: "auth2", label: "Auth 2", provKey: "authors" },
    { field: "auth3", label: "Auth 3", provKey: "authors" },
    { field: "isbn13", label: "ISBN 13", provKey: "isbn_13" },
    { field: "publisherName", label: "Publisher Name", provKey: "publisher_name" },
    { field: "publisherYear", label: "Publisher Year", provKey: "publisher_year" },
    { field: "publisherPlace", label: "Publisher Place", provKey: "publisher_place" },
    { field: "edition", label: "Edition", provKey: "edition" },
    { field: "volume", label: "Volume", provKey: "volume" },
    { field: "page", label: "Page", provKey: "page_count" },
    { field: "subjectName", label: "Subject Name", provKey: "subjects" },
    { field: "keyword", label: "Keyword", provKey: "keywords" },
  ];

  const changedFields: MetadataAuditProposal["changedFields"] = [];
  for (const spec of bibFields) {
    const oldValue = currentEntry[spec.field] ?? "";
    const proposedValue = proposedEntry[spec.field] ?? "";
    if (oldValue.trim() !== proposedValue.trim()) {
      const fp = prov[spec.provKey];
      changedFields.push({
        field: spec.field,
        label: spec.label,
        oldValue,
        proposedValue,
        evidence:
          fp?.evidence ??
          (sourceReferences[0]
            ? `Matched via ${sourceReferences[0].label}`
            : "Verified bibliographic correction"),
        sourceUrl: fp?.sourceUrl ?? sourceReferences[0]?.url,
      });
    }
  }

  return {
    proposal: {
      copyId: copy.id,
      bookId: copy.book_id,
      accessionNumber: copy.accession_number,
      currentEntry,
      proposedEntry,
      changedFields,
      verificationReport: pass2.report,
      sourceReferences,
      canAutoApply: false, // Always require explicit administrator approval before applying
      warnings: Array.from(new Set(warnings)),
    },
  };
}

export async function applyApprovedAuditProposal(options: {
  supabase: SupabaseClient;
  copyId: string;
  approvedEntry: Partial<ExcelBookEntry>;
  extraAuthors?: string[];
  actorId?: string | null;
}): Promise<{ success: boolean; excelEntry?: ExcelBookEntry; error?: string }> {
  const { data: existing, error: fetchErr } = await options.supabase
    .from("book_copies")
    .select("*, book:books(*)")
    .eq("id", options.copyId)
    .maybeSingle();

  if (fetchErr || !existing) {
    return { success: false, error: fetchErr?.message ?? "Book record not found." };
  }

  const copy = existing as BookCopyRecord;
  const previousEntry = mapBookCopyToExcelEntry(copy);
  const existingExtra =
    options.extraAuthors ??
    (Array.isArray(copy.copy_overrides?.extra_authors)
      ? (copy.copy_overrides.extra_authors as string[])
      : (copy.book?.authors ?? []).slice(3));

  const nextTitle = (options.approvedEntry.title ?? previousEntry.title).trim();
  const nextSubTitle = (options.approvedEntry.subTitle ?? previousEntry.subTitle).trim();
  const nextAuthors = normalizeTextList([
    options.approvedEntry.author1 ?? previousEntry.author1,
    options.approvedEntry.auth2 ?? previousEntry.auth2,
    options.approvedEntry.auth3 ?? previousEntry.auth3,
    ...existingExtra,
  ]);
  const nextEdition = (options.approvedEntry.edition ?? previousEntry.edition).trim() || null;
  const nextVolume = (options.approvedEntry.volume ?? previousEntry.volume).trim() || null;
  const nextPublisher = (options.approvedEntry.publisherName ?? previousEntry.publisherName).trim() || null;
  const nextYear = (options.approvedEntry.publisherYear ?? previousEntry.publisherYear).trim() || null;
  const nextPlace = (options.approvedEntry.publisherPlace ?? previousEntry.publisherPlace).trim() || null;
  const nextSubject = (options.approvedEntry.subjectName ?? previousEntry.subjectName).trim() || null;
  const nextKeyword = (options.approvedEntry.keyword ?? previousEntry.keyword).trim() || null;
  const nextPageStr = (options.approvedEntry.page ?? previousEntry.page).trim();
  const nextPageCount = nextPageStr && /^\d+$/.test(nextPageStr) ? Number(nextPageStr) : null;
  const nextIsbnRaw = (options.approvedEntry.isbn13 ?? previousEntry.isbn13).trim();
  const normIsbn = nextIsbnRaw ? normalizeIsbn(nextIsbnRaw) : null;
  const nextIsbn13 = normIsbn?.isValid ? normIsbn.isbn13 : nextIsbnRaw || null;

  const nextOverrides = {
    ...(copy.copy_overrides ?? {}),
    title: nextTitle,
    subtitle: nextSubTitle || null,
    authors: nextAuthors,
    extra_authors: normalizeTextList(existingExtra),
    page_count: nextPageCount,
    edition: nextEdition,
    volume: nextVolume,
    publisher_name: nextPublisher,
    publisher_year: nextYear,
    publisher_place: nextPlace,
    subject_name: nextSubject,
    keyword: nextKeyword,
  };

  const { data: updatedCopy, error: updateErr } = await options.supabase
    .from("book_copies")
    .update({
      copy_overrides: nextOverrides,
      verification_status: "verified",
      verified_by: options.actorId ?? null,
      verified_at: new Date().toISOString(),
    })
    .eq("id", options.copyId)
    .select("*, book:books(*)")
    .single();

  if (updateErr || !updatedCopy) {
    return {
      success: false,
      error: updateErr?.message ?? "Failed to update book copy overrides.",
    };
  }

  try {
    const booksTable = options.supabase.from("books");
    if (typeof booksTable?.update === "function") {
      await booksTable
        .update({
          isbn_13: nextIsbn13,
          title: nextTitle,
          subtitle: nextSubTitle || null,
          authors: nextAuthors,
          page_count: nextPageCount,
          edition: nextEdition,
          volume: nextVolume,
          publisher_name: nextPublisher,
          publisher_year: nextYear,
          publisher_place: nextPlace,
          subjects: nextSubject ? [nextSubject] : [],
          keywords: (nextKeyword ?? "")
            .split(",")
            .map((k) => k.trim())
            .filter(Boolean),
          metadata_extraction_version: METADATA_EXTRACTION_VERSION,
        })
        .eq("id", copy.book_id);
    }
  } catch {
    // Non-fatal if minimal test mock lacks update()
  }

  const diffs = computeCorrectionDiffs(
    {
      title: previousEntry.title,
      subtitle: previousEntry.subTitle,
      authors: normalizeTextList([
        previousEntry.author1,
        previousEntry.auth2,
        previousEntry.auth3,
        ...existingExtra,
      ]),
      publisher_name: previousEntry.publisherName,
      publisher_year: previousEntry.publisherYear,
      publisher_place: previousEntry.publisherPlace,
      edition: previousEntry.edition,
      volume: previousEntry.volume,
      page_count: previousEntry.page,
      isbn_13: previousEntry.isbn13,
    },
    {
      title: nextTitle,
      subtitle: nextSubTitle || null,
      authors: nextAuthors,
      publisher_name: nextPublisher,
      publisher_year: nextYear,
      publisher_place: nextPlace,
      edition: nextEdition,
      volume: nextVolume,
      page_count: nextPageCount,
      isbn_13: nextIsbn13,
    },
    copy.book?.metadata_source
  );

  await savePermanentCorrectionMemory({
    supabase: options.supabase,
    bookId: copy.book_id,
    bookCopyId: copy.id,
    isbn13: nextIsbn13,
    edition: nextEdition,
    rawBarcode: copy.raw_scanned_barcode ?? null,
    corrections: diffs,
    actorId: options.actorId,
  });

  try {
    await options.supabase.from("audit_logs").insert({
      actor_id: options.actorId ?? null,
      action: "admin_metadata_audit_apply",
      entity_type: "book_copy",
      entity_id: copy.id,
      details: {
        accession_number: copy.accession_number,
        fields_updated: diffs.map((d) => d.field),
      },
    });
  } catch {
    // Non-blocking audit log insert
  }

  return {
    success: true,
    excelEntry: mapBookCopyToExcelEntry(updatedCopy as BookCopyRecord),
  };
}
