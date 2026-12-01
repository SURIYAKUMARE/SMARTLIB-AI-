import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  BookLookupResponse,
  BookRecord,
  LookupStatus,
  MetadataExtractionVersion,
  MetadataSource,
  NormalizedBookMetadata,
  ProviderStatus,
} from "@/types";
import { validateBarcode } from "@/services/barcodeValidator";
import { lookupGoogleBooksByIsbn, searchGoogleBooks } from "@/services/googleBooksService";
import { lookupOpenLibraryByIsbn, searchOpenLibrary } from "@/services/openLibraryService";
import {
  lookupInternetArchiveByIsbn,
  searchInternetArchive,
} from "@/services/internetArchiveService";
import {
  lookupCrossrefByIsbn,
  lookupLibraryOfCongressByIsbn,
  searchCrossref,
} from "@/services/libraryCatalogService";
import { mergeMultipleMetadata } from "@/lib/metadata/normalize";
import {
  clearMemoryIsbnCache,
  readCachedBookMetadata,
  writeCachedBookMetadata,
} from "@/services/bookCacheService";
import { applyPermanentCorrectionMemory } from "@/services/correctionMemoryService";
import { METADATA_EXTRACTION_VERSION } from "@/lib/metadata/fieldGuards";

export { clearMemoryIsbnCache };

function mapBookRecordToNormalized(
  book: BookRecord,
  sourceOverride?: MetadataSource
): NormalizedBookMetadata {
  return {
    isbn_13: book.isbn_13,
    isbn_10: book.isbn_10,
    title: book.title,
    subtitle: book.subtitle,
    authors: book.authors ?? [],
    editors: book.editors ?? [],
    translators: book.translators ?? [],
    series_name: book.series_name ?? null,
    reprint_year: book.reprint_year ?? null,
    page_count: book.page_count,
    edition: book.edition,
    volume: book.volume,
    publisher_name: book.publisher_name,
    publisher_year: book.publisher_year,
    publisher_place: book.publisher_place,
    subjects: book.subjects ?? [],
    keywords: book.keywords ?? [],
    description: book.description,
    language: book.language,
    cover_url: book.cover_url,
    metadata_source: sourceOverride ?? book.metadata_source,
    field_sources: book.field_sources ?? {},
    conflicts: [],
    extractionVersion:
      (book.metadata_extraction_version as MetadataExtractionVersion | undefined) ??
      METADATA_EXTRACTION_VERSION,
  };
}

function computeMissingFields(meta: NormalizedBookMetadata | null): string[] {
  if (!meta) return [];
  const missing: string[] = [];
  if (!meta.title?.trim()) missing.push("Title");
  if (!meta.authors || meta.authors.length === 0) missing.push("Authors");
  if (!meta.publisher_name?.trim()) missing.push("Publisher Name");
  if (!meta.publisher_year?.trim()) missing.push("Publisher Year");
  if (!meta.page_count) missing.push("Page");
  return missing;
}

function resolveLookupStatusFromProviders(
  providers: ProviderStatus[],
  fallback: LookupStatus
): LookupStatus {
  if (providers.some((p) => p.status === "quota_exceeded")) return "api_quota_exceeded";
  if (providers.some((p) => p.status === "auth_error")) return "api_auth_error";
  if (providers.some((p) => p.status === "invalid_request")) return "api_invalid_request";
  if (
    providers.length > 0 &&
    providers.every((p) => p.status === "network_error" || p.status === "server_error")
  ) {
    return "network_error";
  }
  return fallback;
}

/**
 * Centralized multi-source book lookup service:
 * 1. Permanent learning DB (`barcode_mappings` -> `books`) — checked even for invalid-checksum or non-ISBN barcodes!
 * 2. Verified local catalogue (`books` by `isbn_13` / `isbn_10`)
 * 3. Cached ISBN metadata (`isbn_cache` + memory cache)
 * 4. Concurrent external sources: Google Books, Open Library (data + edition + author + work), Internet Archive, Library of Congress, Crossref
 * 5. Detailed failure classification (never lumps checksum/auth/quota/network failures into generic Book Not Found)
 */
