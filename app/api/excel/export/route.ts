import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { mapBookCopyToExcelEntry } from "@/lib/excel/copyMapper";
import { generateExportWorkbook } from "@/services/excelExportService";
import { getCurrentDateInTimezone } from "@/lib/excel/constants";
import { bookEntryFormSchema } from "@/lib/validation/bookSchema";
import type { BookCopyRecord, ExcelBookEntry } from "@/types";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const { supabase, userId } = auth.ctx;
  const { searchParams } = new URL(request.url);

  const filter = searchParams.get("filter") ?? "all";
  const idsParam = searchParams.get("ids") ?? "";
  const department = searchParams.get("department")?.trim() ?? "";
  const dateFrom = searchParams.get("dateFrom")?.trim() ?? "";
  const dateTo = searchParams.get("dateTo")?.trim() ?? "";

  const { data: libSettings } = await supabase
    .from("user_settings")
    .select("default_timezone")
    .eq("scope", "library")
    .maybeSingle();

  const timezone = libSettings?.default_timezone || "Asia/Kolkata";
  const todayDate = getCurrentDateInTimezone(timezone);

  const allEntries: ExcelBookEntry[] = [];
  const batchSize = 1000;
  let offset = 0;

  while (true) {
    let query = supabase
      .from("book_copies")
      .select("*, book:books(*)")
      .order("date_of_entry", { ascending: true })
      .order("accession_number", { ascending: true })
      .range(offset, offset + batchSize - 1);

    if (filter === "selected" && idsParam) {
      const ids = idsParam
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      if (ids.length === 0) break;
      query = query.in("id", ids);
    } else if (filter === "today") {
      query = query.eq("date_of_entry", todayDate);
    } else if (filter === "department" && department) {
      query = query.eq("department", department);
    } else if (filter === "date_range") {
      if (dateFrom) query = query.gte("date_of_entry", dateFrom);
      if (dateTo) query = query.lte("date_of_entry", dateTo);
    } else if (filter === "verified") {
      query = query.eq("verification_status", "verified");
    } else if (filter === "pending") {
      query = query.eq("verification_status", "pending_verification");
    }

    const { data, error } = await query;
    if (error) {
      return NextResponse.json(
        { error: `Failed to fetch books for export: ${error.message}` },
        { status: 500 }
      );
    }

    const rows = (data ?? []) as BookCopyRecord[];
    for (const row of rows) {
      allEntries.push(mapBookCopyToExcelEntry(row));
    }

    if (rows.length < batchSize) break;
    offset += batchSize;
  }

  try {
    const exported = await generateExportWorkbook(allEntries, { timezone });

    await supabase.from("export_history").insert({
      filename: exported.filename,
      filter_type: filter,
      filter_params: { department, dateFrom, dateTo, selectedCount: idsParam ? idsParam.split(",").length : 0 },
      record_count: exported.recordCount,
      exported_by: userId,
    });

    await supabase.from("audit_logs").insert({
      actor_id: userId,
      action: "excel_export",
      entity_type: "export_history",
      details: {
        filename: exported.filename,
        filter,
        recordCount: exported.recordCount,
      },
    });

    return new NextResponse(new Uint8Array(exported.buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${exported.filename}"`,
        "X-Record-Count": String(exported.recordCount),
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? `Excel export failed: ${err.message}`
            : "Excel export failed",
      },
      { status: 500 }
    );
  }
}

const batchExportSchema = z.object({
  entries: z.array(bookEntryFormSchema).min(1).max(2000),
});

export async function POST(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = batchExportSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid batch export payload.", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const exported = await generateExportWorkbook(parsed.data.entries, {
      timezone: "Asia/Kolkata",
    });
    return new NextResponse(new Uint8Array(exported.buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${exported.filename}"`,
        "X-Record-Count": String(exported.recordCount),
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? `Batch Excel export failed: ${err.message}`
            : "Batch Excel export failed",
      },
      { status: 500 }
    );
  }
}
