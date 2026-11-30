import { describe, expect, it } from "vitest";
import {
  isValidIsbn10,
  isValidIsbn13,
  isbn10ToIsbn13,
  isbn13ToIsbn10,
  normalizeIsbn,
} from "@/services/isbnNormalizer";

describe("isbnNormalizer", () => {
  it("validates valid ISBN-10 including trailing X and hyphens", () => {
    expect(isValidIsbn10("0134685997")).toBe(true);
    expect(isValidIsbn10("0-13-468599-7")).toBe(true);
    expect(isValidIsbn10("155860832X")).toBe(true);
    expect(isValidIsbn10("155860832x")).toBe(true);
    expect(isValidIsbn10("0134685998")).toBe(false);
  });

  it("validates valid ISBN-13 for both 978 and 979 prefixes", () => {
    expect(isValidIsbn13("9780134685991")).toBe(true);
    expect(isValidIsbn13("978-0-13-468599-1")).toBe(true);
    expect(isValidIsbn13("9791032300008")).toBe(true);
    expect(isValidIsbn13("9780134685992")).toBe(false);
    expect(isValidIsbn13("9770134685991")).toBe(false);
  });

  it("converts ISBN-10 to ISBN-13 and 978-ISBN-13 back to ISBN-10", () => {
    expect(isbn10ToIsbn13("0134685997")).toBe("9780134685991");
    expect(isbn10ToIsbn13("155860832X")).toBe("9781558608320");
    expect(isbn13ToIsbn10("9780134685991")).toBe("0134685997");
    expect(isbn13ToIsbn10("9791032300008")).toBeNull();
  });

  it("normalizes prefixed ISBN inputs cleanly", () => {
    const res = normalizeIsbn("ISBN 0-13-468599-7");
    expect(res.isValid).toBe(true);
    expect(res.isbn13).toBe("9780134685991");
    expect(res.isbn10).toBe("0134685997");
    expect(res.format).toBe("ISBN-10");
  });
});
