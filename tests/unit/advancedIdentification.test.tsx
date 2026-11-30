import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { clearMemoryIsbnCache, lookupBookByBarcode } from "@/services/bookLookupService";
import { parseOcrBookPages, ocrExtractionToNormalizedMetadata } from "@/services/bookOcrParser";
import { BookNotFoundPanel } from "@/components/books/BookNotFoundPanel";
import { BookDetailsForm } from "@/components/books/BookDetailsForm";
import { createEmptyExcelBookEntry } from "@/lib/excel/constants";
import { DEFAULT_LIBRARY_SETTINGS } from "@/hooks/useSettings";
import type { SupabaseClient } from "@supabase/supabase-js";

function createMockSupabase(options: {
  barcodeMappingRow?: Record<string, unknown> | null;
  copiesCount?: number;
}) {
  const from = (table: string) => {
    const chain: Record<string, unknown> = {
      select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
        if (opts?.head && table === "book_copies") {
          return {
            eq: async () => ({ count: options.copiesCount ?? 0, error: null }),
          };
        }
        return chain;
      },
      eq: () => chain,
      in: () => chain,
      or: () => chain,
      gt: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => {
        if (table === "barcode_mappings") {
          return { data: options.barcodeMappingRow ?? null, error: null };
        }
        return { data: null, error: null };
      },
      upsert: async () => ({ data: null, error: null }),
    };
    return chain;
  };

  return { from } as unknown as SupabaseClient;
}

