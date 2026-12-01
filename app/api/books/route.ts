import { NextResponse } from "next/server";
import { z } from "zod";
import { clearMemoryIsbnCache } from "@/services/bookLookupService";
import { getAuthenticatedContext, requireRole } from "@/lib/auth/session";
import { deleteAllBookCopies, deleteBookCopiesByIds } from "@/lib/db/bookDeletion";
import { saveBookPayloadSchema } from "@/lib/validation/bookSchema";
import { normalizeIsbn } from "@/services/isbnNormalizer";
import { normalizeTextList } from "@/lib/metadata/normalize";
import { mapBookCopyToExcelEntry } from "@/lib/excel/copyMapper";
import {
  computeCorrectionDiffs,
  savePermanentCorrectionMemory,
} from "@/services/correctionMemoryService";
import { METADATA_EXTRACTION_VERSION } from "@/lib/metadata/fieldGuards";
import type { BookCopyRecord } from "@/types";

export async function GET(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const { supabase } = auth.ctx;
  const { searchParams } = new URL(request.url);

  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
  const pageSize = Math.min(100, Math.max(1, Number(searchParams.get("pageSize") ?? "25") || 25));
  const search = searchParams.get("search")?.trim() ?? "";
  const department = searchParams.get("department")?.trim() ?? "";
  const location = searchParams.get("location")?.trim() ?? "";
  const publisher = searchParams.get("publisher")?.trim() ?? "";
  const bookType = searchParams.get("bookType")?.trim() ?? "";
  const verificationStatus = searchParams.get("verificationStatus")?.trim() ?? "";
  const dateFrom = searchParams.get("dateFrom")?.trim() ?? "";
  const dateTo = searchParams.get("dateTo")?.trim() ?? "";
  const sortBy = searchParams.get("sortBy")?.trim() ?? "created_at";
  const sortOrder = searchParams.get("sortOrder") === "asc";

  let matchingBookIds: string[] | null = null;

  if (search || publisher) {
    let bookSearch = supabase.from("books").select("id");
    if (search) {
      const escaped = search.replace(/[%_,]/g, "");
      bookSearch = bookSearch.or(
        `title.ilike.%${escaped}%,isbn_13.ilike.%${escaped}%,isbn_10.ilike.%${escaped}%,publisher_name.ilike.%${escaped}%`
      );
    }
    if (publisher) {
      bookSearch = bookSearch.ilike("publisher_name", `%${publisher}%`);
    }
    const { data: matchedBooks } = await bookSearch.limit(500);
    matchingBookIds = (matchedBooks ?? []).map((b) => b.id as string);
  }

  let query = supabase
    .from("book_copies")
    .select("*, book:books(*)", { count: "exact" });

  if (department) query = query.eq("department", department);
  if (location) query = query.eq("location", location);
  if (bookType) query = query.eq("book_type", bookType);
  if (verificationStatus) query = query.eq("verification_status", verificationStatus);
  if (dateFrom) query = query.gte("date_of_entry", dateFrom);
  if (dateTo) query = query.lte("date_of_entry", dateTo);

  if (search) {
    const escaped = search.replace(/[%_,]/g, "");
    if (matchingBookIds && matchingBookIds.length > 0) {
      query = query.or(
        `accession_number.ilike.%${escaped}%,book_id.in.(${matchingBookIds.join(",")})`
      );
    } else {
      query = query.ilike("accession_number", `%${escaped}%`);
    }
  } else if (publisher) {
    if (matchingBookIds && matchingBookIds.length > 0) {
      query = query.in("book_id", matchingBookIds);
    } else {
      return NextResponse.json({
        items: [],
        total: 0,
        page,
        pageSize,
        totalPages: 0,
      });
    }
  }

  const allowedSortCols = new Set(["created_at", "accession_number", "date_of_entry", "department"]);
  const orderCol = allowedSortCols.has(sortBy) ? sortBy : "created_at";

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  const { data, count, error } = await query
    .order(orderCol, { ascending: sortOrder })
    .range(from, to);

  if (error) {
    return NextResponse.json(
      { error: `Failed to fetch book catalogue: ${error.message}` },
      { status: 500 }
    );
  }

  const items = ((data ?? []) as BookCopyRecord[]).map((copy) => ({
    ...copy,
    excelEntry: mapBookCopyToExcelEntry(copy),
  }));

  const total = count ?? 0;

  return NextResponse.json({
    items,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  });
}

