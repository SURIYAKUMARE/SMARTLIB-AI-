import { describe, expect, it } from "vitest";
import { validateBarcode } from "@/services/barcodeValidator";

describe("barcodeValidator", () => {
  it("recognizes valid ISBN-13 and ISBN-10 as ISBNs", () => {
    const isbn13 = validateBarcode("9780134685991");
    expect(isbn13.isValid).toBe(true);
    expect(isbn13.isIsbn).toBe(true);
    expect(isbn13.format).toBe("ISBN-13");

    const isbn10 = validateBarcode("0134685997");
    expect(isbn10.isValid).toBe(true);
    expect(isbn10.isIsbn).toBe(true);
    expect(isbn10.isbn13).toBe("9780134685991");
  });

  it("does not treat non-ISBN EAN-13, UPC-A, EAN-8, or Code 128 barcodes as ISBNs", () => {
    const ean13 = validateBarcode("4006381333931");
    expect(ean13.isValid).toBe(true);
    expect(ean13.isIsbn).toBe(false);
    expect(ean13.format).toBe("EAN-13");

    const upca = validateBarcode("036000291452");
    expect(upca.isValid).toBe(true);
    expect(upca.isIsbn).toBe(false);
    expect(upca.format).toBe("UPC-A");
    expect(upca.normalizedBarcode).toBe("036000291452");

    const ean8 = validateBarcode("96385074");
    expect(ean8.isValid).toBe(true);
    expect(ean8.isIsbn).toBe(false);
    expect(ean8.format).toBe("EAN-8");

    const code39 = validateBarcode("LIB-00045");
    expect(code39.isValid).toBe(true);
    expect(code39.isIsbn).toBe(false);
    expect(code39.normalizedBarcode).toBe("LIB-00045");
  });

  it("flags QR code URLs without treating them as ISBNs", () => {
    const qr = validateBarcode("https://example.edu/book/9780134685991", "QR-CODE");
    expect(qr.isValid).toBe(true);
    expect(qr.isIsbn).toBe(false);
    expect(qr.format).toBe("QR-CODE");
    expect(qr.containsUrl).toBe(true);
  });

  it("rejects corrupted ISBN-13 checksums", () => {
    const bad = validateBarcode("9780134685999");
    expect(bad.isValid).toBe(false);
    expect(bad.isIsbn).toBe(false);
  });
});
