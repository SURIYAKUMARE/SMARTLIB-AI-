import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HardwareScanner } from "@/components/scanner/HardwareScanner";
import { ManualScanner } from "@/components/scanner/ManualScanner";
import { CameraScanner, type CameraScanMode } from "@/components/scanner/CameraScanner";
import { BookPhotoScanner, type PhotoSlotItem } from "@/components/scanner/BookPhotoScanner";
import { BookDetailsForm } from "@/components/books/BookDetailsForm";
import { AllBooksClient } from "@/components/books/AllBooksClient";
import { ScanHistoryClient } from "@/components/history/ScanHistoryClient";
import { ToastProvider } from "@/components/ui/toast";
import { createEmptyExcelBookEntry } from "@/lib/excel/constants";
import { DEFAULT_LIBRARY_SETTINGS } from "@/hooks/useSettings";

vi.mock("tesseract.js", () => ({
  createWorker: vi.fn(async () => ({
    recognize: vi.fn(async () => ({
      data: {
        text: "Effective Java\nBy Joshua Bloch\nISBN 9780134685991",
        confidence: 92,
      },
    })),
    terminate: vi.fn(async () => {}),
  })),
}));

vi.mock("@zxing/browser", () => ({
  BrowserMultiFormatReader: class {
    static async listVideoInputDevices() {
      return [];
    }
    async decodeFromImageUrl() {
      return { getText: () => "9780134685991" };
    }
    async decodeFromVideoDevice() {
      return { stop: () => {} };
    }
  },
}));

