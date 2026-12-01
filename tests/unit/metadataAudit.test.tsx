import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import {
  computeCorrectionDiffs,
  savePermanentCorrectionMemory,
  applyPermanentCorrectionMemory,
} from "@/services/correctionMemoryService";
import {
  classifyCopyAnomalies,
  scanCatalogueForAnomalies,
  reanalyzeFlaggedRecord,
  applyApprovedAuditProposal,
} from "@/services/metadataAuditService";
import { DataCompletionDashboard } from "@/components/books/DataCompletionDashboard";
import { BookDetailsForm } from "@/components/books/BookDetailsForm";
import type { BookCopyRecord, ExcelBookEntry, LibrarySettings } from "@/types";
import type { SupabaseClient } from "@supabase/supabase-js";

const DEFAULT_SETTINGS: LibrarySettings = {
  library_name: "SmartLib Test",
  library_logo_url: null,
  default_book_type: "Book",
  state_options: ["Good", "Reference"],
  default_state: "Good",
  accession_auto_increment: true,
  accession_prefix: "000",
  preferred_scanner_mode: "camera",
  hardware_scanner_suffix: "enter",
  scanner_sound_enabled: false,
  scanner_vibration_enabled: false,
  default_timezone: "Asia/Kolkata",
  ai_mode: "free",
  advanced_ai_approved: false,
  session_defaults: {},
  departments: [{ id: "d1", name: "Computer Science", code: "CSE", is_active: true }],
  locations: [{ id: "l1", name: "Main Library", floor_or_wing: "1st Floor", is_active: true }],
};

function createAuditMockSupabase(seedCopies: BookCopyRecord[]) {
  const copies = [...seedCopies];
  const correctionsTable: Array<Record<string, unknown>> = [];
  const updatedBooks: Array<Record<string, unknown>> = [];
  const deletedIsbns: string[] = [];

  const client = {
    from: (table: string) => {
      if (table === "metadata_corrections") {
        return {
          insert: async (rows: Array<Record<string, unknown>>) => {
            correctionsTable.push(...rows);
            return { error: null };
          },
          select: () => ({
            order: () => ({
              limit: () => ({
                eq: async (_col: string, val: string) => ({
                  data: correctionsTable.filter(
                    (r) => r.isbn_13 === val || r.raw_barcode === val
                  ),
                  error: null,
                }),
                or: async () => ({ data: correctionsTable, error: null }),
              }),
            }),
          }),
        };
      }

      if (table === "isbn_cache") {
        return {
          delete: () => ({
            eq: async (_col: string, val: string) => {
              deletedIsbns.push(val);
              return { error: null };
            },
          }),
        };
      }

      if (table === "books") {
        const makeBookSelectChain = () => {
          const bChain: Record<string, unknown> = {
            select: () => bChain,
            ilike: () => bChain,
            or: () => bChain,
            eq: () => bChain,
            limit: () => bChain,
            range: () => bChain,
            maybeSingle: async () => ({ data: null, error: null }),
            then: (resolve: (v: { data: unknown[]; error: null }) => void) =>
              resolve({ data: [], error: null }),
          };
          return bChain;
        };
        return {
          update: (vals: Record<string, unknown>) => ({
            eq: async (_col: string, id: string) => {
              updatedBooks.push({ id, ...vals });
              return { error: null };
            },
          }),
          select: () => makeBookSelectChain(),
        };
      }

      if (table === "audit_logs") {
        return { insert: async () => ({ error: null }) };
      }

      if (table === "user_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  ai_mode: "free",
                  advanced_ai_approved: false,
                  daily_paid_request_limit: 50,
                },
                error: null,
              }),
            }),
          }),
        };
      }

      if (table === "book_copies") {
        return {
          select: () => ({
            order: () => ({
              limit: async () => ({ data: copies, error: null }),
              range: async () => ({ data: copies, error: null }),
            }),
            eq: (_col: string, id: string) => ({
              maybeSingle: async () => ({
                data: copies.find((c) => c.id === id) ?? null,
                error: null,
              }),
            }),
          }),
          update: (vals: Record<string, unknown>) => ({
            eq: (_col: string, id: string) => ({
              select: () => ({
                single: async () => {
                  const idx = copies.findIndex((c) => c.id === id);
                  if (idx < 0) return { data: null, error: { message: "Not found" } };
                  copies[idx] = { ...copies[idx], ...vals } as BookCopyRecord;
                  return { data: copies[idx], error: null };
                },
              }),
            }),
          }),
        };
      }

      const fallbackChain: Record<string, unknown> = {
        select: () => fallbackChain,
        eq: () => fallbackChain,
        in: () => fallbackChain,
        or: () => fallbackChain,
        gt: () => fallbackChain,
        gte: () => fallbackChain,
        limit: () => fallbackChain,
        order: () => fallbackChain,
        maybeSingle: async () => ({ data: null, error: null }),
        upsert: async () => ({ error: null }),
        insert: async () => ({ error: null }),
        update: () => fallbackChain,
        delete: () => fallbackChain,
      };
      return fallbackChain;
    },
  } as unknown as SupabaseClient;

  return { client, copies, correctionsTable, updatedBooks, deletedIsbns };
}

