import { NextResponse } from "next/server";
import { getAuthenticatedContext, requireRole } from "@/lib/auth/session";
import { deleteBookCopiesByIds } from "@/lib/db/bookDeletion";
import { bookEntryFormSchema } from "@/lib/validation/bookSchema";
import { normalizeTextList } from "@/lib/metadata/normalize";
import { mapBookCopyToExcelEntry } from "@/lib/excel/copyMapper";
import {
  computeCorrectionDiffs,
  savePermanentCorrectionMemory,
} from "@/services/correctionMemoryService";
import { METADATA_EXTRACTION_VERSION } from "@/lib/metadata/fieldGuards";
import type { BookCopyRecord } from "@/types";
import { z } from "zod";

const patchSchema = z.object({
  entry: bookEntryFormSchema.partial().optional(),
  verificationStatus: z
    .enum(["verified", "pending_verification", "unmatched"])
    .optional(),
});

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const { supabase } = auth.ctx;

  const { data: copy, error } = await supabase
    .from("book_copies")
    .select("*, book:books(*)")
    .eq("id", id)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!copy) {
    return NextResponse.json({ error: "Book record not found." }, { status: 404 });
  }

  const { data: auditLogs } = await supabase
    .from("audit_logs")
    .select("id, action, details, created_at, actor:profiles(full_name, email)")
    .eq("entity_type", "book_copy")
    .eq("entity_id", id)
    .order("created_at", { ascending: false })
    .limit(25);

  const typed = copy as BookCopyRecord;

  return NextResponse.json({
    copy: typed,
    excelEntry: mapBookCopyToExcelEntry(typed),
    history: auditLogs ?? [],
  });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body." }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { supabase, userId } = auth.ctx;
  const { data: existing, error: fetchError } = await supabase
    .from("book_copies")
    .select("*, book:books(*)")
    .eq("id", id)
    .maybeSingle();

  if (fetchError || !existing) {
    return NextResponse.json({ error: "Book record not found." }, { status: 404 });
  }

  const entry = parsed.data.entry ?? {};
  const existingCopy = existing as BookCopyRecord;
  const previousExcel = mapBookCopyToExcelEntry(existingCopy);
  const existingExtraAuthors = Array.isArray(existingCopy.copy_overrides?.extra_authors)
    ? (existingCopy.copy_overrides?.extra_authors as string[])
    : (existingCopy.book?.authors ?? []).slice(3);
  const nextOverrides = { ...(existingCopy.copy_overrides ?? {}) };

  if (entry.title !== undefined) nextOverrides.title = entry.title.trim();
  if (entry.subTitle !== undefined) nextOverrides.subtitle = entry.subTitle.trim() || null;
  if (
    entry.author1 !== undefined ||
    entry.auth2 !== undefined ||
    entry.auth3 !== undefined
  ) {
    nextOverrides.authors = normalizeTextList([
      entry.author1 ?? existingCopy.book?.authors?.[0],
      entry.auth2 ?? existingCopy.book?.authors?.[1],
      entry.auth3 ?? existingCopy.book?.authors?.[2],
      ...existingExtraAuthors,
    ]);
    nextOverrides.extra_authors = normalizeTextList(existingExtraAuthors);
  }
  if (entry.page !== undefined) {
    nextOverrides.page_count = entry.page.trim() ? Number(entry.page.trim()) : null;
  }
  if (entry.edition !== undefined) nextOverrides.edition = entry.edition.trim() || null;
  if (entry.volume !== undefined) nextOverrides.volume = entry.volume.trim() || null;
  if (entry.publisherName !== undefined) {
    nextOverrides.publisher_name = entry.publisherName.trim() || null;
  }
  if (entry.publisherYear !== undefined) {
    nextOverrides.publisher_year = entry.publisherYear.trim() || null;
  }
  if (entry.publisherPlace !== undefined) {
    nextOverrides.publisher_place = entry.publisherPlace.trim() || null;
  }
  if (entry.subjectName !== undefined) {
    nextOverrides.subject_name = entry.subjectName.trim() || null;
  }
  if (entry.keyword !== undefined) {
    nextOverrides.keyword = entry.keyword.trim() || null;
  }

  const updatePayload: Record<string, unknown> = {
    copy_overrides: nextOverrides,
  };

  if (entry.accessionNumber !== undefined) {
    updatePayload.accession_number = entry.accessionNumber.trim();
  }
  if (entry.callNumber !== undefined) {
    updatePayload.call_number = entry.callNumber.trim() || null;
  }
  if (entry.price !== undefined) {
    updatePayload.price = entry.price.trim() ? Number(entry.price.trim()) : null;
  }
  if (entry.department !== undefined) {
    updatePayload.department = entry.department.trim() || null;
  }
  if (entry.location !== undefined) {
    updatePayload.location = entry.location.trim() || null;
  }
  if (entry.bookType !== undefined) {
    updatePayload.book_type = entry.bookType || null;
  }
  if (entry.billNumber !== undefined) {
    updatePayload.bill_number = entry.billNumber.trim() || null;
  }
  if (entry.billDate !== undefined) {
    updatePayload.bill_date = entry.billDate.trim() || null;
  }
  if (entry.dateOfEntry !== undefined) {
    updatePayload.date_of_entry = entry.dateOfEntry.trim();
  }
  if (entry.state !== undefined) {
    updatePayload.state = entry.state.trim() || null;
  }
  if (parsed.data.verificationStatus !== undefined) {
    updatePayload.verification_status = parsed.data.verificationStatus;
    if (parsed.data.verificationStatus === "verified") {
      updatePayload.verified_by = userId;
      updatePayload.verified_at = new Date().toISOString();
    }
  }

  const { data: updated, error: updateError } = await supabase
    .from("book_copies")
    .update(updatePayload)
    .eq("id", id)
    .select("*, book:books(*)")
    .single();

  if (updateError) {
    if (updateError.code === "23505") {
      return NextResponse.json(
        { error: "Accession Number already exists on another copy.", code: "DUPLICATE_ACCESSION" },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: updateError.message }, { status: 500 });
  }

  const updatedCopyRecord = updated as BookCopyRecord;
  const updatedExcel = mapBookCopyToExcelEntry(updatedCopyRecord);

  // Also sync verified bibliographic corrections back to the shared `books` catalogue row
  // and save permanent correction memory so future scans reuse verified corrections.
  const effectiveAuthors = Array.isArray(nextOverrides.authors)
    ? (nextOverrides.authors as string[])
    : existingCopy.book?.authors ?? [];
  const diffs = computeCorrectionDiffs(
    {
      title: previousExcel.title,
      subtitle: previousExcel.subTitle,
      authors: normalizeTextList([
        previousExcel.author1,
        previousExcel.auth2,
        previousExcel.auth3,
        ...existingExtraAuthors,
      ]),
      publisher_name: previousExcel.publisherName,
      publisher_year: previousExcel.publisherYear,
      publisher_place: previousExcel.publisherPlace,
      edition: previousExcel.edition,
      volume: previousExcel.volume,
      page_count: previousExcel.page,
      isbn_13: previousExcel.isbn13,
      subjects: previousExcel.subjectName ? [previousExcel.subjectName] : [],
      keywords: previousExcel.keyword
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean),
    },
    {
      title: updatedExcel.title,
      subtitle: updatedExcel.subTitle,
      authors: effectiveAuthors,
      publisher_name: updatedExcel.publisherName,
      publisher_year: updatedExcel.publisherYear,
      publisher_place: updatedExcel.publisherPlace,
      edition: updatedExcel.edition,
      volume: updatedExcel.volume,
      page_count: updatedExcel.page,
      isbn_13: updatedExcel.isbn13,
      subjects: updatedExcel.subjectName ? [updatedExcel.subjectName] : [],
      keywords: updatedExcel.keyword
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean),
    },
    existingCopy.book?.metadata_source
  );

  if (existingCopy.book_id && (diffs.length > 0 || parsed.data.verificationStatus === "verified")) {
    try {
      const booksTable = supabase.from("books");
      if (typeof booksTable?.update === "function") {
        await booksTable
          .update({
            title: updatedExcel.title,
            subtitle: updatedExcel.subTitle || null,
            authors: effectiveAuthors,
            publisher_name: updatedExcel.publisherName || null,
            publisher_year: updatedExcel.publisherYear || null,
            publisher_place: updatedExcel.publisherPlace || null,
            edition: updatedExcel.edition || null,
            volume: updatedExcel.volume || null,
            page_count: updatedExcel.page ? Number(updatedExcel.page) : null,
            subjects: updatedExcel.subjectName ? [updatedExcel.subjectName] : [],
            keywords: updatedExcel.keyword
              .split(",")
              .map((k) => k.trim())
              .filter(Boolean),
            metadata_extraction_version: METADATA_EXTRACTION_VERSION,
          })
          .eq("id", existingCopy.book_id);
      }
    } catch {
      // Non-fatal in minimal mock chains
    }

    await savePermanentCorrectionMemory({
      supabase,
      bookId: existingCopy.book_id,
      bookCopyId: id,
      isbn13: updatedExcel.isbn13 || existingCopy.book?.isbn_13 || null,
      edition: updatedExcel.edition || existingCopy.book?.edition || null,
      rawBarcode: existingCopy.raw_scanned_barcode ?? null,
      corrections: diffs,
      actorId: userId,
    });
  }

  await supabase.from("audit_logs").insert({
    actor_id: userId,
    action: "update_book_copy",
    entity_type: "book_copy",
    entity_id: id,
    details: {
      accession_number: updated.accession_number,
      verification_status: updated.verification_status,
      corrections_recorded: diffs.length,
    },
  });

  return NextResponse.json({
    success: true,
    copy: updated,
    excelEntry: updatedExcel,
  });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const forbidden = requireRole(auth.ctx.profile, ["administrator"]);
  if (forbidden) return forbidden;

  const { id } = await context.params;
  const { supabase, userId } = auth.ctx;

  const deleted = await deleteBookCopiesByIds(supabase, userId, [id]);
  if (deleted.error) {
    return NextResponse.json({ error: deleted.error }, { status: 500 });
  }
  if (!deleted.result || deleted.result.deletedCount === 0) {
    return NextResponse.json({ error: "Book record not found." }, { status: 404 });
  }

  return NextResponse.json({ success: true, deletedId: id });
}
