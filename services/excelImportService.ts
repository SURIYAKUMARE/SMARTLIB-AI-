import ExcelJS from "exceljs";
import type { ExcelBookEntry } from "@/types";
import {
  EXACT_EXCEL_HEADERS,
  EXCEL_HEADER_TO_FIELD_MAP,
  createEmptyExcelBookEntry,
  normalizeBookFieldValue,
} from "@/lib/excel/constants";
import { validateAccessionNumber } from "@/lib/barcode/accession";
import { normalizeIsbn } from "@/services/isbnNormalizer";

export interface ParsedWorkbookSheetPreview {
  name: string;
  rowCount: number;
  detectedHeaderRow: number;
  headers: Array<{ columnIndex: number; headerText: string; mappedField: keyof ExcelBookEntry | null }>;
}

export interface ParsedImportRow {
  rowNumber: number;
  isPlaceholder: boolean;
  entry: ExcelBookEntry;
  errors: string[];
  warnings: string[];
}

export interface WorkbookPreviewResult {
  fileType: "xlsx" | "csv";
  sheets: ParsedWorkbookSheetPreview[];
  selectedSheet: string;
  detectedHeaderRow: number;
  columnMapping: Record<number, keyof ExcelBookEntry | "">;
  totalRawRows: number;
  placeholderRowCount: number;
  validRowCount: number;
  errorRowCount: number;
  rows: ParsedImportRow[];
}

function normalizeHeaderKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const ALIAS_HEADER_MAP: Record<string, keyof ExcelBookEntry> = (() => {
  const map: Record<string, keyof ExcelBookEntry> = {};
  for (const header of EXACT_EXCEL_HEADERS) {
    map[normalizeHeaderKey(header)] = EXCEL_HEADER_TO_FIELD_MAP[header];
  }
  map["accession no"] = "accessionNumber";
  map["acc no"] = "accessionNumber";
  map["subtitle"] = "subTitle";
  map["sub title"] = "subTitle";
  map["author"] = "author1";
  map["author 2"] = "auth2";
  map["author 3"] = "auth3";
  map["pages"] = "page";
  map["date of entry"] = "dateOfEntry";
  map["date of entry yyyy mm dd"] = "dateOfEntry";
  map["isbn"] = "isbn13";
  map["isbn13"] = "isbn13";
  map["isbn 13"] = "isbn13";
  map["publisher"] = "publisherName";
  map["year"] = "publisherYear";
  map["place"] = "publisherPlace";
  map["subject"] = "subjectName";
  map["keywords"] = "keyword";
  map["book type"] = "bookType";
  map["book type book or ref"] = "bookType";
  return map;
})();

function cellValueToPreservedText(cell: ExcelJS.Cell): string {
  const val = cell.value;
  if (val === null || val === undefined) return "";

  if (val instanceof Date) {
    return val.toISOString().slice(0, 10);
  }

  if (typeof val === "object") {
    if ("richText" in val && Array.isArray(val.richText)) {
      return val.richText.map((part) => part.text).join("").trim();
    }
    if ("text" in val && typeof val.text === "string") {
      return val.text.trim();
    }
    if ("result" in val && val.result !== undefined && val.result !== null) {
      return String(val.result).trim();
    }
  }

  if (typeof val === "number") {
    // Handle large ISBN integers without scientific notation
    if (Number.isInteger(val) && Math.abs(val) >= 1e10) {
      return val.toFixed(0);
    }
    return String(val).trim();
  }

  return String(val).trim();
}

function parseCsvMatrix(text: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  const cleanText = text.replace(/^\uFEFF/, "");

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentField.trim());
      currentField = "";
    } else if (ch === "\r" && next === "\n") {
      currentRow.push(currentField.trim());
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      currentRow.push(currentField.trim());
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    rows.push(currentRow);
  }

  return rows;
}

