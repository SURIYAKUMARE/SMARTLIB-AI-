import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { HardwareScanner } from "@/components/scanner/HardwareScanner";
import { ManualScanner } from "@/components/scanner/ManualScanner";
import { CameraScanner, type CameraScanMode } from "@/components/scanner/CameraScanner";
import { BookPhotoScanner, type PhotoSlotItem } from "@/components/scanner/BookPhotoScanner";
import { BookDetailsForm } from "@/components/books/BookDetailsForm";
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
    const mockFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/books/analyze-images")) {
        return new Response(
          JSON.stringify({ configured: false, extracted: null, warnings: ["Free OCR used"] }),
          { status: 200 }
        );
      }
      if (url.includes("/api/books/search")) {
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
    const fakeBlob = new Blob(["fake"], { type: "image/jpeg" });
    const fakeFile = new File([fakeBlob], "cover.jpg", { type: "image/jpeg" });
    const makeSlot = (pageType: "front_cover" | "back_cover"): PhotoSlotItem => ({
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
        onApplyExtraction={vi.fn()}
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
        onApplyExtraction={vi.fn()}
        onSearchWithExtracted={vi.fn()}
        onSelectOnlineCandidate={onSelectCand}
      />
    );

    await waitFor(() => {
      expect(onSelectCand).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.getByRole("button", { name: /Analyze Photos & Find Book Details/i })
    ).toBeInTheDocument();
    expect(screen.getByText("Front Cover Captured")).toBeInTheDocument();
    expect(screen.getByText("Back Cover Captured")).toBeInTheDocument();
    expect(screen.getByText("Auto-filling Book Details")).toBeInTheDocument();
    expect(mockFetch.mock.calls.some((c) => String(c[0]).includes("/api/books/search"))).toBe(true);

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
});