export async function lookupBookByBarcode(
  rawBarcode: string,
  options: {
    hintedFormat?: string | null;
    supabase?: SupabaseClient | null;
    skipExternal?: boolean;
  } = {}
): Promise<BookLookupResponse> {
  const validation = validateBarcode(rawBarcode, options.hintedFormat);
  const warnings: string[] = [];
  const supabase = options.supabase ?? null;
  const trimmedRaw = rawBarcode.trim();

  // Always check Permanent Learning Database (`barcode_mappings`) FIRST for any raw barcode
  // (covers non-ISBN library labels AND misprinted/invalid-checksum barcodes already verified by staff!)
  if (supabase && trimmedRaw) {
    const candidateKeys = Array.from(
      new Set([trimmedRaw, validation.normalizedBarcode].filter(Boolean))
    );
    const { data: mapping } = await supabase
      .from("barcode_mappings")
      .select("book_id, book:books(*)")
      .in("raw_barcode", candidateKeys)
      .limit(1)
      .maybeSingle();

    const mappedBook = (mapping as unknown as { book?: BookRecord | null } | null)?.book;
    if (mappedBook) {
      const { count } = await supabase
        .from("book_copies")
        .select("id", { count: "exact", head: true })
        .eq("book_id", mappedBook.id);

      const baseMeta = mapBookRecordToNormalized(mappedBook, "local_db");
      const { metadata: meta } = await applyPermanentCorrectionMemory({
        metadata: baseMeta,
        isbn13: mappedBook.isbn_13,
        edition: mappedBook.edition,
        rawBarcode: trimmedRaw,
        supabase,
      });
      const missingFields = computeMissingFields(meta);
      return {
        found: true,
        lookupStatus: missingFields.length >= 3 ? "incomplete_metadata" : "found",
        barcode: trimmedRaw,
        rawBarcode: trimmedRaw,
        detectedFormat: validation.format,
        isIsbn: validation.isIsbn,
        checksumValid: validation.isValid,
        isbn13: mappedBook.isbn_13,
        isbn10: mappedBook.isbn_10,
        source: "local_db",
        matchedBookId: mappedBook.id,
        existingCopiesCount: count ?? 0,
        metadata: meta,
        providerStatuses: [
          {
            provider: "local_db",
            label: "Learning Database (Verified Mapping)",
            status: "found",
          },
        ],
        missingFields,
        warnings,
      };
    }
  }

  // Handle Invalid ISBN Checksum explicitly without silently changing digits
  if (validation.checksumFailed) {
    return {
      found: false,
      lookupStatus: "invalid_checksum",
      barcode: trimmedRaw,
      rawBarcode: trimmedRaw,
      detectedFormat: validation.format,
      isIsbn: false,
      checksumValid: false,
      isbn13: null,
      isbn10: null,
      source: "none",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: null,
      providerStatuses: [],
      missingFields: [],
      warnings: validation.reason ? [validation.reason] : [],
      error:
        validation.reason ??
        "Invalid ISBN checksum. Original barcode preserved — use Book Photo Scan or alternative search.",
    };
  }

  if (!validation.isValid) {
    return {
      found: false,
      lookupStatus: "invalid_checksum",
      barcode: trimmedRaw,
      rawBarcode: trimmedRaw,
      detectedFormat: validation.format,
      isIsbn: false,
      checksumValid: false,
      isbn13: null,
      isbn10: null,
      source: "none",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: null,
      providerStatuses: [],
      missingFields: [],
      warnings: validation.reason ? [validation.reason] : [],
      error: validation.reason ?? "Unrecognized barcode format.",
    };
  }

  // Valid non-ISBN barcode (EAN-13 non-978/979, UPC-A, EAN-8, Code 128, Code 39, QR)
  if (!validation.isIsbn || !validation.isbn13) {
    if (validation.reason) warnings.push(validation.reason);
    return {
      found: false,
      lookupStatus: "non_isbn_unmapped",
      barcode: validation.normalizedBarcode,
      rawBarcode: trimmedRaw,
      detectedFormat: validation.format,
      isIsbn: false,
      checksumValid: true,
      isbn13: null,
      isbn10: null,
      source: "none",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: null,
      providerStatuses: [],
      missingFields: [],
      warnings,
    };
  }

  const isbn13 = validation.isbn13;
  const isbn10 = validation.isbn10;

  // Step 1 & 3: Local database (`books`, including verified & imported records)
  if (supabase) {
    const query = supabase.from("books").select("*");
    const { data: localBook } = isbn10
      ? await query.or(`isbn_13.eq.${isbn13},isbn_10.eq.${isbn10}`).limit(1).maybeSingle()
      : await query.eq("isbn_13", isbn13).limit(1).maybeSingle();

    if (localBook) {
      const typedBook = localBook as BookRecord;
      const { count } = await supabase
        .from("book_copies")
        .select("id", { count: "exact", head: true })
        .eq("book_id", typedBook.id);

      const resolvedSource: MetadataSource =
        typedBook.metadata_source === "excel_import" ? "excel_import" : "local_db";
      const baseMeta = mapBookRecordToNormalized(typedBook, resolvedSource);
      const { metadata: meta } = await applyPermanentCorrectionMemory({
        metadata: baseMeta,
        isbn13,
        edition: typedBook.edition,
        rawBarcode: trimmedRaw,
        supabase,
      });
      const missingFields = computeMissingFields(meta);

      return {
        found: true,
        lookupStatus: missingFields.length >= 3 ? "incomplete_metadata" : "found",
        barcode: validation.rawBarcode,
        rawBarcode: trimmedRaw,
        detectedFormat: validation.format,
        isIsbn: true,
        checksumValid: true,
        isbn13,
        isbn10,
        source: resolvedSource,
        matchedBookId: typedBook.id,
        existingCopiesCount: count ?? 0,
        metadata: meta,
        providerStatuses: [
          {
            provider: resolvedSource,
            label:
              resolvedSource === "excel_import"
                ? "Imported Library Catalogue"
                : "Verified Local Catalogue",
            status: "found",
          },
        ],
        missingFields,
        warnings,
      };
    }
  }

  const cachedMeta = await readCachedBookMetadata(isbn13, supabase);
  if (cachedMeta) {
    const { metadata: correctedCacheMeta } = await applyPermanentCorrectionMemory({
      metadata: cachedMeta,
      isbn13,
      edition: cachedMeta.edition,
      rawBarcode: trimmedRaw,
      supabase,
    });
    const missingFields = computeMissingFields(correctedCacheMeta);
    return {
      found: true,
      lookupStatus: missingFields.length >= 3 ? "incomplete_metadata" : "found",
      barcode: validation.rawBarcode,
      rawBarcode: trimmedRaw,
      detectedFormat: validation.format,
      isIsbn: true,
      checksumValid: true,
      isbn13,
      isbn10,
      source: "isbn_cache",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: correctedCacheMeta,
      providerStatuses: [
        { provider: "isbn_cache", label: "ISBN Metadata Cache", status: "found" },
      ],
      missingFields,
      warnings,
    };
  }

  if (options.skipExternal) {
    return {
      found: false,
      lookupStatus: "not_found",
      barcode: validation.rawBarcode,
      rawBarcode: trimmedRaw,
      detectedFormat: validation.format,
      isIsbn: true,
      checksumValid: true,
      isbn13,
      isbn10,
      source: "none",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: null,
      providerStatuses: [],
      missingFields: [],
      warnings,
    };
  }

  // Step 4: Concurrent multi-source external retrieval
  const [googleResult, openLibResult, archiveResult, locResult, crossrefResult] =
    await Promise.all([
      lookupGoogleBooksByIsbn(isbn13, isbn10),
      lookupOpenLibraryByIsbn(isbn13, isbn10),
      lookupInternetArchiveByIsbn(isbn13, isbn10),
      lookupLibraryOfCongressByIsbn(isbn13, isbn10),
      lookupCrossrefByIsbn(isbn13, isbn10),
    ]);

  const providerStatuses: ProviderStatus[] = [
    {
      provider: "google_books",
      label: "Google Books",
      status: googleResult.status,
      httpStatus: googleResult.httpStatus,
      errorCategory: googleResult.errorCategory,
      message: googleResult.error,
    },
    {
      provider: "open_library",
      label: "Open Library",
      status: openLibResult.status,
      message: openLibResult.error,
    },
    {
      provider: "internet_archive",
      label: "Internet Archive",
      status: archiveResult.status,
      message: archiveResult.error,
    },
    {
      provider: "library_of_congress",
      label: "Library of Congress",
      status: locResult.status,
      message: locResult.error,
    },
    {
      provider: "crossref",
      label: "Crossref Publishers",
      status: crossrefResult.status,
      message: crossrefResult.error,
    },
  ];

  for (const p of providerStatuses) {
    if (p.message) warnings.push(p.message);
  }

  const hits = [
    googleResult.found ? googleResult.metadata : null,
    openLibResult.found ? openLibResult.metadata : null,
    locResult.found ? locResult.metadata : null,
    crossrefResult.found ? crossrefResult.metadata : null,
    archiveResult.found ? archiveResult.metadata : null,
  ].filter((x): x is NormalizedBookMetadata => x !== null);

  if (hits.length === 0) {
    const failureStatus = resolveLookupStatusFromProviders(providerStatuses, "not_found");
    return {
      found: false,
      lookupStatus: failureStatus,
      barcode: validation.rawBarcode,
      rawBarcode: trimmedRaw,
      detectedFormat: validation.format,
      isIsbn: true,
      checksumValid: true,
      isbn13,
      isbn10,
      source: "none",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: null,
      providerStatuses,
      missingFields: [],
      warnings,
    };
  }

  const baseMergedMeta = mergeMultipleMetadata(hits)!;
  const { metadata: mergedMeta } = await applyPermanentCorrectionMemory({
    metadata: baseMergedMeta,
    isbn13,
    edition: baseMergedMeta.edition,
    rawBarcode: trimmedRaw,
    supabase,
  });
  const finalSource: MetadataSource =
    hits.length > 1 ? "merged" : hits[0].metadata_source;
  const missingFields = computeMissingFields(mergedMeta);

  await writeCachedBookMetadata({
    isbn13,
    isbn10,
    metadata: mergedMeta,
    source: finalSource,
    rawGoogleBooks: googleResult.rawPayload,
    rawOpenLibrary: openLibResult.rawPayload,
    supabase,
  });

  return {
    found: true,
    lookupStatus: missingFields.length >= 3 ? "incomplete_metadata" : "found",
    barcode: validation.rawBarcode,
    rawBarcode: trimmedRaw,
    detectedFormat: validation.format,
    isIsbn: true,
    checksumValid: true,
    isbn13,
    isbn10,
    source: finalSource,
    matchedBookId: null,
    existingCopiesCount: 0,
    metadata: mergedMeta,
    providerStatuses,
    missingFields,
    warnings,
  };
}

