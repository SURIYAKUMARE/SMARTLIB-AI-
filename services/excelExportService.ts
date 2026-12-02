import fs from "fs";
import path from "path";
import ExcelJS from "exceljs";
import type { ExcelBookEntry } from "@/types";
import {
  EXACT_EXCEL_HEADERS,
  EXCEL_TEMPLATE_SHEET_NAMES,
  getCurrentDateInTimezone,
  MISSING_BOOK_VALUE,
  normalizeBookFieldValue,
} from "@/lib/excel/constants";

export interface ExportWorkbookOptions {
  timezone?: string;
  templatePath?: string;
}

export interface ExportWorkbookResult {
  buffer: Buffer;
  filename: string;
  recordCount: number;
}

export function resolveTemplatePath(customPath?: string): string {
  if (customPath && fs.existsSync(customPath)) {
    return customPath;
  }
  const primary = path.join(process.cwd(), "templates", "book template.xlsx");
  if (fs.existsSync(primary)) {
    return primary;
  }
  const fallback = path.join(process.cwd(), "book template.xlsx");
  if (fs.existsSync(fallback)) {
    return fallback;
  }
  throw new Error(
    "Original Excel template `book template.xlsx` was not found in templates/ or project root."
  );
}

/**
 * Generates an Excel workbook (.xlsx) from the untouched original `book template.xlsx`.
 * Preserves Sheet1, Sheet2, Sheet3, blank Row 1, exact 24 Row 2 headers & column order,
 * removes placeholder rows 3 & 4, and writes records starting at Row 3.
 */
export async function generateExportWorkbook(
  records: ExcelBookEntry[],
  options: ExportWorkbookOptions = {}
): Promise<ExportWorkbookResult> {
  const templatePath = resolveTemplatePath(options.templatePath);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(templatePath);

  for (const expectedSheet of EXCEL_TEMPLATE_SHEET_NAMES) {
    if (!workbook.getWorksheet(expectedSheet)) {
      throw new Error(`Invalid Excel template: missing worksheet "${expectedSheet}".`);
    }
  }

  const sheet1 = workbook.getWorksheet("Sheet1")!;

  // Verify Row 2 headers match the exact 24 original column headers
  const headerRow = sheet1.getRow(2);
  EXACT_EXCEL_HEADERS.forEach((expectedHeader, index) => {
    const actualValue = String(headerRow.getCell(index + 1).value ?? "");
    if (actualValue !== expectedHeader) {
      throw new Error(
        `Template header mismatch at column ${index + 1}: expected "${expectedHeader}", got "${actualValue}".`
      );
    }
  });

  // Remove existing placeholder rows (Row 3 and Row 4) without touching Row 1 or Row 2
  const rowsToDelete = Math.max(0, sheet1.rowCount - 2);
  if (rowsToDelete > 0) {
    sheet1.spliceRows(3, rowsToDelete);
  }

  // Write completed book records starting at Row 3
  records.forEach((entry, idx) => {
    const rowNumber = 3 + idx;
    const row = sheet1.getRow(rowNumber);

    const setTextCell = (col: number, val: string) => {
      const trimmed = normalizeBookFieldValue(val);
      const cell = row.getCell(col);
      cell.value = trimmed || MISSING_BOOK_VALUE;
      cell.numFmt = "@";
      cell.font = { name: "Calibri", size: 11 };
    };

    const setDateCell = (col: number, val: string) => {
      const trimmed = normalizeBookFieldValue(val);
      const cell = row.getCell(col);
      cell.value = trimmed ? trimmed.slice(0, 10) : MISSING_BOOK_VALUE;
      cell.numFmt = "@";
      cell.font = { name: "Calibri", size: 11 };
    };

    // 1. Accession Number (text, preserves leading zeros)
    setTextCell(1, entry.accessionNumber);
    // 2. Title
    setTextCell(2, entry.title);
    // 3. Sub-Title
    setTextCell(3, entry.subTitle);
    // 4. Author 1
    setTextCell(4, entry.author1);
    // 5. Auth 2
    setTextCell(5, entry.auth2);
    // 6. Auth 3
    setTextCell(6, entry.auth3);
    // 7. Call Number
    setTextCell(7, entry.callNumber);

    // 8. Page
    const pageCell = row.getCell(8);
    const pageNum = entry.page.trim() ? Number(entry.page.trim()) : NaN;
    pageCell.value = Number.isInteger(pageNum) && pageNum > 0 ? pageNum : MISSING_BOOK_VALUE;
    pageCell.font = { name: "Calibri", size: 11 };

    // 9. Price
    const priceCell = row.getCell(9);
    const priceNum = entry.price.trim() ? Number(entry.price.trim()) : NaN;
    if (!Number.isNaN(priceNum) && priceNum >= 0 && entry.price.trim() !== "") {
      priceCell.value = Number(priceNum.toFixed(2));
      priceCell.numFmt = "0.00";
    } else {
      priceCell.value = MISSING_BOOK_VALUE;
      priceCell.numFmt = "@";
    }
    priceCell.font = { name: "Calibri", size: 11 };

    // 10. Edition
    setTextCell(10, entry.edition);
    // 11. Volume
    setTextCell(11, entry.volume);
    // 12. Date of Entry ( YYYY-MM-DD)
    setDateCell(12, entry.dateOfEntry);
    // 13. ISBN 13 (text, prevents scientific notation)
    setTextCell(13, entry.isbn13);
    // 14. Publisher Name
    setTextCell(14, entry.publisherName);
    // 15. Publisher Year
    setTextCell(15, entry.publisherYear);
    // 16. Publisher Place
    setTextCell(16, entry.publisherPlace);
    // 17. Subject Name
    setTextCell(17, entry.subjectName);
    // 18. Keyword
    setTextCell(18, entry.keyword);
    // 19. Department
    setTextCell(19, entry.department);
    // 20. Location
    setTextCell(20, entry.location);
    // 21. Book Type (Book or Ref)
    setTextCell(21, entry.bookType);
    // 22. Bill Number
    setTextCell(22, entry.billNumber);
    // 23. Bill Date
    setDateCell(23, entry.billDate);
    // 24. STATE
    setTextCell(24, entry.state);

    row.commit();
  });

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const dateStamp = getCurrentDateInTimezone(options.timezone ?? "Asia/Kolkata");
  const filename = `Library_Book_Records_${dateStamp}.xlsx`;

  return {
    buffer,
    filename,
    recordCount: records.length,
  };
}
