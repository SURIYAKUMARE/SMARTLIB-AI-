import { NextResponse } from "next/server";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { parseImportFile } from "@/services/excelImportService";
import { validateAccessionNumber } from "@/lib/barcode/accession";
import { normalizeIsbn } from "@/services/isbnNormalizer";
import { normalizeTextList } from "@/lib/metadata/normalize";
import type { ExcelBookEntry } from "@/types";

export const runtime = "nodejs";

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB

export async function POST(request: Request) {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const contentType = request.headers.get("content-type") ?? "";
  const { supabase, userId } = auth.ctx;

  // Mode 1: Multipart upload for workbook preview / re-mapping
  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData();
    const file = formData.get("file");

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "No workbook file provided." }, { status: 400 });
    }

    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith(".xlsx") && !lowerName.endsWith(".csv")) {
      return NextResponse.json(
        { error: "Unsupported file format. Please upload an .xlsx or .csv file." },
        { status: 400 }
      );
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: "Uploaded file exceeds the 15 MB limit." },
        { status: 400 }
      );
    }

    const sheetName = formData.get("sheetName")?.toString() || undefined;
    const headerRowStr = formData.get("headerRow")?.toString();
    const headerRowOverride = headerRowStr ? Number(headerRowStr) || undefined : undefined;
    const mappingStr = formData.get("customMapping")?.toString();
    const customMapping = mappingStr
      ? (JSON.parse(mappingStr) as Record<number, keyof ExcelBookEntry | "">)
      : undefined;

    try {
      const arrayBuffer = await file.arrayBuffer();
      const preview = await parseImportFile(Buffer.from(arrayBuffer), file.name, {
        sheetName,
        headerRowOverride,
        customMapping,
      });

      const accessionNumbers = preview.rows
        .filter((r) => !r.isPlaceholder && r.entry.accessionNumber.trim() !== "")
        .map((r) => r.entry.accessionNumber.trim());

      const existingAccessions = new Set<string>();
      for (let i = 0; i < accessionNumbers.length; i += 400) {
        const chunk = accessionNumbers.slice(i, i + 400);
        const { data } = await supabase
          .from("book_copies")
          .select("accession_number")
          .in("accession_number", chunk);
        for (const row of data ?? []) {
          existingAccessions.add(row.accession_number as string);
        }
      }

      return NextResponse.json({
        ...preview,
        existingAccessions: Array.from(existingAccessions),
      });
    } catch (err) {
      return NextResponse.json(
        {
          error:
            err instanceof Error
              ? `Failed to read workbook: ${err.message}`
              : "Invalid or corrupted Excel workbook.",
        },
        { status: 400 }
      );
    }
  }

  // Mode 2: JSON commit of confirmed import rows
  let body: {
    filename?: string;
    worksheetName?: string;
    duplicatePolicy?: "skip" | "update";
    rows?: Array<{
      rowNumber: number;
      entry: ExcelBookEntry;
      action?: "import" | "update" | "skip";
    }>;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const rows = body.rows ?? [];
  if (!Array.isArray(rows) || rows.length === 0) {
    return NextResponse.json({ error: "No rows selected for import." }, { status: 400 });
  }

  const duplicatePolicy = body.duplicatePolicy ?? "skip";
  let importedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let errorCount = 0;
  const errors: Array<{ rowNumber: number; accessionNumber: string; message: string }> = [];

  for (const row of rows) {
    if (row.action === "skip") {
      skippedCount++;
      continue;
    }

    const entry = row.entry;
    const accCheck = validateAccessionNumber(entry.accessionNumber ?? "");
    if (!accCheck.valid) {
      errorCount++;
      errors.push({
        rowNumber: row.rowNumber,
        accessionNumber: entry.accessionNumber ?? "",
        message: accCheck.error ?? "Invalid Accession Number",
      });
      continue;
    }

    if (!entry.title?.trim()) {
      errorCount++;
      errors.push({
        rowNumber: row.rowNumber,
        accessionNumber: accCheck.value,
        message: "Title is required",
      });
      continue;
    }

    let isbn13: string | null = null;
    let isbn10: string | null = null;
    if (entry.isbn13?.trim()) {
      const norm = normalizeIsbn(entry.isbn13);
      if (norm.isValid && norm.isbn13) {
        isbn13 = norm.isbn13;
        isbn10 = norm.isbn10;
      } else {
        isbn13 = entry.isbn13.trim();
      }
    }

    const authors = normalizeTextList([entry.author1, entry.auth2, entry.auth3]);
    const subjects = normalizeTextList([entry.subjectName]);
    const keywords = normalizeTextList(
      (entry.keyword ?? "")
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean)
    );
    const pageNum = entry.page?.trim() ? Number(entry.page.trim()) : null;
    const priceNum = entry.price?.trim() ? Number(entry.price.trim()) : null;
    const allowOverwrite = row.action === "update" || duplicatePolicy === "update";

    const { data, error } = await supabase.rpc("save_book_copy_transaction", {
      p_accession_number: accCheck.value,
      p_isbn_13: isbn13,
      p_isbn_10: isbn10,
      p_title: entry.title.trim(),
      p_subtitle: entry.subTitle?.trim() || null,
      p_authors: authors,
      p_page_count: pageNum && Number.isInteger(pageNum) && pageNum > 0 ? pageNum : null,
      p_edition: entry.edition?.trim() || null,
      p_volume: entry.volume?.trim() || null,
      p_publisher_name: entry.publisherName?.trim() || null,
      p_publisher_year: entry.publisherYear?.trim() || null,
      p_publisher_place: entry.publisherPlace?.trim() || null,
      p_subjects: subjects,
      p_keywords: keywords,
      p_description: null,
      p_language: null,
      p_cover_url: null,
      p_metadata_source: "excel_import",
      p_field_sources: { title: "excel_import" },
      p_raw_scanned_barcode: isbn13,
      p_detected_format: isbn13 ? "ISBN-13" : null,
      p_scanner_mode: "manual",
      p_call_number: entry.callNumber?.trim() || null,
      p_price: priceNum !== null && !Number.isNaN(priceNum) && priceNum >= 0 ? priceNum : null,
      p_department: entry.department?.trim() || null,
      p_location: entry.location?.trim() || null,
      p_book_type: entry.bookType === "Book" || entry.bookType === "Ref" ? entry.bookType : null,
      p_bill_number: entry.billNumber?.trim() || null,
      p_bill_date:
        entry.billDate && /^\d{4}-\d{2}-\d{2}$/.test(entry.billDate.trim())
          ? entry.billDate.trim()
          : null,
      p_date_of_entry:
        entry.dateOfEntry && /^\d{4}-\d{2}-\d{2}$/.test(entry.dateOfEntry.trim())
          ? entry.dateOfEntry.trim()
          : new Date().toISOString().slice(0, 10),
      p_state: entry.state?.trim() || null,
      p_copy_overrides: {},
      p_verification_status: "verified",
      p_link_barcode_mapping: false,
      p_overwrite_existing: allowOverwrite,
    });

    if (error) {
      if (error.message.includes("DUPLICATE_ACCESSION") && duplicatePolicy === "skip") {
        skippedCount++;
      } else {
        errorCount++;
        errors.push({
          rowNumber: row.rowNumber,
          accessionNumber: accCheck.value,
          message: error.message,
        });
      }
      continue;
    }

    const updated = Boolean((data as { updated?: boolean } | null)?.updated);
    if (updated) {
      updatedCount++;
    } else {
      importedCount++;
    }
  }

  await supabase.from("import_batches").insert({
    filename: body.filename ?? "import.xlsx",
    worksheet_name: body.worksheetName ?? "Sheet1",
    total_rows: rows.length,
    imported_count: importedCount,
    updated_count: updatedCount,
    skipped_count: skippedCount,
    error_count: errorCount,
    errors,
    imported_by: userId,
  });

  await supabase.from("audit_logs").insert({
    actor_id: userId,
    action: "excel_import",
    entity_type: "import_batch",
    details: {
      filename: body.filename ?? "import.xlsx",
      importedCount,
      updatedCount,
      skippedCount,
      errorCount,
    },
  });

  return NextResponse.json({
    success: true,
    totalRows: rows.length,
    importedCount,
    updatedCount,
    skippedCount,
    errorCount,
    errors,
  });
}