describe("Advanced book identification, fallback diagnostics, OCR & learning DB", () => {
  const origGoogleKey = process.env.GOOGLE_BOOKS_API_KEY;

  beforeEach(() => {
    clearMemoryIsbnCache();
  });

  afterEach(() => {
    clearMemoryIsbnCache();
    vi.restoreAllMocks();
    if (origGoogleKey === undefined) {
      delete process.env.GOOGLE_BOOKS_API_KEY;
    } else {
      process.env.GOOGLE_BOOKS_API_KEY = origGoogleKey;
    }
  });

  it("preserves raw scanned barcode verbatim and distinguishes invalid_checksum without external calls", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const result = await lookupBookByBarcode("9780134685990");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.found).toBe(false);
    expect(result.lookupStatus).toBe("invalid_checksum");
    expect(result.checksumValid).toBe(false);
    expect(result.rawBarcode).toBe("9780134685990");
    expect(result.isbn13).toBeNull();
  });

  it("immediately retrieves verified learned barcodes (including non-ISBN / invalid-checksum) from barcode_mappings without external fetch", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const mockSupabase = createMockSupabase({
      copiesCount: 2,
      barcodeMappingRow: {
        raw_barcode: "LIB-CS-0042",
        book_id: "book-learned-1",
        book: {
          id: "book-learned-1",
          isbn_13: "9780134685991",
          isbn_10: "0134685997",
          title: "Effective Java",
          subtitle: "Third Edition",
          authors: ["Joshua Bloch"],
          page_count: 412,
          edition: "3rd",
          volume: null,
          publisher_name: "Addison-Wesley",
          publisher_year: "2018",
          publisher_place: "Boston",
          subjects: ["Java"],
          keywords: ["Programming"],
          description: null,
          language: "en",
          cover_url: null,
          metadata_source: "ocr",
          field_sources: { title: "ocr" },
        },
      },
    });

    const result = await lookupBookByBarcode("LIB-CS-0042", { supabase: mockSupabase });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.found).toBe(true);
    expect(result.lookupStatus).toBe("found");
    expect(result.source).toBe("local_db");
    expect(result.providerStatuses?.[0]?.label).toContain("Learning Database");
    expect(result.matchedBookId).toBe("book-learned-1");
    expect(result.existingCopiesCount).toBe(2);
    expect(result.metadata?.title).toBe("Effective Java");
  });

  it("retrieves metadata from Internet Archive with strict ISBN validation when Google Books & Open Library miss", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("archive.org/advancedsearch.php")) {
        return new Response(
          JSON.stringify({
            response: {
              docs: [
                {
                  identifier: "effective_java_2018",
                  title: "Effective Java",
                  creator: "Joshua Bloch",
                  publisher: "Addison-Wesley",
                  date: "2018",
                  isbn: ["9780134685991"],
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes("archive.org/metadata/effective_java_2018")) {
        return new Response(
          JSON.stringify({
            metadata: {
              identifier: "effective_java_2018",
              title: "Effective Java",
              publish_place: "Boston",
              edition: "3rd",
              pages: 412,
            },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const result = await lookupBookByBarcode("9780134685991");
    expect(result.found).toBe(true);
    expect(result.source).toBe("internet_archive");
    expect(result.metadata?.publisher_place).toBe("Boston");
    expect(result.metadata?.edition).toBe("3rd");
    expect(result.metadata?.page_count).toBe(412);
  });

  it("supports Library of Congress and Crossref catalogue lookups", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("loc.gov/books")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "Clean Architecture /",
                contributor: ["Martin, Robert C."],
                number_isbn: ["9780134494166"],
                date: "2017",
                item: {
                  created_published: ["Boston : Prentice Hall"],
                  subjects: ["Software architecture"],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const locResult = await lookupBookByBarcode("9780134494166");
    expect(locResult.found).toBe(true);
    expect(locResult.source).toBe("library_of_congress");
    expect(locResult.metadata?.title).toBe("Clean Architecture");
    expect(locResult.metadata?.publisher_place).toBe("Boston");
    expect(locResult.metadata?.publisher_name).toBe("Prentice Hall");

    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("api.crossref.org/works")) {
        return new Response(
          JSON.stringify({
            message: {
              items: [
                {
                  title: ["Designing Data-Intensive Applications"],
                  author: [{ given: "Martin", family: "Kleppmann" }],
                  publisher: "O'Reilly Media",
                  "publisher-location": "Sebastopol, CA",
                  ISBN: ["9781449373320"],
                  "published-print": { "date-parts": [[2017]] },
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const crossrefResult = await lookupBookByBarcode("9781449373320");
    expect(crossrefResult.found).toBe(true);
    expect(crossrefResult.source).toBe("crossref");
    expect(crossrefResult.metadata?.authors).toEqual(["Martin Kleppmann"]);
    expect(crossrefResult.metadata?.publisher_place).toBe("Sebastopol, CA");
  });

  it("distinguishes api_auth_error, api_quota_exceeded, network_error, and non_isbn_unmapped", async () => {
    process.env.GOOGLE_BOOKS_API_KEY = "invalid-test-key";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("googleapis.com") && url.includes("key=invalid-test-key")) {
        return new Response(JSON.stringify({ error: { message: "API key not valid" } }), {
          status: 400,
        });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const authResult = await lookupBookByBarcode("9780134685991");
    expect(authResult.found).toBe(false);
    expect(authResult.lookupStatus).toBe("api_auth_error");
    expect(
      authResult.providerStatuses?.some(
        (p) => p.provider === "google_books" && p.status === "auth_error"
      )
    ).toBe(true);

    delete process.env.GOOGLE_BOOKS_API_KEY;
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("googleapis.com")) {
        return new Response(JSON.stringify({}), { status: 429 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const quotaResult = await lookupBookByBarcode("9780134685991");
    expect(quotaResult.found).toBe(false);
    expect(quotaResult.lookupStatus).toBe("api_quota_exceeded");

    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    const netResult = await lookupBookByBarcode("9780134685991");
    expect(netResult.found).toBe(false);
    expect(netResult.lookupStatus).toBe("network_error");

    const nonIsbnResult = await lookupBookByBarcode("LIB-2026-8899");
    expect(nonIsbnResult.found).toBe(false);
    expect(nonIsbnResult.lookupStatus).toBe("non_isbn_unmapped");
  });

  it("extracts OCR metadata accurately without fabricating missing fields or confusing MRP with purchase price", () => {
    const coverAndCopyright = parseOcrBookPages([
      {
        pageType: "title_page",
        text: "Computer Networks: Principles and Practice\nBy Andrew S. Tanenbaum, David J. Wetherall\n5th Edition\nPearson Education\nNew Delhi",
        confidence: 88,
        rotationApplied: 0,
      },
      {
        pageType: "back_cover",
        text: "ISBN 978-0-13-468599-1\nM.R.P. Rs. 850.00",
        confidence: 84,
        rotationApplied: 0,
      },
      {
        pageType: "copyright_page",
        text: "Copyright 2021 Pearson Education\nCall No: 004.6 TAN\n1. Computer networks 2. Internet protocols",
        confidence: 52,
        rotationApplied: 0,
      },
      {
        pageType: "last_page",
        text: "Index 958\n960",
        confidence: 86,
        rotationApplied: 0,
      },
    ]);

    expect(coverAndCopyright.title?.value).toBe("Computer Networks");
    expect(coverAndCopyright.subtitle?.value).toBe("Principles and Practice");
    expect(coverAndCopyright.authors).toEqual(["Andrew S. Tanenbaum", "David J. Wetherall"]);
    expect(coverAndCopyright.isbn13?.value).toBe("9780134685991");
    expect(coverAndCopyright.publisherPlace?.value).toBe("New Delhi");
    expect(coverAndCopyright.pageCount?.value).toBe("960");
    expect(coverAndCopyright.detectedMrp).toContain("850.00");
    // Must NEVER copy MRP into Purchase Price or invent missing invoice/volume fields
    expect(coverAndCopyright.invoicePrice).toBeUndefined();
    expect(coverAndCopyright.billNumber).toBeUndefined();
    expect(coverAndCopyright.volume).toBeUndefined();
    expect(coverAndCopyright.lowConfidenceFields).toContain("publisher_year");

    const withInvoice = parseOcrBookPages([
      {
        pageType: "purchase_invoice",
        text: "Invoice No: INV-2026-77\nInvoice Date: 15/11/2026\nNet Price: Rs. 680.00",
        confidence: 90,
        rotationApplied: 0,
      },
    ]);
    expect(withInvoice.invoicePrice?.value).toBe("680.00");
    expect(withInvoice.billNumber?.value).toBe("INV-2026-77");
    expect(withInvoice.billDate?.value).toBe("2026-11-15");

    const normalized = ocrExtractionToNormalizedMetadata(coverAndCopyright);
    expect(normalized.metadata_source).toBe("ocr");
    expect(normalized.field_sources.title).toBe("ocr");
    expect(normalized.lowConfidenceFields).toContain("publisher_year");
  });

  it("renders all fallback recovery controls while preserving Accession Number and flagging low OCR confidence", () => {
    render(
      <BookNotFoundPanel
        accessionNumber="000444"
        rawBarcode="9780134685990"
        detectedFormat="ISBN-13"
        isIsbn={true}
        lookupStatus="invalid_checksum"
        providerStatuses={[
          { provider: "google_books", label: "Google Books", status: "not_found" },
        ]}
        warnings={["Scanned barcode failed ISBN check digit."]}
        onRetrySearch={vi.fn()}
        onApplyOcrExtraction={vi.fn()}
        onSelectResult={vi.fn()}
        onManualEntry={vi.fn()}
        onSavePending={vi.fn()}
      />
    );

    expect(screen.getByText(/Invalid ISBN Checksum/i)).toBeInTheDocument();
    expect(screen.getByText(/000444/)).toBeInTheDocument();
    expect(screen.getByText("9780134685990")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry Search/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Search by Title/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Scan Book Photos/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Upload Book Images/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Enter Details Manually/i })).toBeInTheDocument();

    const entry = createEmptyExcelBookEntry("000444", "Asia/Kolkata");
    entry.title = "OCR Title";
    entry.page = "412";
    render(
      <BookDetailsForm
        entry={entry}
        onChange={vi.fn()}
        fieldSources={{ title: "ocr", page_count: "ocr" }}
        conflicts={[]}
        lowConfidenceFields={["title"]}
        extraAuthors={[]}
        settings={DEFAULT_LIBRARY_SETTINGS}
        verificationStatus="pending_verification"
        onVerificationStatusChange={vi.fn()}
        saving={false}
        onSave={vi.fn()}
        onRescan={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByText(/Low OCR Conf\..*OCR/i)).toBeInTheDocument();
    expect(screen.getAllByText("OCR").length).toBeGreaterThanOrEqual(1);
  });
});
