import fs from "fs";
import path from "path";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { generateExportWorkbook } from "@/services/excelExportService";
import { parseImportFile } from "@/services/excelImportService";
import { EXACT_EXCEL_HEADERS } from "@/lib/excel/constants";
import { bookEntryFormSchema } from "@/lib/validation/bookSchema";
import type { ExcelBookEntry } from "@/types";

describe("Excel Export & Import against original book template.xlsx", () => {
  it("preserves Sheet1/Sheet2/Sheet3, blank Row 1, exact 24 Row 2 headers, replaces placeholders, and keeps leading zeros & ISBN-13 as text", async () => {
    const sampleRecords: ExcelBookEntry[] = [
      {
        accessionNumber: "000125",
        title: "Effective Java",
        subTitle: "Third Edition",
        author1: "Joshua Bloch",
        auth2: "",
        auth3: "",
        callNumber: "005.133 BLO",
        page: "412",
        price: "650.50",
        edition: "3rd Edition",
        volume: "",
        dateOfEntry: "2026-11-30",
        isbn13: "9780134685991",
        publisherName: "Addison-Wesley Professional",
        publisherYear: "2018",
        publisherPlace: "Boston",
        subjectName: "Computer Science",
        keyword: "Java, Object-oriented programming",
        department: "Computer Science & Engineering",
        location: "Main Stack",
        bookType: "Book",
        billNumber: "INV-2026-019",
        billDate: "2026-11-25",
        state: "Available",
      },
      {
        accessionNumber: "LIB-2026-002",
        title: "Clean Architecture",
        subTitle: "A Craftsman's Guide to Software Structure and Design",
        author1: "Robert C. Martin",
        auth2: "Co Author Two",
        auth3: "Co Author Three",
        callNumber: "",
        page: "432",
        price: "",
        edition: "",
        volume: "1",
        dateOfEntry: "2026-11-30",
        isbn13: "9780134494166",
        publisherName: "Prentice Hall",
        publisherYear: "2017",
        publisherPlace: "",
        subjectName: "Software Engineering",
        keyword: "Architecture, Design",
        department: "Information Technology",
        location: "Reference Section",
        bookType: "Ref",
        billNumber: "",
        billDate: "",
        state: "Reference Only",
      },
    ];

    const originalTemplateBytes = fs.readFileSync(
      path.join(process.cwd(), "templates", "book template.xlsx")
    );

    const exported = await generateExportWorkbook(sampleRecords, {
      timezone: "Asia/Kolkata",
    });

    expect(exported.recordCount).toBe(2);
    expect(exported.filename).toMatch(/^Library_Book_Records_\d{4}-\d{2}-\d{2}\.xlsx$/);

    // Confirm original template file was NOT mutated
    const afterTemplateBytes = fs.readFileSync(
      path.join(process.cwd(), "templates", "book template.xlsx")
    );
    expect(afterTemplateBytes.equals(originalTemplateBytes)).toBe(true);

    // Reopen exported workbook with ExcelJS and verify every sheet, header, and cell value
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(exported.buffer as unknown as ArrayBuffer);

    expect(reopened.worksheets.map((ws) => ws.name)).toEqual(["Sheet1", "Sheet2", "Sheet3"]);

    const sheet1 = reopened.getWorksheet("Sheet1")!;
    // Row 1 must remain completely empty
    for (let col = 1; col <= 24; col++) {
      expect(sheet1.getRow(1).getCell(col).value).toBeNull();
    }

    // Row 2 must match all 24 exact headers
    const actualHeaders = Array.from({ length: 24 }, (_, idx) =>
      String(sheet1.getRow(2).getCell(idx + 1).value ?? "")
    );
    expect(actualHeaders).toEqual([...EXACT_EXCEL_HEADERS]);

    // Placeholder rows (1, 2) must be replaced by our 2 exported rows
    expect(sheet1.rowCount).toBe(4);
    expect(sheet1.getRow(3).getCell(1).value).toBe("000125");
    expect(sheet1.getRow(3).getCell(2).value).toBe("Effective Java");
    expect(sheet1.getRow(3).getCell(8).value).toBe(412);
    expect(sheet1.getRow(3).getCell(9).value).toBe(650.5);
    expect(sheet1.getRow(3).getCell(12).value).toBe("2026-11-30");
    expect(sheet1.getRow(3).getCell(13).value).toBe("9780134685991");
    expect(sheet1.getRow(3).getCell(21).value).toBe("Book");
    expect(sheet1.getRow(3).getCell(24).value).toBe("Available");

    expect(sheet1.getRow(4).getCell(1).value).toBe("LIB-2026-002");
    expect(sheet1.getRow(4).getCell(5).value).toBe("Co Author Two");
    expect(sheet1.getRow(4).getCell(6).value).toBe("Co Author Three");
    expect(sheet1.getRow(4).getCell(9).value).toBe("NIL");
    expect(sheet1.getRow(4).getCell(23).value).toBe("NIL");
    expect(sheet1.getRow(3).getCell(5).value).toBe("NIL");
    expect(sheet1.getRow(4).getCell(21).value).toBe("Ref");

    // Re-import the exported workbook via excelImportService
    const imported = await parseImportFile(exported.buffer, exported.filename);
    expect(imported.validRowCount).toBe(2);
    expect(imported.errorRowCount).toBe(0);
    expect(imported.rows[0].entry.accessionNumber).toBe("000125");
    expect(imported.rows[0].entry.isbn13).toBe("9780134685991");
    expect(imported.rows[1].entry.accessionNumber).toBe("LIB-2026-002");
    expect(imported.rows[1].entry.price).toBe("");
    expect(imported.rows[1].entry.billDate).toBe("");
    const nilFields = { ...sampleRecords[1], author1: "NIL", page: "NIL", price: "NIL", billDate: "NIL", bookType: "NIL" };
    expect(bookEntryFormSchema.parse(nilFields)).toMatchObject({ author1: "", page: "", price: "", billDate: "", bookType: "" });
    expect(bookEntryFormSchema.safeParse({ ...nilFields, title: "NIL" }).success).toBe(false);
  });

  it("excludes empty placeholder rows (1 and 2) when parsing original book template.xlsx", async () => {
    const templateBuffer = fs.readFileSync(
      path.join(process.cwd(), "book template.xlsx")
    );
    const preview = await parseImportFile(templateBuffer, "book template.xlsx");
    expect(preview.selectedSheet).toBe("Sheet1");
    expect(preview.detectedHeaderRow).toBe(2);
    expect(preview.placeholderRowCount).toBe(2);
    expect(preview.validRowCount).toBe(0);
    expect(preview.rows.every((r) => r.isPlaceholder)).toBe(true);
  });
});
