import { NextResponse } from "next/server";
import { getAuthenticatedContext, requireRole } from "@/lib/auth/session";
import { bookEntryFormSchema } from "@/lib/validation/bookSchema";
import { normalizeTextList } from "@/lib/metadata/normalize";
import { mapBookCopyToExcelEntry } from "@/lib/excel/copyMapper";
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
    ]);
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

  await supabase.from("audit_logs").insert({
    actor_id: userId,
    action: "update_book_copy",
    entity_type: "book_copy",
    entity_id: id,
    details: {
      accession_number: updated.accession_number,
      verification_status: updated.verification_status,
    },
  });

  return NextResponse.json({
    success: true,
    copy: updated,
    excelEntry: mapBookCopyToExcelEntry(updated as BookCopyRecord),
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

  const { data: existing } = await supabase
    .from("book_copies")
    .select("id, accession_number, book_id")
    .eq("id", id)
    .maybeSingle();

  if (!existing) {
    return NextResponse.json({ error: "Book record not found." }, { status: 404 });
  }

  const { error } = await supabase.from("book_copies").delete().eq("id", id);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  await supabase.from("audit_logs").insert({
    actor_id: userId,
    action: "delete_book_copy",
    entity_type: "book_copy",
    entity_id: id,
    details: { accession_number: existing.accession_number },
  });

  return NextResponse.json({ success: true, deletedId: id });
}