export async function POST(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body." }, { status: 400 });
  }

  const parsed = saveBookPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Validation failed",
        details: parsed.error.flatten(),
      },
      { status: 400 }
    );
  }

  const { entry, extraAuthors, description, language, coverUrl, metadataSource, fieldSources } =
    parsed.data;

  let isbn13: string | null = null;
  let isbn10: string | null = parsed.data.isbn10 ?? null;
  if (entry.isbn13.trim()) {
    const norm = normalizeIsbn(entry.isbn13);
    if (norm.isValid && norm.isbn13) {
      isbn13 = norm.isbn13;
      isbn10 = isbn10 ?? norm.isbn10;
    } else {
      isbn13 = entry.isbn13.trim();
    }
  }

  const authors = normalizeTextList([
    entry.author1,
    entry.auth2,
    entry.auth3,
    ...(extraAuthors ?? []),
  ]);

  const subjects = normalizeTextList([entry.subjectName]);
  const keywords = normalizeTextList(
    entry.keyword
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const pageCount = entry.page.trim() ? Number(entry.page.trim()) : null;
  const price = entry.price.trim() ? Number(entry.price.trim()) : null;

  const { supabase } = auth.ctx;
  const baseRpcArgs = {
    p_accession_number: entry.accessionNumber.trim(),
    p_isbn_13: isbn13,
    p_isbn_10: isbn10,
    p_title: entry.title.trim(),
    p_subtitle: entry.subTitle.trim() || null,
    p_authors: authors,
    p_page_count: pageCount,
    p_edition: entry.edition.trim() || null,
    p_volume: entry.volume.trim() || null,
    p_publisher_name: entry.publisherName.trim() || null,
    p_publisher_year: entry.publisherYear.trim() || null,
    p_publisher_place: entry.publisherPlace.trim() || null,
    p_subjects: subjects,
    p_keywords: keywords,
    p_description: description ?? null,
    p_language: language ?? null,
    p_cover_url: coverUrl ?? null,
    p_metadata_source: metadataSource,
    p_field_sources: fieldSources,
    p_raw_scanned_barcode: parsed.data.rawScannedBarcode ?? null,
    p_detected_format: parsed.data.detectedFormat ?? null,
    p_scanner_mode: parsed.data.scannerMode,
    p_call_number: entry.callNumber.trim() || null,
    p_price: price,
    p_department: entry.department.trim() || null,
    p_location: entry.location.trim() || null,
    p_book_type: entry.bookType || null,
    p_bill_number: entry.billNumber.trim() || null,
    p_bill_date: entry.billDate.trim() || null,
    p_date_of_entry: entry.dateOfEntry.trim(),
    p_state: entry.state.trim() || null,
    p_copy_overrides: {
      title: entry.title.trim(),
      subtitle: entry.subTitle.trim() || null,
      authors,
      extra_authors: normalizeTextList(extraAuthors ?? []),
      page_count: pageCount,
      edition: entry.edition.trim() || null,
      volume: entry.volume.trim() || null,
      publisher_name: entry.publisherName.trim() || null,
      publisher_year: entry.publisherYear.trim() || null,
      publisher_place: entry.publisherPlace.trim() || null,
      subject_name: entry.subjectName.trim() || null,
      keyword: entry.keyword.trim() || null,
      not_applicable_fields: parsed.data.notApplicableFields ?? [],
    },
    p_verification_status: parsed.data.verificationStatus,
    p_link_barcode_mapping: Boolean(
      parsed.data.linkBarcodeMapping ||
        (parsed.data.verificationStatus === "verified" && parsed.data.rawScannedBarcode?.trim())
    ),
    p_overwrite_existing: parsed.data.overwriteExisting,
  };

  const hasExtendedProvenance = Boolean(
    parsed.data.fieldProvenance ||
      parsed.data.sourceReferences ||
      parsed.data.discoveryMethod
  );

  let { data, error } = await supabase.rpc(
    "save_book_copy_transaction",
    hasExtendedProvenance
      ? {
          ...baseRpcArgs,
          ...(parsed.data.fieldProvenance
            ? { p_field_provenance: parsed.data.fieldProvenance }
            : {}),
          ...(parsed.data.sourceReferences
            ? { p_source_references: parsed.data.sourceReferences }
            : {}),
          ...(parsed.data.discoveryMethod
            ? { p_discovery_method: parsed.data.discoveryMethod }
            : {}),
        }
      : baseRpcArgs
  );

  if (error?.message?.includes("Could not find the function") && hasExtendedProvenance) {
    ({ data, error } = await supabase.rpc("save_book_copy_transaction", baseRpcArgs));
  }

  if (error) {
    if (error.message.includes("DUPLICATE_ACCESSION")) {
      return NextResponse.json(
        {
          error: `Accession Number "${entry.accessionNumber}" already exists in the library catalogue.`,
          code: "DUPLICATE_ACCESSION",
        },
        { status: 409 }
      );
    }
    if (error.message.includes("books_metadata_source_check")) {
      return NextResponse.json(
        {
          error:
            "Please apply supabase/migrations/004_discovery_engine.sql (and 003) in your Supabase SQL Editor to store expanded AI/Search/OCR metadata sources.",
          code: "MIGRATION_REQUIRED",
        },
        { status: 500 }
      );
    }
    return NextResponse.json(
      { error: `Failed to save book record: ${error.message}` },
      { status: 500 }
    );
  }

  const savedResult = data as { book_id?: string; book_copy_id?: string } | null;

  // Persist extended bibliographic metadata columns when migration 008 is active (safe no-op otherwise)
  if (savedResult?.book_id) {
    try {
      const booksTable = auth.ctx.supabase.from("books");
      if (typeof booksTable?.update === "function") {
        await booksTable
          .update({
            editors: parsed.data.editors ?? [],
            translators: parsed.data.translators ?? [],
            series_name: parsed.data.seriesName ?? null,
            reprint_year: parsed.data.reprintYear ?? null,
            metadata_extraction_version: METADATA_EXTRACTION_VERSION,
          })
          .eq("id", savedResult.book_id);
      }
    } catch {
      // Non-fatal if migration 008 not applied yet or mock chain lacks update()
    }
  }

  // Record Permanent Correction Memory whenever the librarian modified AI/catalogue values
  // or verified a book record, and purge stale ISBN cache entries.
  const baseline = parsed.data.initialAiBaseline;
  const correctionDiffs = baseline
    ? computeCorrectionDiffs(
        {
          title: baseline.title,
          subtitle: baseline.subtitle,
          authors: baseline.authors ?? [],
          publisher_name: baseline.publisherName,
          publisher_year: baseline.publisherYear,
          publisher_place: baseline.publisherPlace,
          edition: baseline.edition,
          volume: baseline.volume,
          page_count: baseline.pageCount,
          isbn_13: baseline.isbn13,
          subjects: baseline.subjects ?? [],
          keywords: baseline.keywords ?? [],
        },
        {
          title: entry.title.trim(),
          subtitle: entry.subTitle.trim() || null,
          authors,
          publisher_name: entry.publisherName.trim() || null,
          publisher_year: entry.publisherYear.trim() || null,
          publisher_place: entry.publisherPlace.trim() || null,
          edition: entry.edition.trim() || null,
          volume: entry.volume.trim() || null,
          page_count: pageCount,
          isbn_13: isbn13,
          subjects,
          keywords,
        },
        baseline.source ?? parsed.data.metadataSource
      )
    : [];

  if (parsed.data.verificationStatus === "verified" || correctionDiffs.length > 0) {
    await savePermanentCorrectionMemory({
      supabase: auth.ctx.supabase,
      bookId: savedResult?.book_id ?? null,
      bookCopyId: savedResult?.book_copy_id ?? null,
      isbn13,
      edition: entry.edition.trim() || null,
      rawBarcode: parsed.data.rawScannedBarcode ?? null,
      corrections: correctionDiffs,
      actorId: auth.ctx.userId,
    });
  }

  // Invalidate any stale ISBN cache row once a librarian verifies and saves a book record
  // so subsequent scans retrieve the authoritative verified record from books/barcode_mappings.
  if (parsed.data.verificationStatus === "verified") {
    const cleanIsbn13 = entry.isbn13.replace(/[^0-9]/g, "");
    if (/^(978|979)\d{10}$/.test(cleanIsbn13)) {
      clearMemoryIsbnCache(cleanIsbn13);
      try {
        await auth.ctx.supabase.from("isbn_cache").delete().eq("isbn_13", cleanIsbn13);
      } catch {
        // Non-fatal in mock chains
      }
    }
  }

  return NextResponse.json({ success: true, result: data }, { status: 201 });
}

const bulkDeleteSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("delete_selected"),
    ids: z.array(z.string().trim().min(1).max(80)).min(1).max(500),
  }),
  z.object({
    action: z.literal("delete_all"),
    confirmText: z.literal("DELETE ALL"),
    clearIsbnCache: z.boolean().optional().default(true),
    clearScanHistory: z.boolean().optional().default(false),
  }),
]);

export async function DELETE(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const forbidden = requireRole(auth.ctx.profile, ["administrator"]);
  if (forbidden) return forbidden;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body." }, { status: 400 });
  }

  const parsed = bulkDeleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          "Invalid delete payload. Provide selected IDs or action='delete_all' with confirmText='DELETE ALL'.",
        details: parsed.error.flatten(),
      },
      { status: 400 }
    );
  }

  const { supabase, userId } = auth.ctx;

  if (parsed.data.action === "delete_selected") {
    const { error, result } = await deleteBookCopiesByIds(
      supabase,
      userId,
      parsed.data.ids
    );
    if (error) {
      return NextResponse.json(
        { error: `Failed to delete selected book copies: ${error}` },
        { status: 500 }
      );
    }
    return NextResponse.json({
      success: true,
      action: "delete_selected",
      deletedCount: result?.deletedCount ?? 0,
      deletedIds: result?.deletedIds ?? [],
      orphanedBooksRemoved: result?.orphanedBooksRemoved ?? 0,
    });
  }

  const allRes = await deleteAllBookCopies(supabase, userId, {
    clearIsbnCache: parsed.data.clearIsbnCache,
    clearScanHistory: parsed.data.clearScanHistory,
  });

  if (allRes.error) {
    return NextResponse.json(
      { error: `Failed to clear all book records: ${allRes.error}` },
      { status: 500 }
    );
  }

  return NextResponse.json({
    success: true,
    action: "delete_all",
    deletedCount: allRes.deletedCopiesCount ?? 0,
    deletedBooksCount: allRes.deletedBooksCount ?? 0,
  });
}
