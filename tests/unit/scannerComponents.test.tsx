import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { HardwareScanner } from "@/components/scanner/HardwareScanner";
import { ManualScanner } from "@/components/scanner/ManualScanner";
import { BookDetailsForm } from "@/components/books/BookDetailsForm";
import { createEmptyExcelBookEntry } from "@/lib/excel/constants";
import { DEFAULT_LIBRARY_SETTINGS } from "@/hooks/useSettings";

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
});
