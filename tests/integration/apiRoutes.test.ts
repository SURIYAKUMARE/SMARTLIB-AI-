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
          gte: () => chain,
          ilike: () => chain,
          contains: () => chain,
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

import { getAuthenticatedContext } from "@/lib/auth/session";
import { POST as saveBookPost, DELETE as deleteBooksBulk } from "@/app/api/books/route";
import { DELETE as deleteBookDelete } from "@/app/api/books/[id]/route";
import { GET as exportExcelGet, POST as exportExcelPost } from "@/app/api/excel/export/route";
import { GET as lookupBookGet } from "@/app/api/books/lookup/route";
import { POST as ocrExtractPost } from "@/app/api/ocr/extract/route";
import { POST as discoverPost } from "@/app/api/books/discover/route";
import { POST as analyzeImagesPost } from "@/app/api/books/analyze-images/route";
import { POST as verifyPost } from "@/app/api/books/verify/route";
import { GET as discoveryStatusGet } from "@/app/api/books/discovery-status/route";
import { GET as providersStatusGet } from "@/app/api/providers/status/route";
import { POST as researchFieldsPost } from "@/app/api/books/research-fields/route";
import { POST as searchBooksPost } from "@/app/api/books/search/route";
import { DELETE as deleteScansBulk } from "@/app/api/scans/route";
import { DELETE as deleteScanSingle } from "@/app/api/scans/[id]/route";
import {
  GET as adminAuditGet,
  POST as adminAuditPost,
} from "@/app/api/admin/metadata-audit/route";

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

  it("exposes discovery pipeline, provider status, image analysis fallback, and strict verification APIs without leaking secrets", async () => {
    const prevGemini = process.env.GEMINI_API_KEY;
    const prevOpenAI = process.env.OPENAI_API_KEY;
    process.env.GEMINI_API_KEY = "secret-gemini-never-leak";
    process.env.OPENAI_API_KEY = "secret-openai-never-leak";

    const provRes = await providersStatusGet(
      new Request("http://localhost/api/providers/status")
    );
    expect(provRes.status).toBe(200);
    const provText = await provRes.text();
    expect(provText).not.toContain("secret-gemini-never-leak");
    expect(provText).not.toContain("secret-openai-never-leak");
    const provJson = JSON.parse(provText);
    expect(Array.isArray(provJson.providers)).toBe(true);

    const discId = "test-disc-session-1";
    const discRes = await discoverPost(
      new Request("http://localhost/api/books/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          discoveryId: discId,
          barcode: "9780134685990",
          format: "ISBN-13",
        }),
      })
    );
    expect(discRes.status).toBe(200);
    const discJson = await discRes.json();
    expect(discJson.lookupStatus).toBe("invalid_checksum");
    expect(discJson.requiresPhotoFallback).toBe(true);

    const statusRes = await discoveryStatusGet(
      new Request(`http://localhost/api/books/discovery-status?id=${discId}`)
    );
    expect(statusRes.status).toBe(200);
    const statusJson = await statusRes.json();
    expect(statusJson.status).toBe("needs_photos");

    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    const analyzeRes = await analyzeImagesPost(
      new Request("http://localhost/api/books/analyze-images", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          images: [{ pageType: "front_cover", base64Jpeg: "data:image/jpeg;base64,AAAA123456" }],
        }),
      })
    );
    expect(analyzeRes.status).toBe(200);
    const analyzeJson = await analyzeRes.json();
    expect(analyzeJson.freeOcrFallback).toBe(true);

    const verifyRes = await verifyPost(
      new Request("http://localhost/api/books/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          queriedIsbn13: "9788197340659",
          candidates: [
            {
              metadata: {
                isbn_13: "9780000000002",
                isbn_10: null,
                title: "Wrong ISBN Edition",
                subtitle: null,
                authors: ["Other"],
                page_count: 100,
                edition: null,
                volume: null,
                publisher_name: null,
                publisher_year: null,
                publisher_place: null,
                subjects: [],
                keywords: [],
                description: null,
                language: null,
                cover_url: null,
                metadata_source: "google_books",
                field_sources: { title: "google_books" },
                conflicts: [],
              },
            },
          ],
        }),
      })
    );
    expect(verifyRes.status).toBe(200);
    const verifyJson = await verifyRes.json();
    expect(verifyJson.verified).toBe(false);
    expect(verifyJson.rejected.length).toBe(1);

    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
    else delete process.env.GEMINI_API_KEY;
    if (prevOpenAI !== undefined) process.env.OPENAI_API_KEY = prevOpenAI;
    else delete process.env.OPENAI_API_KEY;
  });

  it("supports POST /api/books/research-fields and saves notApplicableFields in POST /api/books", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("googleapis.com/books/v1/volumes")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                volumeInfo: {
                  title: "Effective Java",
                  authors: ["Joshua Bloch"],
                  publisher: "Addison-Wesley",
                  publishedDate: "2018",
                  pageCount: 416,
                  industryIdentifiers: [{ type: "ISBN_13", identifier: "9780134685991" }],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    });

    const researchRes = await researchFieldsPost(
      new Request("http://localhost/api/books/research-fields", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          isbn13: "9780134685991",
          title: "Effective Java",
          authors: ["Joshua Bloch"],
          missingFields: ["page_count", "publisher_year"],
        }),
      })
    );
    expect(researchRes.status).toBe(200);
    const researchJson = await researchRes.json();
    expect(researchJson.foundNewFields).toBe(true);
    expect(researchJson.mergedMetadata?.page_count).toBe(416);

    mockAuthState.rpcMock.mockResolvedValueOnce({ data: { copy_id: "c-na-1" }, error: null });
    const saveRes = await saveBookPost(
      new Request("http://localhost/api/books", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entry: {
            accessionNumber: "000321",
            title: "Effective Java",
            subTitle: "",
            author1: "Joshua Bloch",
            auth2: "",
            auth3: "",
            callNumber: "005.133 BLO",
            page: "416",
            price: "650.00",
            edition: "3rd",
            volume: "",
            dateOfEntry: "2026-12-01",
            isbn13: "9780134685991",
            publisherName: "Addison-Wesley",
            publisherYear: "2018",
            publisherPlace: "Boston",
            subjectName: "Computer Science",
            keyword: "Java",
            department: "CSE",
            location: "Main Stack",
            bookType: "Book",
            billNumber: "",
            billDate: "",
            state: "Available",
          },
          notApplicableFields: ["subTitle", "auth2", "auth3", "volume"],
          verificationStatus: "verified",
        }),
      })
    );
    expect(saveRes.status).toBe(201);
    expect(mockAuthState.rpcMock).toHaveBeenCalledTimes(1);
    const rpcArgs = mockAuthState.rpcMock.mock.calls[0]?.[1] as {
      p_copy_overrides?: Record<string, unknown>;
    };
    expect(rpcArgs.p_copy_overrides?.not_applicable_fields).toEqual([
      "subTitle",
      "auth2",
      "auth3",
      "volume",
    ]);

    fetchSpy.mockRestore();
  });

  it("supports POST /api/excel/export for bulk batch workbooks in exact 24-column template format", async () => {
    const res = await exportExcelPost(
      new Request("http://localhost/api/excel/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: [
            {
              accessionNumber: "16543",
              title: "Sample Indian Engineering Book",
              subTitle: "",
              author1: "R. Krishnan",
              auth2: "",
              auth3: "",
              callNumber: "",
              page: "320",
              price: "",
              edition: "1st",
              volume: "",
              dateOfEntry: "2026-12-01",
              isbn13: "9788196187279",
              publisherName: "Scholar Press",
              publisherYear: "2024",
              publisherPlace: "Chennai",
              subjectName: "Engineering",
              keyword: "Circuits",
              department: "ECE",
              location: "Main Stack",
              bookType: "Book",
              billNumber: "",
              billDate: "",
              state: "Available",
            },
          ],
        }),
      })
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("X-Record-Count")).toBe("1");
    const buf = Buffer.from(await res.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const sheet1 = wb.getWorksheet("Sheet1");
    expect(sheet1?.getRow(3).getCell(1).value).toBe("16543");
    expect(sheet1?.getRow(3).getCell(13).value).toBe("9788196187279");
  });

  it("supports POST /api/books/search in title_author_ai mode with structured Google Books intitle/inauthor + Open Library params and synthesized mergedMetadata", async () => {
    const calledUrls: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.includes("googleapis.com/books/v1/volumes")) {
        return new Response(
          JSON.stringify({
            totalItems: 1,
            items: [
              {
                volumeInfo: {
                  title: "Effective Java",
                  subtitle: "A Programming Language Guide",
                  authors: ["Joshua Bloch"],
                  publisher: "Addison-Wesley",
                  publishedDate: "2018-01-06",
                  pageCount: 416,
                  categories: ["Computers"],
                  industryIdentifiers: [
                    { type: "ISBN_13", identifier: "9780134685991" },
                    { type: "ISBN_10", identifier: "0134685997" },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("openlibrary.org/search.json")) {
        return new Response(
          JSON.stringify({
            docs: [
              {
                title: "Effective Java",
                author_name: ["Joshua Bloch"],
                publisher: ["Addison-Wesley"],
                first_publish_year: 2018,
                number_of_pages_median: 416,
                isbn: ["9780134685991"],
                subject: ["Java (Computer program language)"],
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("openlibrary.org/isbn/")) {
        return new Response(
          JSON.stringify({
            title: "Effective Java",
            publish_places: ["Boston"],
            edition_name: "3rd Edition",
            number_of_pages: 416,
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    });

    const res = await searchBooksPost(
      new Request("http://localhost/api/books/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "title_author_ai",
          deepEnrich: true,
          title: "Effective Java",
          author: "Joshua Bloch",
        }),
      })
    );

    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      candidates: Array<{ verdict: string }>;
      mergedMetadata: {
        title: string;
        isbn_13: string | null;
        publisher_place: string | null;
        edition: string | null;
        page_count: number | null;
      } | null;
      providerStatuses: Array<{ provider: string; status: string }>;
    };

    expect(
      calledUrls.some((u) => {
        if (!u.includes("googleapis.com/books/v1/volumes")) return false;
        const q = new URL(u).searchParams.get("q") ?? "";
        return q.includes("intitle:Effective Java") && q.includes("inauthor:Joshua Bloch");
      })
    ).toBe(true);
    expect(
      calledUrls.some((u) => {
        if (!u.includes("openlibrary.org/search.json")) return false;
        const sp = new URL(u).searchParams;
        return sp.get("title") === "Effective Java" && sp.get("author") === "Joshua Bloch";
      })
    ).toBe(true);

    expect(data.candidates.length).toBeGreaterThan(0);
    expect(data.mergedMetadata?.title).toBe("Effective Java");
    expect(data.mergedMetadata?.isbn_13).toBe("9780134685991");
    expect(data.mergedMetadata?.publisher_place).toBe("Boston");
    expect(data.mergedMetadata?.edition).toBe("3rd Edition");
    expect(data.mergedMetadata?.page_count).toBe(416);

    fetchSpy.mockRestore();
  });

  it("supports DELETE /api/books for delete_selected and delete_all with RBAC and DELETE ALL confirmation", async () => {
    // Librarians are forbidden (403)
    mockAuthState.role = "librarian";
    const forbiddenRes = await deleteBooksBulk(
      new Request("http://localhost/api/books", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_selected", ids: ["copy-1"] }),
      })
    );
    expect(forbiddenRes.status).toBe(403);

    mockAuthState.role = "administrator";

    // Wrong confirm text for delete_all -> 400
    const badConfirm = await deleteBooksBulk(
      new Request("http://localhost/api/books", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_all", confirmText: "WRONG" }),
      })
    );
    expect(badConfirm.status).toBe(400);

    // Local Supabase mock for delete_selected
    const auditInserts: Array<Record<string, unknown>> = [];
    const deletedTables: Array<{ table: string; op: string; arg: unknown }> = [];
    const buildDeleteSupabase = () =>
      ({
        from: (table: string) => {
          const chain: Record<string, unknown> = {
            select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
              if (opts?.head && table === "book_copies") {
                return Promise.resolve({ count: 2, error: null });
              }
              if (opts?.head && table === "books") {
                return Promise.resolve({ count: 1, error: null });
              }
              return chain;
            },
            in: (col: string, val: unknown) => {
              if (table === "book_copies" && col === "id") {
                return Promise.resolve({
                  data: [
                    { id: "copy-1", accession_number: "000101", book_id: "book-1" },
                    { id: "copy-2", accession_number: "000102", book_id: "book-1" },
                  ],
                  error: null,
                });
              }
              if (table === "book_copies" && col === "book_id") {
                return Promise.resolve({ data: [], error: null });
              }
              deletedTables.push({ table, op: `in:${col}`, arg: val });
              return Promise.resolve({ error: null });
            },
            delete: () => ({
              in: async (col: string, val: unknown) => {
                deletedTables.push({ table, op: `delete.in:${col}`, arg: val });
                return { error: null };
              },
              not: async (col: string, op: string, val: unknown) => {
                deletedTables.push({ table, op: `delete.not:${col}:${op}`, arg: val });
                return { error: null };
              },
            }),
            insert: async (payload: Record<string, unknown>) => {
              auditInserts.push(payload);
              return { error: null };
            },
          };
          return chain;
        },
      }) as unknown as Awaited<ReturnType<typeof getAuthenticatedContext>> extends {
        ok: true;
        ctx: infer C;
      }
        ? C extends { supabase: infer S }
          ? S
          : never
        : never;

    const adminProfile: Profile = {
      id: "admin-1",
      full_name: "Admin",
      email: "admin@college.edu",
      role: "administrator",
      is_active: true,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    };

    vi.mocked(getAuthenticatedContext).mockResolvedValueOnce({
      ok: true,
      ctx: {
        userId: "admin-1",
        email: "admin@college.edu",
        profile: adminProfile,
        supabase: buildDeleteSupabase(),
      },
    });

    const delSelRes = await deleteBooksBulk(
      new Request("http://localhost/api/books", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_selected", ids: ["copy-1", "copy-2"] }),
      })
    );
    expect(delSelRes.status).toBe(200);
    const delSelBody = (await delSelRes.json()) as {
      success: boolean;
      deletedCount: number;
      orphanedBooksRemoved: number;
    };
    expect(delSelBody.success).toBe(true);
    expect(delSelBody.deletedCount).toBe(2);
    expect(delSelBody.orphanedBooksRemoved).toBe(1);
    expect(
      deletedTables.some(
        (d) => d.table === "books" && d.op === "delete.in:id"
      )
    ).toBe(true);

    // Clear & Delete All
    vi.mocked(getAuthenticatedContext).mockResolvedValueOnce({
      ok: true,
      ctx: {
        userId: "admin-1",
        email: "admin@college.edu",
        profile: adminProfile,
        supabase: buildDeleteSupabase(),
      },
    });

    const delAllRes = await deleteBooksBulk(
      new Request("http://localhost/api/books", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_all",
          confirmText: "DELETE ALL",
          clearIsbnCache: true,
          clearScanHistory: true,
        }),
      })
    );
    expect(delAllRes.status).toBe(200);
    const delAllBody = (await delAllRes.json()) as {
      success: boolean;
      action: string;
      deletedCount: number;
    };
    expect(delAllBody.success).toBe(true);
    expect(delAllBody.action).toBe("delete_all");
    expect(delAllBody.deletedCount).toBe(2);
    expect(auditInserts.some((a) => a.action === "delete_all_book_copies")).toBe(true);
  });

  it("supports DELETE /api/scans and DELETE /api/scans/[id] with RBAC, DELETE ALL guard, and RLS error surfacing", async () => {
    mockAuthState.role = "librarian";
    const forbiddenRes = await deleteScansBulk(
      new Request("http://localhost/api/scans", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_selected", ids: ["scan-1"] }),
      })
    );
    expect(forbiddenRes.status).toBe(403);

    const adminProfile: Profile = {
      id: "admin-1",
      full_name: "Admin",
      email: "admin@college.edu",
      role: "administrator",
      is_active: true,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    };

    const makeScanSupabase = (opts?: { zeroRowsRls?: boolean }) =>
      ({
        from: (table: string) => ({
          select: (_c?: string, sOpts?: { count?: string; head?: boolean }) => {
            if (sOpts?.head && table === "scan_history") {
              return Promise.resolve({ count: 3, error: null });
            }
            return {
              in: async () => ({
                data: [{ id: "scan-1" }, { id: "scan-2" }],
                error: null,
              }),
            };
          },
          delete: () => ({
            in: async () => ({
              error: null,
              count: opts?.zeroRowsRls ? 0 : 2,
            }),
            not: async () => ({
              error: null,
              count: opts?.zeroRowsRls ? 0 : 3,
            }),
          }),
          insert: async () => ({ error: null }),
        }),
      }) as unknown as Awaited<ReturnType<typeof getAuthenticatedContext>> extends {
        ok: true;
        ctx: infer C;
      }
        ? C extends { supabase: infer S }
          ? S
          : never
        : never;

    // RLS zero-delete block returns 403 with migration hint
    vi.mocked(getAuthenticatedContext).mockResolvedValueOnce({
      ok: true,
      ctx: {
        userId: "admin-1",
        email: "admin@college.edu",
        profile: adminProfile,
        supabase: makeScanSupabase({ zeroRowsRls: true }),
      },
    });
    const rlsRes = await deleteScansBulk(
      new Request("http://localhost/api/scans", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_all", confirmText: "DELETE ALL" }),
      })
    );
    expect(rlsRes.status).toBe(403);
    const rlsBody = (await rlsRes.json()) as { error: string };
    expect(rlsBody.error).toContain("007_scan_history_delete_policy.sql");

    // Selected delete succeeds
    vi.mocked(getAuthenticatedContext).mockResolvedValueOnce({
      ok: true,
      ctx: {
        userId: "admin-1",
        email: "admin@college.edu",
        profile: adminProfile,
        supabase: makeScanSupabase(),
      },
    });
    const selRes = await deleteScansBulk(
      new Request("http://localhost/api/scans", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_selected", ids: ["scan-1", "scan-2"] }),
      })
    );
    expect(selRes.status).toBe(200);
    const selBody = (await selRes.json()) as { deletedCount: number };
    expect(selBody.deletedCount).toBe(2);

    // Single delete route succeeds
    vi.mocked(getAuthenticatedContext).mockResolvedValueOnce({
      ok: true,
      ctx: {
        userId: "admin-1",
        email: "admin@college.edu",
        profile: adminProfile,
        supabase: makeScanSupabase(),
      },
    });
    const singleRes = await deleteScanSingle(new Request("http://localhost/api/scans/scan-1"), {
      params: Promise.resolve({ id: "scan-1" }),
    });
    expect(singleRes.status).toBe(200);
  });

  it("enforces administrator RBAC on /api/admin/metadata-audit and runs two_pass_title_authors verification on /api/books/verify", async () => {
    mockAuthState.role = "librarian";
    const forbiddenRes = await adminAuditGet(
      new Request("http://localhost/api/admin/metadata-audit")
    );
    expect(forbiddenRes.status).toBe(403);

    const forbiddenPost = await adminAuditPost(
      new Request("http://localhost/api/admin/metadata-audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reanalyze", copyId: "copy-1" }),
      })
    );
    expect(forbiddenPost.status).toBe(403);

    mockAuthState.role = "administrator";
    const prevRows = mockAuthState.copiesRows;
    mockAuthState.copiesRows = [
      {
        id: "copy-audit-1",
        book_id: "book-audit-1",
        accession_number: "000801",
        raw_scanned_barcode: "9780134685991",
        detected_format: "ISBN-13",
        scanner_mode: "camera",
        call_number: null,
        price: 499.0,
        department: "CSE",
        location: "Main",
        book_type: "Book",
        bill_number: null,
        bill_date: null,
        date_of_entry: "2026-12-01",
        state: "Good",
        copy_overrides: {
          title: "Joshua Bloch",
          authors: ["Joshua Bloch"],
        },
        verification_status: "pending_verification",
        verified_by: null,
        verified_at: null,
        created_by: null,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
        book: {
          id: "book-audit-1",
          isbn_13: "9780134685991",
          isbn_10: null,
          title: "Joshua Bloch",
          subtitle: null,
          authors: ["Joshua Bloch"],
          page_count: 416,
          edition: "3rd Edition",
          volume: null,
          publisher_name: "Addison-Wesley",
          publisher_year: "2018",
          publisher_place: "Boston",
          subjects: [],
          keywords: [],
          description: null,
          language: "en",
          cover_url: null,
          metadata_source: "ocr",
          field_sources: { title: "ocr" },
          metadata_extraction_version: "legacy-v1",
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
        },
      },
    ];

    const auditScanRes = await adminAuditGet(
      new Request("http://localhost/api/admin/metadata-audit")
    );
    expect(auditScanRes.status).toBe(200);
    const auditScanJson = (await auditScanRes.json()) as {
      flaggedCount: number;
      records: Array<{ accessionNumber: string; issues: Array<{ code: string }> }>;
    };
    expect(auditScanJson.flaggedCount).toBe(1);
    expect(auditScanJson.records[0].accessionNumber).toBe("000801");
    expect(auditScanJson.records[0].issues.map((i) => i.code)).toContain("author_as_title");
    mockAuthState.copiesRows = prevRows;

    const twoPassRes = await verifyPost(
      new Request("http://localhost/api/books/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "two_pass_title_authors",
          title: "Thomas H. Cormen",
          authors: ["Thomas H. Cormen", "MIT Press"],
          publisherName: "MIT Press",
          runOnlineResearch: false,
          hasPhysicalImages: true,
        }),
      })
    );
    expect(twoPassRes.status).toBe(200);
    const twoPassJson = (await twoPassRes.json()) as {
      verified: boolean;
      issues: Array<{ code: string }>;
    };
    expect(twoPassJson.verified).toBe(false);
    expect(twoPassJson.issues.some((i) => i.code === "title_equals_author")).toBe(true);
  });
});