describe("Scanner & BookDetailsForm Components", () => {
  it("HardwareScanner captures HID keyboard-wedge barcodes with Enter suffix and preserves leading zeros", () => {
    const onDetected = vi.fn();
    render(
      <HardwareScanner
        disabled={false}
        suffix="enter"
        soundEnabled={false}
        vibrationEnabled={false}
        onDetected={onDetected}
      />
    );

    const input = screen.getByLabelText("Hardware Barcode Scanner Input");
    fireEvent.change(input, { target: { value: "009780134685991" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onDetected).toHaveBeenCalledTimes(1);
    expect(onDetected.mock.calls[0][0].rawBarcode).toBe("009780134685991");
  });

  it("HardwareScanner supports Tab suffix without moving focus away", () => {
    const onDetected = vi.fn();
    render(
      <HardwareScanner
        disabled={false}
        suffix="tab"
        soundEnabled={false}
        vibrationEnabled={false}
        onDetected={onDetected}
      />
    );

    const input = screen.getByLabelText("Hardware Barcode Scanner Input");
    fireEvent.change(input, { target: { value: "9780134685991" } });
    fireEvent.keyDown(input, { key: "Tab" });

    expect(onDetected).toHaveBeenCalledTimes(1);
    expect(onDetected.mock.calls[0][0].rawBarcode).toBe("9780134685991");
    expect(onDetected.mock.calls[0][0].detectedFormat).toBe("ISBN-13");
  });

  it("HardwareScanner prevents duplicate consecutive scan submissions within cooldown", () => {
    const onDetected = vi.fn();
    render(
      <HardwareScanner
        disabled={false}
        suffix="enter"
        soundEnabled={false}
        vibrationEnabled={false}
        onDetected={onDetected}
      />
    );

    const input = screen.getByLabelText("Hardware Barcode Scanner Input");
    fireEvent.change(input, { target: { value: "9780134685991" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "9780134685991" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onDetected).toHaveBeenCalledTimes(1);
  });

  it("ManualScanner submits valid ISBN and disables submit when locked", () => {
    const onSubmit = vi.fn();
    const { rerender } = render(
      <ManualScanner disabled={true} onSubmitBarcode={onSubmit} />
    );

    expect(screen.getByLabelText("Manual ISBN or Barcode")).toBeDisabled();

    rerender(<ManualScanner disabled={false} onSubmitBarcode={onSubmit} />);
    const input = screen.getByLabelText("Manual ISBN or Barcode");
    fireEvent.change(input, { target: { value: "9780134685991" } });
    fireEvent.click(screen.getByRole("button", { name: /Fetch Book Details/i }));

    expect(onSubmit).toHaveBeenCalledWith("9780134685991");
  });

  it("BookDetailsForm renders all 24 exact Excel fields and triggers Save and Scan Next", () => {
    const entry = createEmptyExcelBookEntry("000125", "Asia/Kolkata");
    entry.title = "Effective Java";

    const onSave = vi.fn();
    const onSaveAndNext = vi.fn();

    render(
      <BookDetailsForm
        entry={entry}
        onChange={vi.fn()}
        fieldSources={{ title: "google_books" }}
        settings={DEFAULT_LIBRARY_SETTINGS}
        verificationStatus="verified"
        onVerificationStatusChange={vi.fn()}
        onSave={onSave}
        onSaveAndNext={onSaveAndNext}
      />
    );

    const expectedLabels = [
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
    ];

    for (const label of expectedLabels) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole("button", { name: /Save and Scan Next/i }));
    expect(onSaveAndNext).toHaveBeenCalledTimes(1);
  });

  it("CameraScanner renders dual-position Barcode Scan / AI Book Scan toggle (default LEFT) and enforces accession lock in both modes", () => {
    const onModeChange = vi.fn();
    const onCleanup = vi.fn();

    function DualHarness({ locked }: { locked: boolean }) {
      const [mode, setMode] = React.useState<CameraScanMode>("barcode");
      return (
        <CameraScanner
          disabled={locked}
          cameraScanMode={mode}
          onModeSwitchCleanup={onCleanup}
          onCameraScanModeChange={(next) => {
            onModeChange(next);
            setMode(next);
          }}
          aiBookPanel={<div>AI Cover Capture Surface</div>}
          onDetected={vi.fn()}
        />
      );
    }

    const { rerender } = render(<DualHarness locked={true} />);

    const leftRadio = screen.getByRole("radio", { name: /Barcode Scan/i });
    const rightRadio = screen.getByRole("radio", { name: /AI Book Scan/i });
    expect(leftRadio).toHaveAttribute("aria-checked", "true");
    expect(rightRadio).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("button", { name: /Start Camera/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Upload Barcode Image/i })).toBeDisabled();

    // Switch right while locked -> shows Accession Number lock notice for AI Book Scan too
    fireEvent.click(rightRadio);
    expect(onModeChange).toHaveBeenCalledWith("ai_book");
    expect(onCleanup).toHaveBeenCalledWith("ai_book");
    expect(
      screen.getByText(/Enter & confirm Accession Number first to unlock AI Book Scan/i)
    ).toBeInTheDocument();

    // Unlock Accession -> displays AI cover capture surface
    rerender(<DualHarness locked={false} />);
    expect(screen.getByText("AI Cover Capture Surface")).toBeInTheDocument();

    // Switch back left -> restores Barcode Scan controls
    fireEvent.click(leftRadio);
    expect(onModeChange).toHaveBeenCalledWith("barcode");
    expect(screen.getByRole("button", { name: /Start Camera/i })).toBeEnabled();
  });

  it("BookPhotoScanner renders Front/Back Cover capture actions and auto-triggers AI analysis + search when both covers exist", async () => {
    let finishSearch!: () => void;
    const pendingSearch = new Promise<void>((resolve) => { finishSearch = resolve; });
    const mockFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/books/analyze-images")) {
        return new Response(
          JSON.stringify({ configured: true, extracted: {
            title: "Joshua Bloch", authors: ["Effective Java"], subjectName: "Other books", keywords: ["Other books"],
          } }),
          { status: 200 }
        );
      }
      if (url.includes("/api/books/search")) {
        await pendingSearch;
        return new Response(
          JSON.stringify({
            queriesExecuted: ["9780134685991", "Effective Java"],
            providerStatuses: [
              { provider: "google_books", label: "Google Books", status: "found" },
              { provider: "gemini_research", label: "Gemini", status: "skipped" },
              { provider: "openai_research", label: "OpenAI", status: "skipped" },
            ],
            candidates: [
              {
                verdict: "exact_edition_match",
                matchReasons: ["Exact ISBN match"],
                mismatchReasons: [],
                sourceUrl: "https://books.google.com/books?vid=ISBN9780134685991",
                metadata: {
                  isbn_13: "9780134685991",
                  isbn_10: "0134685997",
                  title: "Effective Java",
                  subtitle: null,
                  authors: ["Joshua Bloch"],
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
                  metadata_source: "google_books",
                  field_sources: { title: "google_books" },
                  conflicts: [],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    });

    const onSelectCand = vi.fn();
    const onApply = vi.fn();
    const onUseExtractedTitle = vi.fn();
    const fakeBlob = new Blob(["fake"], { type: "image/jpeg" });
    const fakeFile = new File([fakeBlob], "cover.jpg", { type: "image/jpeg" });
    const makeSlot = (pageType: PhotoSlotItem["pageType"]): PhotoSlotItem => ({
      id: `${pageType}-1`,
      file: fakeFile,
      pageType,
      rotation: 0,
      previewDataUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
      ocrBlob: fakeBlob,
      base64Jpeg: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
      sharpnessScore: 140,
      isBlurry: false,
      isLowResolution: false,
      qualityWarnings: [],
      compressedKb: 12,
    });

    const { rerender } = render(
      <BookPhotoScanner
        photos={[]}
        onPhotosChange={vi.fn()}
        onApplyExtraction={onApply}
        onUseExtractedTitle={onUseExtractedTitle}
        onSearchWithExtracted={vi.fn()}
        onSelectOnlineCandidate={onSelectCand}
      />
    );

    expect(screen.getByRole("button", { name: /Capture Front Cover/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Upload Front Cover/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Capture Back Cover/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Upload Back Cover/i })).toBeInTheDocument();

    rerender(
      <BookPhotoScanner
        photos={[makeSlot("front_cover"), makeSlot("back_cover")]}
        onPhotosChange={vi.fn()}
        onApplyExtraction={onApply}
        onUseExtractedTitle={onUseExtractedTitle}
        onSearchWithExtracted={vi.fn()}
        onSelectOnlineCandidate={onSelectCand}
      />
    );

    await waitFor(() => expect(onApply).toHaveBeenCalledWith(expect.objectContaining({
      title: expect.objectContaining({ value: "Effective Java" }),
      authors: ["Joshua Bloch"],
      subjectName: undefined,
      keywords: [],
    })));
    expect(onSelectCand).not.toHaveBeenCalled();
    finishSearch();
    await waitFor(() => {
      expect(onSelectCand).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.getByRole("button", { name: /Analyze Photos & Find Book Details/i })
    ).toBeInTheDocument();
    expect(screen.getByText("Front Cover Captured")).toBeInTheDocument();
    expect(screen.getByText("Back Cover Captured")).toBeInTheDocument();
    expect(screen.getByText("Auto-filling Book Details")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use Extracted Title" }));
    expect(onUseExtractedTitle).toHaveBeenCalledWith("Effective Java");
    expect(mockFetch.mock.calls.some((c) => String(c[0]).includes("/api/books/search"))).toBe(true);

    rerender(
      <BookPhotoScanner
        photos={[makeSlot("front_cover"), makeSlot("back_cover"), makeSlot("title_page"), makeSlot("copyright_page")]}
        onApplyExtraction={vi.fn()}
        onSearchWithExtracted={vi.fn()}
        onSelectOnlineCandidate={onSelectCand}
      />
    );
    await waitFor(() => expect(onSelectCand).toHaveBeenCalledTimes(2));
    const visionRequests = mockFetch.mock.calls.filter(([url]) => String(url).includes("/api/books/analyze-images"));
    expect(JSON.parse(String(visionRequests.at(-1)?.[1]?.body)).images.map((image: PhotoSlotItem) => image.pageType))
      .toEqual(["front_cover", "back_cover", "title_page", "copyright_page"]);

    rerender(
      <BookPhotoScanner
        photos={[makeSlot("title_page")]}
        onApplyExtraction={onApply}
        onSearchWithExtracted={vi.fn()}
        onSelectOnlineCandidate={onSelectCand}
      />
    );
    await waitFor(() => expect(onSelectCand).toHaveBeenCalledTimes(3));

    mockFetch.mockRestore();
  });

  it("ManualScanner submits Title & Author AI search cleanly and enforces Accession lock", () => {
    const onTitleAuthor = vi.fn();
    const { rerender } = render(
      <ManualScanner
        disabled={true}
        onSubmitBarcode={vi.fn()}
        onSearchByTitleAuthor={onTitleAuthor}
      />
    );

    expect(screen.getByLabelText("Book Title")).toBeDisabled();
    expect(screen.getByLabelText("Author Name")).toBeDisabled();

    rerender(
      <ManualScanner
        disabled={false}
        onSubmitBarcode={vi.fn()}
        onSearchByTitleAuthor={onTitleAuthor}
      />
    );

    fireEvent.change(screen.getByLabelText("Book Title"), {
      target: { value: "Effective Java" },
    });
    fireEvent.change(screen.getByLabelText("Author Name"), {
      target: { value: "Joshua Bloch" },
    });
    fireEvent.change(screen.getByLabelText("Publisher or Edition (Optional)"), {
      target: { value: "3rd Edition" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Search & AI Fill Details/i }));

    expect(onTitleAuthor).toHaveBeenCalledTimes(1);
    expect(onTitleAuthor).toHaveBeenCalledWith({
      title: "Effective Java",
      author: "Joshua Bloch",
      editionOrPublisher: "3rd Edition",
    });
  });

  it("BookDetailsForm triggers AI auto-fill from Title & Author button", () => {
    const entry = createEmptyExcelBookEntry("000888");
    entry.title = "Clean Code";
    entry.author1 = "Robert C. Martin";
    const onAiFill = vi.fn();

    render(
      <BookDetailsForm
        entry={entry}
        onChange={vi.fn()}
        fieldSources={{}}
        settings={DEFAULT_LIBRARY_SETTINGS}
        verificationStatus="pending_verification"
        onVerificationStatusChange={vi.fn()}
        onSave={vi.fn()}
        onAiAutoFillFromForm={onAiFill}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /AI Fill Details from Title & Author/i }));
    expect(onAiFill).toHaveBeenCalledTimes(1);
  });

  it("BookDetailsForm triggers Clear Form when onClear is provided", () => {
    const entry = createEmptyExcelBookEntry("000889");
    const onClear = vi.fn();
    render(
      <BookDetailsForm
        entry={entry}
        onChange={vi.fn()}
        fieldSources={{}}
        settings={DEFAULT_LIBRARY_SETTINGS}
        verificationStatus="pending_verification"
        onVerificationStatusChange={vi.fn()}
        onSave={vi.fn()}
        onClear={onClear}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Clear Form/i }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("AllBooksClient supports Delete Selected, Clear Selection, and Clear & Delete All confirmations", async () => {
    let booksList = [
      {
        id: "copy-1",
        book_id: "b-1",
        accession_number: "000101",
        verification_status: "verified",
        department: "CSE",
        location: "Main Stack",
        book_type: "Book",
        date_of_entry: "2026-12-01",
        excelEntry: {
          ...createEmptyExcelBookEntry("000101"),
          title: "Effective Java",
          author1: "Joshua Bloch",
          isbn13: "9780134685991",
        },
      },
      {
        id: "copy-2",
        book_id: "b-2",
        accession_number: "000102",
        verification_status: "verified",
        department: "CSE",
        location: "Main Stack",
        book_type: "Book",
        date_of_entry: "2026-12-01",
        excelEntry: {
          ...createEmptyExcelBookEntry("000102"),
          title: "Clean Code",
          author1: "Robert C. Martin",
          isbn13: "9780132350884",
        },
      },
    ];

    const deleteBodies: Array<Record<string, unknown>> = [];
    const mockFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/settings")) {
        return new Response(JSON.stringify(DEFAULT_LIBRARY_SETTINGS), {
          status: 200,
        });
      }
      if (url.includes("/api/books") && init?.method === "DELETE") {
        const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        deleteBodies.push(body);
        if (body.action === "delete_selected") {
          const ids = new Set((body.ids as string[]) ?? []);
          booksList = booksList.filter((b) => !ids.has(b.id));
          return new Response(
            JSON.stringify({ success: true, action: "delete_selected", deletedCount: ids.size }),
            { status: 200 }
          );
        }
        if (body.action === "delete_all") {
          const count = booksList.length;
          booksList = [];
          return new Response(
            JSON.stringify({ success: true, action: "delete_all", deletedCount: count }),
            { status: 200 }
          );
        }
      }
      if (url.includes("/api/books")) {
        return new Response(
          JSON.stringify({
            items: booksList,
            total: booksList.length,
            page: 1,
            pageSize: 25,
            totalPages: booksList.length > 0 ? 1 : 0,
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    });

    render(
      <ToastProvider>
        <AllBooksClient userRole="administrator" />
      </ToastProvider>
    );

    await screen.findByText("Effective Java", {}, { timeout: 4000 });

    // Select first book row -> Delete Selected & Clear Selection appear
    fireEvent.click(screen.getByLabelText("Select Accession 000101"));
    expect(screen.getByRole("button", { name: /Clear Selection \(1\)/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Delete Selected \(1\)/i }));
    fireEvent.click(screen.getByRole("button", { name: /Confirm Delete Selected \(1\)/i }));

    await waitFor(() => {
      expect(deleteBodies[0]).toEqual({ action: "delete_selected", ids: ["copy-1"] });
    });

    await waitFor(() => {
      expect(screen.queryByText("Effective Java")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Clean Code")).toBeInTheDocument();

    // Clear & Delete All
    fireEvent.click(screen.getByRole("button", { name: /Clear & Delete All/i }));
    const deleteAllBtn = screen.getByRole("button", { name: /^Delete All Books$/i });
    expect(deleteAllBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Type DELETE ALL to confirm"), {
      target: { value: "DELETE ALL" },
    });
    expect(deleteAllBtn).toBeEnabled();
    fireEvent.click(deleteAllBtn);

    await waitFor(() => {
      expect(deleteBodies[1]).toEqual({
        action: "delete_all",
        confirmText: "DELETE ALL",
        clearIsbnCache: true,
        clearScanHistory: false,
      });
    });

    await screen.findByText("No book records matched");
    mockFetch.mockRestore();
  });

  it("ScanHistoryClient supports single delete, Delete Selected, Clear Selection, and Clear & Delete All", async () => {
    let scanRows = [
      {
        id: "scan-1",
        accession_number: "000201",
        raw_barcode: "9780134685991",
        detected_format: "ISBN-13",
        normalized_isbn_13: "9780134685991",
        normalized_isbn_10: "0134685997",
        book_id: "b1",
        book_copy_id: "c1",
        book_title: "Effective Java",
        scanner_mode: "hardware",
        metadata_source: "google_books",
        scan_result: "saved",
        verification_status: "verified",
        error_message: null,
        scanned_by: "u1",
        staff_name: "Admin",
        scanned_at: "2026-12-01T10:00:00Z",
      },
      {
        id: "scan-2",
        accession_number: "000202",
        raw_barcode: "9780132350884",
        detected_format: "ISBN-13",
        normalized_isbn_13: "9780132350884",
        normalized_isbn_10: "0132350882",
        book_id: "b2",
        book_copy_id: "c2",
        book_title: "Clean Code",
        scanner_mode: "manual",
        metadata_source: "open_library",
        scan_result: "matched",
        verification_status: "verified",
        error_message: null,
        scanned_by: "u1",
        staff_name: "Admin",
        scanned_at: "2026-12-01T10:05:00Z",
      },
    ];

    const deleteCalls: Array<{ url: string; body?: Record<string, unknown> }> = [];
    const mockFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith("/api/scans/") && init?.method === "DELETE") {
        const id = url.split("/api/scans/")[1];
        deleteCalls.push({ url });
        scanRows = scanRows.filter((s) => s.id !== id);
        return new Response(JSON.stringify({ success: true, deletedId: id }), { status: 200 });
      }
      if (url.includes("/api/scans") && init?.method === "DELETE") {
        const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        deleteCalls.push({ url, body });
        if (body.action === "delete_selected") {
          const ids = new Set((body.ids as string[]) ?? []);
          scanRows = scanRows.filter((s) => !ids.has(s.id));
          return new Response(
            JSON.stringify({ success: true, deletedCount: ids.size }),
            { status: 200 }
          );
        }
        if (body.action === "delete_all") {
          const cnt = scanRows.length;
          scanRows = [];
          return new Response(JSON.stringify({ success: true, deletedCount: cnt }), { status: 200 });
        }
      }
      if (url.includes("/api/scans")) {
        return new Response(
          JSON.stringify({
            items: scanRows,
            total: scanRows.length,
            page: 1,
            pageSize: 30,
            totalPages: scanRows.length > 0 ? 1 : 0,
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    });

    render(
      <ToastProvider>
        <ScanHistoryClient userRole="administrator" />
      </ToastProvider>
    );

    await screen.findByText("Effective Java", {}, { timeout: 4000 });

    // Select first scan -> Clear Selection & Delete Selected appear
    fireEvent.click(screen.getByLabelText("Select scan 000201"));
    expect(screen.getByRole("button", { name: /Clear Selection \(1\)/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Delete Selected \(1\)/i }));
    fireEvent.click(screen.getByRole("button", { name: /Confirm Delete Selected \(1\)/i }));

    await waitFor(() => {
      expect(deleteCalls[0]?.body).toEqual({
        action: "delete_selected",
        ids: ["scan-1"],
      });
    });

    await waitFor(() => {
      expect(screen.queryByText("Effective Java")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Clean Code")).toBeInTheDocument();

    // Clear & Delete All Scan History
    fireEvent.click(screen.getByRole("button", { name: /Clear & Delete All/i }));
    const delAllBtn = screen.getByRole("button", { name: /^Delete All Scan History$/i });
    expect(delAllBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type DELETE ALL scan history"), {
      target: { value: "DELETE ALL" },
    });
    expect(delAllBtn).toBeEnabled();
    fireEvent.click(delAllBtn);

    await waitFor(() => {
      expect(deleteCalls[1]?.body).toEqual({
        action: "delete_all",
        confirmText: "DELETE ALL",
      });
    });

    await screen.findByText("No scan events recorded");
    mockFetch.mockRestore();
  });
});
