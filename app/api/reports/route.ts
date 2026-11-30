import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { getCurrentDateInTimezone } from "@/lib/excel/constants";
import type { BookCopyRecord } from "@/types";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const { supabase } = auth.ctx;
  const { searchParams } = new URL(request.url);
  const reportType = searchParams.get("reportType") ?? "summary";
  const format = searchParams.get("format") ?? "json";

  const { data: libSettings } = await supabase
    .from("user_settings")
    .select("default_timezone")
    .eq("scope", "library")
    .maybeSingle();

  const timezone = libSettings?.default_timezone || "Asia/Kolkata";
  const todayStr = getCurrentDateInTimezone(timezone);

  const weekAgo = new Date();
  weekAgo.setDate(weekAgo.getDate() - 7);
  const weekStartStr = weekAgo.toISOString().slice(0, 10);

  const monthStartStr = `${todayStr.slice(0, 7)}-01`;

  const allCopies: BookCopyRecord[] = [];
  let offset = 0;
  const batchSize = 1000;
  while (true) {
    const { data, error } = await supabase
      .from("book_copies")
      .select("*, book:books(*)")
      .order("date_of_entry", { ascending: false })
      .range(offset, offset + batchSize - 1);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    const batch = (data ?? []) as BookCopyRecord[];
    allCopies.push(...batch);
    if (batch.length < batchSize) break;
    offset += batchSize;
  }

  const { data: failedScans } = await supabase
    .from("scan_history")
    .select("*")
    .in("scan_result", ["not_found", "invalid_barcode", "unmapped_barcode", "api_error"])
    .order("scanned_at", { ascending: false })
    .limit(500);

  const departmentMap = new Map<string, { count: number; value: number }>();
  const publisherMap = new Map<string, { count: number }>();
  const locationMap = new Map<string, { count: number }>();
  const isbnGroupMap = new Map<string, { isbn13: string; title: string; copies: string[] }>();

  let dailyCount = 0;
  let weeklyCount = 0;
  let monthlyCount = 0;
  let totalVerifiedPurchaseValue = 0;
  let verifiedPriceCount = 0;
  const pendingRows: BookCopyRecord[] = [];

  for (const copy of allCopies) {
    const entryDate = copy.date_of_entry?.slice(0, 10) ?? "";
    if (entryDate === todayStr) dailyCount++;
    if (entryDate >= weekStartStr) weeklyCount++;
    if (entryDate >= monthStartStr) monthlyCount++;

    const price = copy.price !== null && copy.price !== undefined ? Number(copy.price) : null;
    if (price !== null && !Number.isNaN(price) && copy.verification_status === "verified") {
      totalVerifiedPurchaseValue += price;
      verifiedPriceCount++;
    }

    const dept = copy.department?.trim() || "Unassigned";
    const dEntry = departmentMap.get(dept) ?? { count: 0, value: 0 };
    dEntry.count += 1;
    if (price !== null && !Number.isNaN(price)) dEntry.value += price;
    departmentMap.set(dept, dEntry);

    const pub = copy.book?.publisher_name?.trim() || "Unspecified";
    const pEntry = publisherMap.get(pub) ?? { count: 0 };
    pEntry.count += 1;
    publisherMap.set(pub, pEntry);

    const loc = copy.location?.trim() || "Unassigned";
    const lEntry = locationMap.get(loc) ?? { count: 0 };
    lEntry.count += 1;
    locationMap.set(loc, lEntry);

    if (copy.verification_status === "pending_verification") {
      pendingRows.push(copy);
    }

    const isbn13 = copy.book?.isbn_13;
    if (isbn13) {
      const existing = isbnGroupMap.get(isbn13) ?? {
        isbn13,
        title: copy.book?.title ?? "",
        copies: [],
      };
      existing.copies.push(copy.accession_number);
      isbnGroupMap.set(isbn13, existing);
    }
  }

  const departmentInventory = Array.from(departmentMap.entries())
    .map(([department, info]) => ({
      department,
      count: info.count,
      totalValue: Number(info.value.toFixed(2)),
    }))
    .sort((a, b) => b.count - a.count);

  const publisherInventory = Array.from(publisherMap.entries())
    .map(([publisher, info]) => ({ publisher, count: info.count }))
    .sort((a, b) => b.count - a.count);

  const locationInventory = Array.from(locationMap.entries())
    .map(([location, info]) => ({ location, count: info.count }))
    .sort((a, b) => b.count - a.count);

  const duplicateIsbnCopies = Array.from(isbnGroupMap.values())
    .filter((g) => g.copies.length > 1)
    .map((g) => ({
      isbn13: g.isbn13,
      title: g.title,
      copyCount: g.copies.length,
      accessionNumbers: g.copies,
    }))
    .sort((a, b) => b.copyCount - a.copyCount);

  if (format === "xlsx") {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Report");

    const appendHeader = (cols: string[]) => {
      const row = ws.addRow(cols);
      row.font = { bold: true };
    };

    if (reportType === "department") {
      appendHeader(["Department", "Total Copies", "Purchase Value"]);
      departmentInventory.forEach((d) => ws.addRow([d.department, d.count, d.totalValue]));
    } else if (reportType === "publisher") {
      appendHeader(["Publisher", "Total Copies"]);
      publisherInventory.forEach((p) => ws.addRow([p.publisher, p.count]));
    } else if (reportType === "location") {
      appendHeader(["Location", "Total Copies"]);
      locationInventory.forEach((l) => ws.addRow([l.location, l.count]));
    } else if (reportType === "pending_verification") {
      appendHeader(["Accession Number", "Title", "ISBN 13", "Department", "Date of Entry"]);
      pendingRows.forEach((r) =>
        ws.addRow([
          r.accession_number,
          r.book?.title ?? "",
          r.book?.isbn_13 ?? "",
          r.department ?? "",
          r.date_of_entry,
        ])
      );
    } else if (reportType === "duplicate_isbn") {
      appendHeader(["ISBN 13", "Title", "Copy Count", "Accession Numbers"]);
      duplicateIsbnCopies.forEach((g) =>
        ws.addRow([g.isbn13, g.title, g.copyCount, g.accessionNumbers.join(", ")])
      );
    } else if (reportType === "failed_lookups") {
      appendHeader(["Timestamp", "Accession Number", "Barcode", "Mode", "Result", "Error"]);
      (failedScans ?? []).forEach((s) =>
        ws.addRow([
          s.scanned_at,
          s.accession_number ?? "",
          s.raw_barcode,
          s.scanner_mode,
          s.scan_result,
          s.error_message ?? "",
        ])
      );
    } else {
      appendHeader(["Metric", "Value"]);
      ws.addRow(["Daily Entries (" + todayStr + ")", dailyCount]);
      ws.addRow(["Weekly Entries (Since " + weekStartStr + ")", weeklyCount]);
      ws.addRow(["Monthly Entries (Since " + monthStartStr + ")", monthlyCount]);
      ws.addRow(["Total Physical Copies", allCopies.length]);
      ws.addRow(["Verified Purchase Value", Number(totalVerifiedPurchaseValue.toFixed(2))]);
      ws.addRow(["Pending Verification Count", pendingRows.length]);
      ws.addRow(["Multi-Copy ISBN Titles", duplicateIsbnCopies.length]);
      ws.addRow(["Failed Barcode Lookups", (failedScans ?? []).length]);
    }

    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="SmartLib_Report_${reportType}_${todayStr}.xlsx"`,
      },
    });
  }

  return NextResponse.json({
    periodMetrics: {
      todayDate: todayStr,
      dailyCount,
      weeklyCount,
      monthlyCount,
      totalCopies: allCopies.length,
      totalVerifiedPurchaseValue: Number(totalVerifiedPurchaseValue.toFixed(2)),
      verifiedPriceCount,
    },
    departmentInventory,
    publisherInventory,
    locationInventory,
    pendingVerification: pendingRows.slice(0, 100),
    pendingVerificationTotal: pendingRows.length,
    duplicateIsbnCopies,
    failedLookups: failedScans ?? [],
  });
}