function makeBrokenCopy(overrides?: Partial<BookCopyRecord>): BookCopyRecord {
  return {
    id: "copy-broken-1",
    book_id: "book-broken-1",
    accession_number: "000901",
    raw_scanned_barcode: "9780134685991",
    call_number: "005.133 BLO",
    price: 550.0,
    department: "CSE",
    location: "Rack 3",
    book_type: "Book",
    bill_number: "INV-90",
    bill_date: "2026-10-01",
    date_of_entry: "2026-10-02",
    state: "Good",
    copy_overrides: {
      title: "Joshua Bloch",
      authors: ["Joshua Bloch", "Joshua Bloch", "Addison-Wesley"],
      edition: "3rd Edition",
      publisher_name: "Addison-Wesley",
      publisher_year: "2018",
    },
    verification_status: "pending_verification",
    verified_by: null,
    verified_at: null,
    created_by: null,
    created_at: "2026-10-02T10:00:00Z",
    updated_at: "2026-10-02T10:00:00Z",
    book: {
      id: "book-broken-1",
      isbn_13: "9780134685991",
      isbn_10: "0134685997",
      title: "Joshua Bloch",
      subtitle: null,
      authors: ["Joshua Bloch", "Joshua Bloch", "Addison-Wesley", "Fourth CoAuthor"],
      page_count: 416,
      edition: "3rd Edition",
      volume: null,
      publisher_name: "Addison-Wesley",
      publisher_year: "2018",
      publisher_place: "Boston",
      subjects: ["Java"],
      keywords: ["Java"],
      description: null,
      language: "en",
      cover_url: null,
      metadata_source: "ocr",
      field_sources: { title: "ocr", authors: "ocr" },
      metadata_extraction_version: "legacy-v1",
      created_by: null,
      created_at: "2026-10-02T10:00:00Z",
      updated_at: "2026-10-02T10:00:00Z",
    },
    ...overrides,
  };
}

