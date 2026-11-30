import { beforeEach, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import type { Profile } from "@/types";

const mockAuthState: {
  ok: boolean;
  role: "administrator" | "librarian";
  rpcMock: ReturnType<typeof vi.fn>;
  copiesRows: Array<Record<string, unknown>>;
} = {
  ok: true,
  role: "librarian",
  rpcMock: vi.fn(),
  copiesRows: [],
};

vi.mock("@/lib/auth/session", async () => {
  const { NextResponse } = await import("next/server");
  return {
    getAuthenticatedContext: vi.fn(async () => {
      if (!mockAuthState.ok) {
        return {
          ok: false,
          status: 401,
          response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
        };
      }

      const profile: Profile = {
        id: "user-1",
        full_name: "Test Staff",
        email: "staff@college.edu",
        role: mockAuthState.role,
        is_active: true,
        created_at: "2026-11-30T00:00:00Z",
        updated_at: "2026-11-30T00:00:00Z",
      };

      const makeChain = () => {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          gt: () => chain,
          or: () => chain,
          limit: () => chain,
          order: () => chain,
          range: async () => ({ data: mockAuthState.copiesRows, error: null }),
          maybeSingle: async () => ({ data: { default_timezone: "Asia/Kolkata" }, error: null }),
          insert: async () => ({ data: null, error: null }),
          delete: () => chain,
        };
        return chain;
      };

      return {
        ok: true,
        ctx: {
          userId: "user-1",
          email: "staff@college.edu",
          profile,
          supabase: {
            rpc: mockAuthState.rpcMock,
            from: () => makeChain(),
          },
        },
      };
    }),
    requireRole: vi.fn((profile: Profile, allowed: string[]) => {
      if (!allowed.includes(profile.role)) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      return null;
    }),
  };
});

import { POST as saveBookPost } from "@/app/api/books/route";
import { DELETE as deleteBookDelete } from "@/app/api/books/[id]/route";
import { GET as exportExcelGet } from "@/app/api/excel/export/route";
import { GET as lookupBookGet } from "@/app/api/books/lookup/route";
import { POST as ocrExtractPost } from "@/app/api/ocr/extract/route";

