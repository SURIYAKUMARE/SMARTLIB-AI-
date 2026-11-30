import { describe, expect, it } from "vitest";
import { incrementAccessionNumber, validateAccessionNumber } from "@/lib/barcode/accession";

describe("accession helpers", () => {
  it("validates numeric, zero-padded, and alphanumeric accession numbers", () => {
    expect(validateAccessionNumber("1001")).toEqual({ valid: true, value: "1001" });
    expect(validateAccessionNumber("000125")).toEqual({ valid: true, value: "000125" });
    expect(validateAccessionNumber("LIB-2026-001")).toEqual({
      valid: true,
      value: "LIB-2026-001",
    });
    expect(validateAccessionNumber("  0042  ")).toEqual({ valid: true, value: "0042" });
  });

  it("rejects empty or invalid accession numbers", () => {
    expect(validateAccessionNumber("").valid).toBe(false);
    expect(validateAccessionNumber("-100").valid).toBe(false);
    expect(validateAccessionNumber("100 200").valid).toBe(false);
  });

  it("increments accession numbers while preserving zero-padding and prefixes", () => {
    expect(incrementAccessionNumber("1001")).toBe("1002");
    expect(incrementAccessionNumber("000125")).toBe("000126");
    expect(incrementAccessionNumber("009")).toBe("010");
    expect(incrementAccessionNumber("LIB-2026-009")).toBe("LIB-2026-010");
    expect(incrementAccessionNumber("", "CS-")).toBe("CS-001");
  });
});
