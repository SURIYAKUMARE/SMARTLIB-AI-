import { NextResponse } from "next/server";
import { getAuthenticatedContext, requireRole } from "@/lib/auth/session";
import { deleteAllScanHistory, deleteScanHistoryByIds } from "@/lib/db/scanDeletion";
import { z } from "zod";

const scanLogSchema = z.object({
  accessionNumber: z.string().trim().max(64).nullable().optional(),
  rawBarcode: z.string().trim().min(1).max(255),
  detectedFormat: z.string().trim().max(50).nullable().optional(),
  normalizedIsbn13: z.string().trim().max(32).nullable().optional(),
  normalizedIsbn10: z.string().trim().max(16).nullable().optional(),
  bookId: z.string().uuid().nullable().optional(),
  bookCopyId: z.string().uuid().nullable().optional(),
  bookTitle: z.string().trim().max(500).nullable().optional(),
  scannerMode: z.enum(["camera", "hardware", "manual", "bulk", "test"]),
  metadataSource: z.string().trim().max(50).nullable().optional(),
  scanResult: z.enum([
    "matched",
    "not_found",
    "invalid_barcode",
    "duplicate_accession",
    "unmapped_barcode",
    "api_error",
    "saved",
  ]),
  verificationStatus: z.string().trim().max(50).nullable().optional(),
  errorMessage: z.string().trim().max(500).nullable().optional(),
});

export async function GET(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const { supabase } = auth.ctx;
  const { searchParams } = new URL(request.url);
  const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
  const pageSize = Math.min(100, Math.max(1, Number(searchParams.get("pageSize") ?? "30") || 30));
  const search = searchParams.get("search")?.trim() ?? "";
  const scannerMode = searchParams.get("scannerMode")?.trim() ?? "";
  const scanResult = searchParams.get("scanResult")?.trim() ?? "";
  const dateFrom = searchParams.get("dateFrom")?.trim() ?? "";
  const dateTo = searchParams.get("dateTo")?.trim() ?? "";

  let query = supabase
    .from("scan_history")
    .select("*, staff:profiles!scan_history_scanned_by_fkey(full_name, email)", {
      count: "exact",
    });

  if (scannerMode) query = query.eq("scanner_mode", scannerMode);
  if (scanResult) query = query.eq("scan_result", scanResult);
  if (dateFrom) query = query.gte("scanned_at", `${dateFrom}T00:00:00Z`);
  if (dateTo) query = query.lte("scanned_at", `${dateTo}T23:59:59Z`);
  if (search) {
    const escaped = search.replace(/[%_,]/g, "");
    query = query.or(
      `accession_number.ilike.%${escaped}%,raw_barcode.ilike.%${escaped}%,normalized_isbn_13.ilike.%${escaped}%,book_title.ilike.%${escaped}%`
    );
  }

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  const { data, count, error } = await query
    .order("scanned_at", { ascending: false })
    .range(from, to);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const items = (data ?? []).map((row) => {
    const staff = (row as unknown as { staff?: { full_name?: string; email?: string } | null })
      .staff;
    return {
      ...row,
      staff_name: staff?.full_name || staff?.email || "Staff",
    };
  });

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
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = scanLogSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const d = parsed.data;
  const { supabase, userId } = auth.ctx;

  const { data, error } = await supabase
    .from("scan_history")
    .insert({
      accession_number: d.accessionNumber ?? null,
      raw_barcode: d.rawBarcode,
      detected_format: d.detectedFormat ?? null,
      normalized_isbn_13: d.normalizedIsbn13 ?? null,
      normalized_isbn_10: d.normalizedIsbn10 ?? null,
      book_id: d.bookId ?? null,
      book_copy_id: d.bookCopyId ?? null,
      book_title: d.bookTitle ?? null,
      scanner_mode: d.scannerMode,
      metadata_source: d.metadataSource ?? null,
      scan_result: d.scanResult,
      verification_status: d.verificationStatus ?? null,
      error_message: d.errorMessage ?? null,
      scanned_by: userId,
    })
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true, scan: data }, { status: 201 });
}

const deleteScansSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("delete_selected"),
    ids: z.array(z.string().trim().min(1).max(80)).min(1).max(500),
  }),
  z.object({
    action: z.literal("delete_all"),
    confirmText: z.literal("DELETE ALL"),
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

  const parsed = deleteScansSchema.safeParse(body);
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
    const res = await deleteScanHistoryByIds(supabase, userId, parsed.data.ids);
    if (res.error) {
      return NextResponse.json({ error: res.error }, { status: res.statusCode ?? 500 });
    }
    return NextResponse.json({
      success: true,
      action: "delete_selected",
      deletedCount: res.result?.deletedCount ?? 0,
      deletedIds: res.result?.deletedIds ?? [],
    });
  }

  const allRes = await deleteAllScanHistory(supabase, userId);
  if (allRes.error) {
    return NextResponse.json({ error: allRes.error }, { status: allRes.statusCode ?? 500 });
  }

  return NextResponse.json({
    success: true,
    action: "delete_all",
    deletedCount: allRes.deletedCount ?? 0,
  });
}
