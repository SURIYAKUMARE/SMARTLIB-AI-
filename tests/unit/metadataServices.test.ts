import { afterEach, describe, expect, it, vi } from "vitest";
import { lookupBookByBarcode } from "@/services/bookLookupService";
import { mergeNormalizedMetadata } from "@/lib/metadata/normalize";
import type { NormalizedBookMetadata } from "@/types";

describe("bookLookupService & metadata normalization", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("rejects mismatched edition ISBNs from Google Books and falls back cleanly to Open Library", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("googleapis.com")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                volumeInfo: {
                  title: "Wrong Edition",
                  industryIdentifiers: [
                    { type: "ISBN_13", identifier: "9780000000002" },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes("openlibrary.org/api/books")) {
        return new Response(
          JSON.stringify({
            "ISBN:9780134685991": {
              title: "Effective Java",
              authors: [{ name: "Joshua Bloch" }],
              publishers: [{ name: "Addison-Wesley" }],
              publish_places: [{ name: "Boston" }],
              publish_date: "2018",
              number_of_pages: 412,
              identifiers: { isbn_13: ["9780134685991"], isbn_10: ["0134685997"] },
            },
          }),
          { status: 200 }
        );
      }

      return new Response(JSON.stringify({}), { status: 404 });
    });

    const result = await lookupBookByBarcode("9780134685991");
    expect(fetchMock).toHaveBeenCalled();
    expect(result.found).toBe(true);
    expect(result.source).toBe("open_library");
    expect(result.metadata?.title).toBe("Effective Java");
    expect(result.metadata?.publisher_place).toBe("Boston");
  });

  it("flags conflicts when Google Books and Open Library disagree on page count or publisher", () => {
    const google: NormalizedBookMetadata = {
      isbn_13: "9780134685991",
      isbn_10: "0134685997",
      title: "Effective Java",
      subtitle: null,
      authors: ["Joshua Bloch"],
      page_count: 416,
      edition: null,
      volume: null,
      publisher_name: "Addison-Wesley Professional",
      publisher_year: "2018",
      publisher_place: null,
      subjects: ["Computers"],
      keywords: ["Computers"],
      description: null,
      language: "en",
      cover_url: null,
      metadata_source: "google_books",
      field_sources: { title: "google_books", page_count: "google_books" },
      conflicts: [],
    };

    const openLib: NormalizedBookMetadata = {
      isbn_13: "9780134685991",
      isbn_10: "0134685997",
      title: "Effective Java",
      subtitle: "Programming Language Guide",
      authors: ["Joshua Bloch"],
      page_count: 412,
      edition: "3rd ed.",
      volume: null,
      publisher_name: "Addison-Wesley",
      publisher_year: "2018",
      publisher_place: "Boston",
      subjects: ["Java"],
      keywords: ["Java"],
      description: null,
      language: null,
      cover_url: null,
      metadata_source: "open_library",
      field_sources: {
        title: "open_library",
        page_count: "open_library",
        publisher_place: "open_library",
        edition: "open_library",
      },
      conflicts: [],
    };

    const merged = mergeNormalizedMetadata(google, openLib)!;
    expect(merged.metadata_source).toBe("merged");
    expect(merged.publisher_place).toBe("Boston");
    expect(merged.edition).toBe("3rd ed.");
    expect(merged.conflicts.some((c) => c.field === "page_count")).toBe(true);
    expect(merged.conflicts.some((c) => c.field === "publisher_name")).toBe(true);
  });

  it("gracefully handles Google Books 429 quota error and returns found=false if Open Library also misses", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("googleapis.com")) {
        return new Response(JSON.stringify({ error: { code: 429 } }), { status: 429 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const result = await lookupBookByBarcode("9780201633610");
    expect(result.found).toBe(false);
    expect(result.warnings.some((w) => w.includes("quota"))).toBe(true);
  });
});
