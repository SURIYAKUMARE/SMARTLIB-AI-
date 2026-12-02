import type { ExcelBookEntry } from "@/types";

export const EXCEL_TEMPLATE_SHEET_NAMES = ["Sheet1", "Sheet2", "Sheet3"] as const;

export const MISSING_BOOK_VALUE = "NIL";

export function normalizeBookFieldValue(value: string): string {
  const trimmed = value.trim();
  return trimmed.toUpperCase() === MISSING_BOOK_VALUE ? "" : trimmed;
}

/**
 * Exact 24 headers from Row 2 (A2:X2) of `book template.xlsx`.
 * Do NOT change spelling, spacing (including leading space in `Date of Entry ( YYYY-MM-DD)`), or order.
 */
export const EXACT_EXCEL_HEADERS = [
  "Accession Number",
  "Title",
  "Sub-Title",
  "Author 1",
  "Auth 2",
  "Auth 3",
  "Call Number",
  "Page",
  "Price",
  "Edition",
  "Volume",
  "Date of Entry ( YYYY-MM-DD)",
  "ISBN 13",
  "Publisher Name",
  "Publisher Year",
  "Publisher Place",
  "Subject Name",
  "Keyword",
  "Department",
  "Location",
  "Book Type (Book or Ref)",
  "Bill Number",
  "Bill Date",
  "STATE",
] as const;

export type ExcelHeaderName = (typeof EXACT_EXCEL_HEADERS)[number];

export const EXCEL_HEADER_TO_FIELD_MAP: Record<ExcelHeaderName, keyof ExcelBookEntry> = {
  "Accession Number": "accessionNumber",
  Title: "title",
  "Sub-Title": "subTitle",
  "Author 1": "author1",
  "Auth 2": "auth2",
  "Auth 3": "auth3",
  "Call Number": "callNumber",
  Page: "page",
  Price: "price",
  Edition: "edition",
  Volume: "volume",
  "Date of Entry ( YYYY-MM-DD)": "dateOfEntry",
  "ISBN 13": "isbn13",
  "Publisher Name": "publisherName",
  "Publisher Year": "publisherYear",
  "Publisher Place": "publisherPlace",
  "Subject Name": "subjectName",
  Keyword: "keyword",
  Department: "department",
  Location: "location",
  "Book Type (Book or Ref)": "bookType",
  "Bill Number": "billNumber",
  "Bill Date": "billDate",
  STATE: "state",
};

export function getCurrentDateInTimezone(timezone = "Asia/Kolkata"): string {
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const formatted = formatter.format(new Date());
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback below if invalid IANA timezone
  }
  return new Date().toISOString().slice(0, 10);
}

export function createEmptyExcelBookEntry(
  accessionNumber = "",
  timezone = "Asia/Kolkata"
): ExcelBookEntry {
  return {
    accessionNumber,
    title: "",
    subTitle: "",
    author1: "",
    auth2: "",
    auth3: "",
    callNumber: "",
    page: "",
    price: "",
    edition: "",
    volume: "",
    dateOfEntry: getCurrentDateInTimezone(timezone),
    isbn13: "",
    publisherName: "",
    publisherYear: "",
    publisherPlace: "",
    subjectName: "",
    keyword: "",
    department: "",
    location: "",
    bookType: "",
    billNumber: "",
    billDate: "",
    state: "",
  };
}