/**
 * Searches local catalogue, Google Books, Open Library, Internet Archive, and Crossref
 * by Title, Author, Publisher, ISBN, Edition, or combined query.
 */
export async function searchBooksByText(
  query: string,
  searchType: "title" | "author" | "publisher" | "isbn" | "edition" | "general" = "general",
  supabase?: SupabaseClient | null,
  filters?: { title?: string; author?: string; edition?: string; publisher?: string }
): Promise<{
  localResults: Array<NormalizedBookMetadata & { bookId: string }>;
  externalResults: NormalizedBookMetadata[];
  warnings: string[];
}> {
  const titleFilter = filters?.title?.trim() || "";
  const authorFilter = filters?.author?.trim() || "";
  const trimmed =
    query.trim() || [titleFilter, authorFilter].filter(Boolean).join(" ").trim();
  if (!trimmed) {
    return { localResults: [], externalResults: [], warnings: [] };
  }

  const warnings: string[] = [];
  const localResults: Array<NormalizedBookMetadata & { bookId: string }> = [];

  if (supabase) {
    let dbQuery = supabase.from("books").select("*");
    if (titleFilter) {
      dbQuery = dbQuery.ilike("title", `%${titleFilter}%`).limit(25);
    } else if (searchType === "title") {
      dbQuery = dbQuery.ilike("title", `%${trimmed}%`).limit(20);
    } else if (searchType === "author" && !authorFilter) {
      dbQuery = dbQuery.order("updated_at", { ascending: false }).limit(80);
    } else if (searchType === "publisher") {
      dbQuery = dbQuery.ilike("publisher_name", `%${trimmed}%`).limit(20);
    } else if (searchType === "isbn") {
      const clean = trimmed.replace(/[^0-9Xx]/g, "");
      dbQuery = dbQuery.or(`isbn_13.ilike.%${clean}%,isbn_10.ilike.%${clean}%`).limit(20);
    } else if (searchType === "edition") {
      dbQuery = dbQuery.ilike("edition", `%${trimmed}%`).limit(20);
    } else if (authorFilter) {
      dbQuery = dbQuery.order("updated_at", { ascending: false }).limit(80);
    } else {
      dbQuery = dbQuery
        .or(`title.ilike.%${trimmed}%,publisher_name.ilike.%${trimmed}%,edition.ilike.%${trimmed}%`)
        .limit(20);
    }

    const { data } = await dbQuery;
    const authorNeedle = (authorFilter || (searchType === "author" ? trimmed : "")).toLowerCase();
    for (const row of (data ?? []) as BookRecord[]) {
      if (authorNeedle) {
        const authorsArr = Array.isArray(row.authors) ? row.authors : [];
        const hasAuthor = authorsArr.some((a) => String(a).toLowerCase().includes(authorNeedle));
        if (!hasAuthor) continue;
      }
      localResults.push({
        ...mapBookRecordToNormalized(row, "local_db"),
        bookId: row.id,
      });
      if (localResults.length >= 12) break;
    }
  }

  const lowerTrimmed = trimmed.toLowerCase();
  const combinedExternalQuery = [
    trimmed,
    filters?.publisher && !lowerTrimmed.includes(filters.publisher.trim().toLowerCase())
      ? filters.publisher.trim()
      : "",
    filters?.edition && !lowerTrimmed.includes(filters.edition.trim().toLowerCase())
      ? filters.edition.trim()
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  const [googleSearch, openLibSearch, archiveSearch, crossrefSearch] = await Promise.all([
    searchGoogleBooks(combinedExternalQuery, searchType, filters),
    searchOpenLibrary(combinedExternalQuery, searchType, filters),
    searchInternetArchive(combinedExternalQuery, searchType),
    searchCrossref(combinedExternalQuery, searchType),
  ]);

  if (googleSearch.error) warnings.push(googleSearch.error);
  if (openLibSearch.error) warnings.push(openLibSearch.error);
  if (archiveSearch.error) warnings.push(archiveSearch.error);
  if (crossrefSearch.error) warnings.push(crossrefSearch.error);

  const seenKeys = new Set<string>();
  const externalResults: NormalizedBookMetadata[] = [];

  for (const item of [
    ...googleSearch.results,
    ...openLibSearch.results,
    ...crossrefSearch.results,
    ...archiveSearch.results,
  ]) {
    const dedupeKey =
      item.isbn_13 ??
      `${item.title.toLowerCase()}::${item.authors[0]?.toLowerCase() ?? ""}::${item.publisher_year ?? ""}`;
    if (!seenKeys.has(dedupeKey)) {
      seenKeys.add(dedupeKey);
      externalResults.push(item);
    }
  }

  return { localResults, externalResults, warnings };
}