function detectHeaderRow(matrix: string[][]): number {
  let bestRow = 1;
  let bestScore = -1;

  for (let r = 0; r < Math.min(matrix.length, 10); r++) {
    const row = matrix[r] ?? [];
    let score = 0;
    for (const cellText of row) {
      const normalized = normalizeHeaderKey(cellText);
      if (normalized && ALIAS_HEADER_MAP[normalized]) {
        score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestRow = r + 1;
    }
  }

  return bestScore > 0 ? bestRow : 1;
}

function isRowPlaceholder(rowCells: Record<number, string>, entry: ExcelBookEntry): boolean {
  const nonEmptyValues = Object.values(rowCells).filter((v) => v.trim() !== "");
  if (nonEmptyValues.length === 0) return true;

  // Template placeholder rows (Rows 3 & 4 of book template.xlsx) have only Accession Number ("1" or "2") and all other 23 columns blank
  const nonAccessionHasData =
    entry.title.trim() !== "" ||
    entry.isbn13.trim() !== "" ||
    entry.author1.trim() !== "" ||
    entry.publisherName.trim() !== "" ||
    entry.callNumber.trim() !== "" ||
    entry.department.trim() !== "";

  if (!nonAccessionHasData) {
    return true;
  }

  return false;
}

export async function parseImportFile(
  fileBuffer: Buffer,
  filename: string,
  options: {
    sheetName?: string;
    headerRowOverride?: number;
    customMapping?: Record<number, keyof ExcelBookEntry | "">;
    timezone?: string;
  } = {}
): Promise<WorkbookPreviewResult> {
  const isCsv = filename.toLowerCase().endsWith(".csv");
  const timezone = options.timezone ?? "Asia/Kolkata";

  const sheetMatrices = new Map<string, string[][]>();

  if (isCsv) {
    const csvMatrix = parseCsvMatrix(fileBuffer.toString("utf-8"));
    sheetMatrices.set("CSV", csvMatrix);
  } else {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(fileBuffer as unknown as ArrayBuffer);

    for (const ws of workbook.worksheets) {
      const matrix: string[][] = [];
      const colCount = Math.max(ws.columnCount, 24);
      for (let r = 1; r <= ws.rowCount; r++) {
        const row = ws.getRow(r);
        const cells: string[] = [];
        for (let c = 1; c <= colCount; c++) {
          cells.push(cellValueToPreservedText(row.getCell(c)));
        }
        matrix.push(cells);
      }
      sheetMatrices.set(ws.name, matrix);
    }
  }

  const sheetNames = Array.from(sheetMatrices.keys());
  if (sheetNames.length === 0) {
    throw new Error("No readable worksheets found in uploaded file.");
  }

  const sheetsPreview: ParsedWorkbookSheetPreview[] = sheetNames.map((name) => {
    const matrix = sheetMatrices.get(name) ?? [];
    const detectedHeaderRow = detectHeaderRow(matrix);
    const headerCells = matrix[detectedHeaderRow - 1] ?? [];
    const headers = headerCells
      .map((text, idx) => ({
        columnIndex: idx + 1,
        headerText: text,
        mappedField: ALIAS_HEADER_MAP[normalizeHeaderKey(text)] ?? null,
      }))
      .filter((h) => h.headerText.trim() !== "" || h.mappedField !== null);

    return {
      name,
      rowCount: matrix.length,
      detectedHeaderRow,
      headers,
    };
  });

  const selectedSheet =
    options.sheetName && sheetMatrices.has(options.sheetName)
      ? options.sheetName
      : sheetNames[0];

  const matrix = sheetMatrices.get(selectedSheet) ?? [];
  const detectedHeaderRow = options.headerRowOverride ?? detectHeaderRow(matrix);
  const headerCells = matrix[detectedHeaderRow - 1] ?? [];

  const columnMapping: Record<number, keyof ExcelBookEntry | ""> = {};
  headerCells.forEach((text, idx) => {
    const colIndex = idx + 1;
    if (options.customMapping && options.customMapping[colIndex] !== undefined) {
      columnMapping[colIndex] = options.customMapping[colIndex];
    } else {
      columnMapping[colIndex] = ALIAS_HEADER_MAP[normalizeHeaderKey(text)] ?? "";
    }
  });

  const rows: ParsedImportRow[] = [];
  const seenAccessions = new Set<string>();
  let placeholderRowCount = 0;
  let validRowCount = 0;
  let errorRowCount = 0;

  for (let r = detectedHeaderRow; r < matrix.length; r++) {
    const rawCells = matrix[r] ?? [];
    const rowCellsMap: Record<number, string> = {};
    const entry = createEmptyExcelBookEntry("", timezone);

    rawCells.forEach((cellText, idx) => {
      const colIndex = idx + 1;
      const value = normalizeBookFieldValue(cellText);
      rowCellsMap[colIndex] = value;
      const mapped = columnMapping[colIndex];
      if (mapped && value) {
        if (mapped === "bookType") {
          const lower = value.toLowerCase();
          entry.bookType = lower === "ref" || lower === "reference" ? "Ref" : lower === "book" ? "Book" : (value as "Book" | "Ref");
        } else {
          entry[mapped] = value;
        }
      }
    });

    const placeholder = isRowPlaceholder(rowCellsMap, entry);
    if (placeholder) {
      placeholderRowCount++;
      rows.push({
        rowNumber: r + 1,
        isPlaceholder: true,
        entry,
        errors: [],
        warnings: ["Empty or placeholder row skipped automatically."],
      });
      continue;
    }

    const errors: string[] = [];
    const warnings: string[] = [];

    const accValidation = validateAccessionNumber(entry.accessionNumber);
    if (!accValidation.valid) {
      errors.push(accValidation.error ?? "Invalid Accession Number");
    } else {
      entry.accessionNumber = accValidation.value;
      if (seenAccessions.has(accValidation.value)) {
        errors.push(`Duplicate Accession Number "${accValidation.value}" inside import file.`);
      } else {
        seenAccessions.add(accValidation.value);
      }
    }

    if (!entry.title.trim()) {
      errors.push("Title is required.");
    }

    if (entry.isbn13.trim()) {
      const norm = normalizeIsbn(entry.isbn13);
      if (norm.isValid && norm.isbn13) {
        entry.isbn13 = norm.isbn13;
      } else {
        warnings.push(`ISBN "${entry.isbn13}" failed checksum verification; retained raw text.`);
      }
    }

    if (entry.page.trim() && (!/^\d+$/.test(entry.page.trim()) || Number(entry.page.trim()) <= 0)) {
      warnings.push(`Invalid Page count "${entry.page}"; ignored.`);
      entry.page = "";
    }

    if (entry.price.trim() && Number.isNaN(Number(entry.price.trim()))) {
      warnings.push(`Invalid Price "${entry.price}"; ignored.`);
      entry.price = "";
    }

    if (entry.bookType && entry.bookType !== "Book" && entry.bookType !== "Ref") {
      warnings.push(`Unexpected Book Type "${entry.bookType}"; expected "Book" or "Ref".`);
    }

    if (errors.length > 0) {
      errorRowCount++;
    } else {
      validRowCount++;
    }

    rows.push({
      rowNumber: r + 1,
      isPlaceholder: false,
      entry,
      errors,
      warnings,
    });
  }

  return {
    fileType: isCsv ? "csv" : "xlsx",
    sheets: sheetsPreview,
    selectedSheet,
    detectedHeaderRow,
    columnMapping,
    totalRawRows: Math.max(0, matrix.length - detectedHeaderRow),
    placeholderRowCount,
    validRowCount,
    errorRowCount,
    rows,
  };
}