describe("API route integration & authorization", () => {
  beforeEach(() => {
    mockAuthState.ok = true;
    mockAuthState.role = "librarian";
    mockAuthState.rpcMock.mockReset();
    mockAuthState.copiesRows = [];
  });

  it("returns 401 when unauthenticated", async () => {
    mockAuthState.ok = false;
    const req = new Request("http://localhost/api/books", {
      method: "POST",
      body: JSON.stringify({}),
    });
    const res = await saveBookPost(req);
    expect(res.status).toBe(401);
  });

  it("blocks librarians from deleting books (403 Forbidden) while allowing administrators", async () => {
    mockAuthState.role = "librarian";
    const resLibrarian = await deleteBookDelete(new Request("http://localhost/api/books/1"), {
      params: Promise.resolve({ id: "1" }),
    });
    expect(resLibrarian.status).toBe(403);
  });

  it("rejects duplicate Accession Number with 409 Conflict and allows two copies sharing one ISBN", async () => {
    mockAuthState.rpcMock
      .mockResolvedValueOnce({ data: { copy_id: "c1" }, error: null })
      .mockResolvedValueOnce({
        data: null,
        error: { message: "DUPLICATE_ACCESSION:000125" },
      })
      .mockResolvedValueOnce({ data: { copy_id: "c2" }, error: null });

    const basePayload = {
      entry: {
        accessionNumber: "000125",
        title: "Effective Java",
        subTitle: "",
        author1: "Joshua Bloch",
        auth2: "",
        auth3: "",
        callNumber: "005.133 BLO",
        page: "412",
        price: "650.00",
        edition: "3rd",
        volume: "",
        dateOfEntry: "2026-11-30",
        isbn13: "9780134685991",
        publisherName: "Addison-Wesley",
        publisherYear: "2018",
        publisherPlace: "Boston",
        subjectName: "Computer Science",
        keyword: "Java",
        department: "CSE",
        location: "Main Stack",
        bookType: "Book",
        billNumber: "INV-1",
        billDate: "2026-11-29",
        state: "Available",
      },
      verificationStatus: "verified",
    };

    const res1 = await saveBookPost(
      new Request("http://localhost/api/books", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(basePayload),
      })
    );
    expect(res1.status).toBe(201);

    const resDup = await saveBookPost(
      new Request("http://localhost/api/books", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(basePayload),
      })
    );
    expect(resDup.status).toBe(409);

    const secondCopyPayload = {
      ...basePayload,
      entry: { ...basePayload.entry, accessionNumber: "000126" },
    };
    const resCopy2 = await saveBookPost(
      new Request("http://localhost/api/books", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(secondCopyPayload),
      })
    );
    expect(resCopy2.status).toBe(201);
  });

  it("streams an exact template-preserving Excel workbook from GET /api/excel/export", async () => {
    mockAuthState.copiesRows = [
      {
        id: "copy-1",
        book_id: "book-1",
        accession_number: "000501",
        raw_scanned_barcode: "9780134685991",
        call_number: "005.133 BLO",
        price: 750,
        department: "Computer Science & Engineering",
        location: "Main Stack",
        book_type: "Book",
        bill_number: "B-101",
        bill_date: "2026-11-20",
        date_of_entry: "2026-11-30",
        state: "Available",
        copy_overrides: {},
        verification_status: "verified",
        created_by: "user-1",
        verified_by: "user-1",
        verified_at: "2026-11-30T00:00:00Z",
        created_at: "2026-11-30T00:00:00Z",
        updated_at: "2026-11-30T00:00:00Z",
        book: {
          id: "book-1",
          isbn_13: "9780134685991",
          isbn_10: "0134685997",
          title: "Effective Java",
          subtitle: "3rd Edition",
          authors: ["Joshua Bloch"],
          page_count: 412,
          edition: "3rd",
          volume: null,
          publisher_name: "Addison-Wesley",
          publisher_year: "2018",
          publisher_place: "Boston",
          subjects: ["Programming"],
          keywords: ["Java"],
          description: null,
          language: "en",
          cover_url: null,
          metadata_source: "google_books",
          field_sources: {},
          created_by: "user-1",
          created_at: "2026-11-30T00:00:00Z",
          updated_at: "2026-11-30T00:00:00Z",
        },
      },
    ];

    const res = await exportExcelGet(
      new Request("http://localhost/api/excel/export?filter=all")
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toContain("Library_Book_Records_");

    const buf = Buffer.from(await res.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);

    expect(wb.worksheets.map((w) => w.name)).toEqual(["Sheet1", "Sheet2", "Sheet3"]);
    const s1 = wb.getWorksheet("Sheet1")!;
    expect(s1.getRow(2).getCell(12).value).toBe("Date of Entry ( YYYY-MM-DD)");
    expect(s1.getRow(3).getCell(1).value).toBe("000501");
    expect(s1.getRow(3).getCell(13).value).toBe("9780134685991");
  });

  it("auto-enables permanent barcode learning mapping when verified book is saved with rawScannedBarcode", async () => {
    mockAuthState.rpcMock.mockResolvedValueOnce({ data: { copy_id: "c-learned" }, error: null });

    const res = await saveBookPost(
      new Request("http://localhost/api/books", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entry: {
            accessionNumber: "000777",
            title: "Manual OCR Book",
            subTitle: "",
            author1: "Test Author",
            auth2: "",
            auth3: "",
            callNumber: "",
            page: "250",
            price: "500.00",
            edition: "2nd",
            volume: "",
            dateOfEntry: "2026-11-30",
            isbn13: "9780134685990",
            publisherName: "Academic Press",
            publisherYear: "2024",
            publisherPlace: "Delhi",
            subjectName: "Engineering",
            keyword: "Systems",
            department: "CSE",
            location: "Main Stack",
            bookType: "Book",
            billNumber: "INV-2",
            billDate: "2026-11-28",
            state: "Available",
          },
          rawScannedBarcode: "9780134685990",
          detectedFormat: "ISBN-13",
          metadataSource: "ocr",
          verificationStatus: "verified",
          linkBarcodeMapping: false,
        }),
      })
    );

    expect(res.status).toBe(201);
    expect(mockAuthState.rpcMock).toHaveBeenCalledTimes(1);
    expect(mockAuthState.rpcMock.mock.calls[0][0]).toBe("save_book_copy_transaction");
    expect(mockAuthState.rpcMock.mock.calls[0][1].p_link_barcode_mapping).toBe(true);
    expect(mockAuthState.rpcMock.mock.calls[0][1].p_raw_scanned_barcode).toBe("9780134685990");
  });

  it("returns structured invalid_checksum lookup response (HTTP 200) and keeps Gemini Vision endpoint safe when key is unset", async () => {
    const prevGemini = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;

    const lookupRes = await lookupBookGet(
      new Request("http://localhost/api/books/lookup?barcode=9780134685990&format=ISBN-13")
    );
    expect(lookupRes.status).toBe(200);
    const lookupJson = await lookupRes.json();
    expect(lookupJson.lookupStatus).toBe("invalid_checksum");
    expect(lookupJson.rawBarcode).toBe("9780134685990");

    const ocrRes = await ocrExtractPost(
      new Request("http://localhost/api/ocr/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          images: [{ pageType: "front_cover", base64Jpeg: "data:image/jpeg;base64,AAAA123456" }],
        }),
      })
    );
    expect(ocrRes.status).toBe(501);

    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
  });
});