describe("Permanent Correction Memory, Admin Metadata Audit & Verification UI", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("records librarian corrections, purges isbn_cache, and re-applies corrections on matching edition", async () => {
    const db = createAuditMockSupabase([makeBrokenCopy()]);

    const diffs = computeCorrectionDiffs(
      {
        title: "Joshua Bloch",
        authors: ["Joshua Bloch"],
        publisher_name: "Addison-Wesley",
        edition: "3rd Edition",
      },
      {
        title: "Effective Java",
        authors: ["Joshua Bloch"],
        publisher_name: "Addison-Wesley",
        edition: "3rd Edition",
      },
      "ocr"
    );

    expect(diffs).toHaveLength(1);
    expect(diffs[0].field).toBe("title");

    const saved = await savePermanentCorrectionMemory({
      supabase: db.client,
      bookId: "book-broken-1",
      bookCopyId: "copy-broken-1",
      isbn13: "9780134685991",
      edition: "3rd Edition",
      corrections: diffs,
      actorId: "admin-1",
    });

    expect(saved.recordedCount).toBe(1);
    expect(db.deletedIsbns).toContain("9780134685991");

    // Wrong AI output on same edition is overridden permanently
    const appliedSameEd = await applyPermanentCorrectionMemory({
      supabase: db.client,
      isbn13: "9780134685991",
      edition: "3rd Edition",
      metadata: {
        isbn_13: "9780134685991",
        isbn_10: "0134685997",
        title: "Wrong OCR Title",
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
        conflicts: [],
      },
    });
    expect(appliedSameEd.metadata.title).toBe("Effective Java");
    expect(appliedSameEd.appliedFields).toContain("title");

    // Different edition (2nd Edition) does NOT blindly reuse 3rd Edition correction
    const appliedOtherEd = await applyPermanentCorrectionMemory({
      supabase: db.client,
      isbn13: "9780134685991",
      edition: "2nd Edition",
      metadata: {
        isbn_13: "9780134685991",
        isbn_10: "0134685997",
        title: "Effective Java (2nd Ed)",
        subtitle: null,
        authors: ["Joshua Bloch"],
        page_count: 346,
        edition: "2nd Edition",
        volume: null,
        publisher_name: "Addison-Wesley",
        publisher_year: "2008",
        publisher_place: "Boston",
        subjects: [],
        keywords: [],
        description: null,
        language: "en",
        cover_url: null,
        metadata_source: "open_library",
        field_sources: { title: "open_library" },
        conflicts: [],
      },
    });
    expect(appliedOtherEd.appliedFields).toHaveLength(0);
    expect(appliedOtherEd.metadata.title).toBe("Effective Java (2nd Ed)");
  });

  it("scans catalogue anomalies, proposes side-by-side fix without overwriting Price/Accession, and requires explicit apply", async () => {
    const broken = makeBrokenCopy();
    const flagged = classifyCopyAnomalies(broken);
    expect(flagged).not.toBeNull();
    const codes = flagged!.issues.map((i) => i.code);
    expect(codes).toContain("author_as_title");
    expect(codes).toContain("duplicate_authors");
    expect(codes).toContain("publisher_as_author");
    expect(codes).toContain("outdated_extraction_version");

    const db = createAuditMockSupabase([broken]);
    const scan = await scanCatalogueForAnomalies({ supabase: db.client });
    expect(scan.flaggedCount).toBe(1);
    expect(scan.highSeverityCount).toBe(1);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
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

    const { proposal, error } = await reanalyzeFlaggedRecord({
      supabase: db.client,
      copyId: "copy-broken-1",
      actorId: "admin-1",
    });

    expect(error).toBeUndefined();
    expect(proposal?.canAutoApply).toBe(false);
    expect(proposal?.proposedEntry.title).toBe("Effective Java");
    expect(proposal?.proposedEntry.author1).toBe("Joshua Bloch");
    expect(proposal?.proposedEntry.price).toBe("550.00");
    expect(proposal?.proposedEntry.accessionNumber).toBe("000901");
    expect(proposal?.proposedEntry.billNumber).toBe("INV-90");
    expect(db.updatedBooks).toHaveLength(0); // Nothing saved before explicit admin approval!

    const applied = await applyApprovedAuditProposal({
      supabase: db.client,
      copyId: "copy-broken-1",
      approvedEntry: proposal!.proposedEntry,
      extraAuthors: flagged!.extraAuthors,
      actorId: "admin-1",
    });
    expect(applied.success).toBe(true);
    expect(db.updatedBooks.length).toBeGreaterThanOrEqual(1);
    expect(db.updatedBooks[0].title).toBe("Effective Java");
    expect(db.updatedBooks[0].authors).toEqual(["Joshua Bloch", "Fourth CoAuthor"]);
    expect(db.correctionsTable.length).toBeGreaterThanOrEqual(1);
  });

  it("renders Re-Analyze Book, Verify Title and Authors, View Evidence drawer (no fake %) and live anomaly warning", async () => {
    const entry: ExcelBookEntry = {
      accessionNumber: "000501",
      title: "Joshua Bloch",
      subTitle: "",
      author1: "Joshua Bloch",
      auth2: "",
      auth3: "",
      callNumber: "",
      page: "",
      price: "",
      edition: "3rd Edition",
      volume: "",
      dateOfEntry: "2026-12-01",
      isbn13: "9780134685991",
      publisherName: "Addison-Wesley",
      publisherYear: "2018",
      publisherPlace: "",
      subjectName: "",
      keyword: "",
      department: "",
      location: "",
      bookType: "Book",
      billNumber: "",
      billDate: "",
      state: "Good",
    };

    const onReanalyze = vi.fn();
    const onVerifyTitle = vi.fn();

    render(
      <div>
        <DataCompletionDashboard
          entry={entry}
          fieldSources={{ title: "ocr", authors: "ocr" }}
          fieldEvidence={{
            title: {
              originalOcrText: "JOSHUA BLOCH",
              sourcePage: "front_cover",
              evidence: "Top front cover line",
              status: "Extracted from image",
            },
          }}
          verificationStatus="pending_verification"
          onFindMissingDetails={vi.fn()}
          onDeepResearch={vi.fn()}
          onReanalyzeBook={onReanalyze}
          onVerifyTitleAndAuthors={onVerifyTitle}
        />
        <BookDetailsForm
          entry={entry}
          onChange={vi.fn()}
          fieldSources={{ title: "ocr", authors: "ocr" }}
          settings={DEFAULT_SETTINGS}
          verificationStatus="pending_verification"
          onVerificationStatusChange={vi.fn()}
          onSave={vi.fn()}
        />
      </div>
    );

    fireEvent.click(screen.getByRole("button", { name: /Re-Analyze Book/i }));
    expect(onReanalyze).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Verify Title and Authors/i }));
    expect(onVerifyTitle).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /View Evidence/i }));
    await waitFor(() => {
      expect(screen.getByText("JOSHUA BLOCH")).toBeInTheDocument();
      expect(screen.getAllByText("Extracted from image").length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getByText(/Title \("Joshua Bloch"\) is identical to Author/i)).toBeInTheDocument();
  });
});
