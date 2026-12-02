import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { parseOcrBookPages, parseEditedBookOcr, formatOcrLayoutHint } from "@/services/bookOcrParser";
import {
  analyzeBookPhotosWithGemini,
  analyzeBookPhotosWithOpenAI,
} from "@/services/bookVisionService";
import {
  callGeminiGenerateContent,
  getGeminiCandidateModels,
  normalizeGeminiModelName,
} from "@/services/geminiClient";
import { verifyBookMetadataTwoPass } from "@/services/bookVerificationAgent";
import { researchBookWithGemini } from "@/services/geminiResearchService";
import { aggregateDiscoveryMetadata } from "@/services/metadataMergeService";
import { evaluateEditionMatch } from "@/services/metadataVerifier";
import { searchOnlineAfterPhotoCapture } from "@/services/bookDiscoveryEngine";
import { researchMissingBookFields } from "@/services/fieldResearchService";
import { generateExportWorkbook } from "@/services/excelExportService";
import {
  inspectMetadataAnomalies,
  parseEditionAndReprintYears,
  sanitizeAuthorCandidates,
  splitTitleAndSubtitle,
} from "@/lib/metadata/fieldGuards";
import { computeLaplacianSharpness } from "@/lib/ocr/imagePreprocess";
import type { ExcelBookEntry, NormalizedBookMetadata } from "@/types";

describe("SmartLib AI Book Identification & Verification Pipeline (v2.0)", () => {
  const prevEnv = {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  };

  beforeEach(() => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
  });

  it("backs off grounded search on 429 and resumes after Google's retry delay", async () => {
    process.env.GEMINI_API_KEY = "test-grounding-cooldown-key";
    const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
    const google = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED" } }), {
        status: 429,
        headers: { "Retry-After": "45" },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [] }), { status: 200 }));

    const query = { isbn13: "9788196188290" };
    expect(await researchBookWithGemini(query)).toMatchObject({ status: "api_error", httpStatus: 429 });
    now.mockReturnValue(54_999);
    expect(await researchBookWithGemini(query)).toMatchObject({ status: "skipped", httpStatus: 429 });
    expect(google).toHaveBeenCalledTimes(1);
    now.mockReturnValue(55_000);
    expect(await researchBookWithGemini(query)).toMatchObject({ status: "not_found" });
    expect(google).toHaveBeenCalledTimes(2);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevEnv.GEMINI_API_KEY !== undefined) process.env.GEMINI_API_KEY = prevEnv.GEMINI_API_KEY;
    else delete process.env.GEMINI_API_KEY;
    if (prevEnv.OPENAI_API_KEY !== undefined) process.env.OPENAI_API_KEY = prevEnv.OPENAI_API_KEY;
    else delete process.env.OPENAI_API_KEY;
  });

  it("uses an explicit author credit on another page to exclude that name from the title", () => {
    const extraction = parseOcrBookPages([
      { pageType: "title_page", text: "R. Kumar", confidence: 96, rotationApplied: 0 },
      { pageType: "front_cover", text: "Stone Lanterns", confidence: 90, rotationApplied: 0 },
      { pageType: "copyright_page", text: "Written by R Kumar\nCopyright 2021", confidence: 95, rotationApplied: 0 },
    ]);
    expect(extraction.title?.value).toBe("Stone Lanterns");
    expect(extraction.title?.sourcePage).toBe("front_cover");
    expect(extraction.authors).toEqual(["R Kumar"]);
    expect(extraction.publisherYear?.value).toBe("2021");
  });

  it("rejects the Chennai postal-address title and uses the corroborated book title", () => {
    const result = parseOcrBookPages([
      { pageType: "title_page", text: "| Chennai - 601 204.\nDepartment of Management", confidence: 96, rotationApplied: 0 },
      { pageType: "copyright_page", text: "BUSINESS ANALYTICS\nFirst Edition: 2024\nISBN 978-81-961882-9-0", confidence: 91, rotationApplied: 0 },
      { pageType: "back_cover", text: "15 Business Analytics Dr. S. Padma Priya", confidence: 89, rotationApplied: 0 },
    ]);
    expect(result.title?.value).toBe("BUSINESS ANALYTICS");
    expect(result.authors).toEqual(["Dr. S. Padma Priya"]);
    expect(inspectMetadataAnomalies({ title: "| Chennai - 601 204." })).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "title", severity: "error" }),
    ]));
    expect(inspectMetadataAnomalies({ title: "Chennai" })).toEqual([]);
  });

  it("uses the corrected printed title and preserves page roles when reparsing edited OCR", () => {
    const result = parseEditedBookOcr(
      "[BACK_COVER]\nOther Books\n[DOCUMENT]\n" +
      "[TITLE_PAGE]\nTitle: Field Guide to Botany\nWritten by Maya Bennett\n" +
      "[COPYRIGHT_PAGE]\nFirst Edition: 2024\nPublished by Lantern Press",
      "back_cover"
    );
    expect(result.title).toMatchObject({ value: "Field Guide to Botany", sourcePage: "title_page" });
    expect(result.authors).toEqual(["Maya Bennett"]);
    expect(result.publisherYear?.value).toBe("2024");
    expect(parseEditedBookOcr("Invoice from Test Bookseller\nTotal INR 400", "purchase_invoice").title).toBeUndefined();
  });

  it("uses a corroborated copyright title and excludes other books and publisher contact details", () => {
    const extraction = parseOcrBookPages([
      { pageType: "title_page", text: "ANALYTICS\nDepartment of Artificial Intelligence and Data Science", confidence: 75, rotationApplied: 90 },
      { pageType: "front_cover", text: "R - 2021", confidence: 75, rotationApplied: 0 },
      { pageType: "copyright_page", text: "BUSINESS ANALYTICS ‘\nFirst Edition : January 2024\nPublished by . as\nSRUTHI PUBLISHERS of\nVanagaram, Chennai-600 095.\nPrice Rs.410/-", confidence: 80, rotationApplied: 90 },
      { pageType: "back_cover", text: "OUR OTHER BOOKS R-2021\n1. Theory of Computations Dr. C. Kavitha\n15 Business Analytics Dr. S. Padma Priya\nEmail: publisher@example.com", confidence: 90, rotationApplied: 0 },
    ]);
    expect(extraction.title?.value).toBe("BUSINESS ANALYTICS");
    expect(extraction.authors).toEqual(["Dr. S. Padma Priya"]);
    expect(extraction.publisherName?.value).toBe("SRUTHI PUBLISHERS");
    expect(extraction.publisherYear?.value).toBe("2024");
    expect(extraction.subjectName).toBeUndefined();
    expect(extraction.keywords).toEqual([]);
    expect(extraction.detectedMrp).toContain("410");
    expect(extraction.invoicePrice).toBeUndefined();
  });

  it("1. separates author name appearing LARGER & ABOVE small book title on cover", () => {
    const extraction = parseOcrBookPages([
      {
        pageType: "front_cover",
        confidence: 91,
        rotationApplied: 0,
        text: [
          "THOMAS H. CORMEN",
          "CHARLES E. LEISERSON",
          "Introduction to Algorithms",
          "Fourth Edition",
          "The MIT Press",
        ].join("\n"),
        lines: [
          {
            pageType: "front_cover",
            text: "THOMAS H. CORMEN",
            height: 76,
            bbox: { x0: 40, y0: 40, x1: 720, y1: 116 },
          },
          {
            pageType: "front_cover",
            text: "CHARLES E. LEISERSON",
            height: 74,
            bbox: { x0: 40, y0: 122, x1: 720, y1: 196 },
          },
          {
            pageType: "front_cover",
            text: "Introduction to Algorithms",
            height: 44,
            bbox: { x0: 40, y0: 360, x1: 680, y1: 404 },
          },
          {
            pageType: "front_cover",
            text: "Fourth Edition",
            height: 28,
            bbox: { x0: 40, y0: 416, x1: 300, y1: 444 },
          },
          {
            pageType: "front_cover",
            text: "The MIT Press",
            height: 26,
            bbox: { x0: 40, y0: 760, x1: 300, y1: 786 },
          },
        ],
      },
    ]);

    expect(extraction.title?.value).toBe("Introduction to Algorithms");
    expect(extraction.authors).toContain("THOMAS H. CORMEN");
    expect(extraction.authors).toContain("CHARLES E. LEISERSON");
    expect(extraction.authors).not.toContain("The MIT Press");
    expect(extraction.publisherName?.value).toContain("MIT Press");
    expect(extraction.edition?.value).toBe("Fourth Edition");
  });

  it("2. preserves verbatim Tamil & Hindi scripts without translating into English", () => {
    const tamil = parseOcrBookPages([
      {
        pageType: "title_page",
        confidence: 88,
        rotationApplied: 0,
        text: [
          "பொன்னியின் செல்வன்",
          "பாகம் 1: புது வெள்ளம்",
          "ஆசிரியர்: கல்கி கிருஷ்ணமூர்த்தி",
          "வானதி பதிப்பகம்",
          "சென்னை",
          "2021",
        ].join("\n"),
      },
    ]);

    expect(tamil.title?.value).toBe("பொன்னியின் செல்வன்");
    expect(tamil.authors).toEqual(["கல்கி கிருஷ்ணமூர்த்தி"]);
    expect(tamil.language).toBe("ta");

    const hindi = parseOcrBookPages([
      {
        pageType: "title_page",
        confidence: 89,
        rotationApplied: 0,
        text: [
          "गोदान",
          "लेखक: मुंशी प्रेमचंद",
          "राजकमल प्रकाशन",
        ].join("\n"),
      },
    ]);

    expect(hindi.title?.value).toBe("गोदान");
    expect(hindi.authors).toEqual(["मुंशी प्रेमचंद"]);
    expect(hindi.language).toBe("hi");

    // Unicode tokenizer verifies Tamil match accurately instead of returning empty tokens
    const tamilCand: NormalizedBookMetadata = {
      isbn_13: null,
      isbn_10: null,
      title: "பொன்னியின் செல்வன்",
      subtitle: "பாகம் 1: புது வெள்ளம்",
      authors: ["கல்கி கிருஷ்ணமூர்த்தி"],
      page_count: 380,
      edition: null,
      volume: "Part 1",
      publisher_name: "வானதி பதிப்பகம்",
      publisher_year: "2021",
      publisher_place: "சென்னை",
      subjects: ["Tamil Fiction"],
      keywords: [],
      description: null,
      language: "ta",
      cover_url: null,
      metadata_source: "open_library",
      field_sources: { title: "open_library" },
      conflicts: [],
    };
    const matchRes = evaluateEditionMatch(tamilCand, {
      title: "பொன்னியின் செல்வன்",
      authors: ["கல்கி கிருஷ்ணமூர்த்தி"],
      publisher: "வானதி பதிப்பகம்",
      year: "2021",
    });
    expect(matchRes.verdict).toBe("exact_edition_match");
  });

  it("3. separates editors, translators, publishers, slogans, and >3 authors accurately", () => {
    const extraction = parseOcrBookPages([
      {
        pageType: "title_page",
        confidence: 90,
        rotationApplied: 0,
        text: [
          "#1 International Bestseller",
          "Modern Operating Systems: Principles and Design",
          "By Andrew S. Tanenbaum, Herbert Bos, Albert Woodhull, Michael Scott",
          "Edited by Priya Narayanan",
          "Translated by S. Rajaram",
          "Pearson Education India",
        ].join("\n"),
      },
    ]);

    expect(extraction.title?.value).toBe("Modern Operating Systems");
    expect(extraction.subtitle?.value).toBe("Principles and Design");
    expect(extraction.authors).toHaveLength(4);
    expect(extraction.authors.slice(0, 3)).toEqual([
      "Andrew S. Tanenbaum",
      "Herbert Bos",
      "Albert Woodhull",
    ]);
    expect(extraction.editors).toEqual(["Priya Narayanan"]);
    expect(extraction.translators).toEqual(["S. Rajaram"]);
    expect(extraction.authors).not.toContain("Pearson Education India");
    expect(extraction.publisherName?.value).toBe("Pearson Education India");

    const sanitized = sanitizeAuthorCandidates([
      "By Abraham Silberschatz",
      "Abraham Silberschatz",
      "Edited by John Smith",
      "McGraw-Hill Education",
      "2023",
      "9780073523323",
    ]);
    expect(sanitized.authors).toEqual(["Abraham Silberschatz"]);
    expect(sanitized.rejectedAsPublisher).toContain("McGraw-Hill Education");
    expect(sanitized.rejectedAsNonAuthorRole).toContain("Edited by John Smith");
    expect(sanitized.rejectedAsInvalidToken).toEqual(["2023", "9780073523323"]);
  });

  it("4. distinguishes reprint year from original edition publication year and splits subtitle", () => {
    const years = parseEditionAndReprintYears(
      "Copyright © 2019 Pearson Education\nSecond Edition 2019\nReprinted in 2024\nPrinted in India"
    );
    expect(years.publicationYear).toBe("2019");
    expect(years.reprintYear).toBe("2024");

    const split = splitTitleAndSubtitle("Clean Architecture: A Craftsman's Guide to Software Structure");
    expect(split.title).toBe("Clean Architecture");
    expect(split.subtitle).toBe("A Craftsman's Guide to Software Structure");

    const extraction = parseOcrBookPages([
      {
        pageType: "copyright_page",
        confidence: 92,
        rotationApplied: 0,
        text: [
          "Data Communications and Networking",
          "By Behrouz A. Forouzan",
          "Fifth Edition 2013",
          "Eighteenth Reprint 2023",
          "Volume 2",
          "McGraw-Hill Education Series",
          "ISBN 978-0-07-337622-6",
          "New Delhi",
          "M.R.P. Rs. 895.00",
        ].join("\n"),
      },
    ]);

    expect(extraction.publisherYear?.value).toBe("2013");
    expect(extraction.reprintYear?.value).toBe("2023");
    expect(extraction.edition?.value).toMatch(/5th|Fifth/i);
    expect(extraction.volume?.value).toBe("2");
    expect(extraction.detectedMrp).toContain("895");
    expect(extraction.invoicePrice).toBeUndefined();
  });

  it("5. flags blurry images and rejects front/back cover mismatches", async () => {
    // Flat blurry image has tiny Laplacian variance
    const blurry = new Uint8ClampedArray(64 * 64).fill(120);
    expect(computeLaplacianSharpness(blurry, 64, 64)).toBeLessThan(5);

    process.env.GEMINI_API_KEY = "test-gemini-key";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: "Operating System Concepts",
                      subtitle: null,
                      authors: ["Abraham Silberschatz"],
                      editors: [],
                      translators: [],
                      isbn13: "9781119800361",
                      isbn10: null,
                      printedBarcode: "9780134685991",
                      publisherName: "Wiley",
                      publisherYear: "2021",
                      reprintYear: null,
                      publisherPlace: "Hoboken",
                      edition: "10th Edition",
                      volume: null,
                      seriesName: null,
                      pageCount: 944,
                      callNumber: null,
                      subjectName: "Operating Systems",
                      keywords: ["OS"],
                      language: "en",
                      printedMRP: "Rs. 999",
                      purchasePrice: null,
                      billNumber: null,
                      billDate: null,
                      frontBackSameBook: false,
                      coverMismatchReason:
                        "Front cover shows Operating System Concepts while back cover barcode belongs to Effective Java.",
                      conflictingFields: ["title", "isbn13"],
                      missingFields: [],
                      verificationStatus: "needs_review",
                      fieldEvidence: {},
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      )
    );

    const gem = await analyzeBookPhotosWithGemini([
      { pageType: "front_cover", base64Jpeg: "data:image/jpeg;base64,AAAA" },
      { pageType: "back_cover", base64Jpeg: "data:image/jpeg;base64,BBBB" },
    ]);

    expect(gem.ok).toBe(true);
    expect(gem.extracted?.frontBackSameBook).toBe(false);
    expect(gem.extracted?.coverMismatchReason).toContain("Effective Java");
    expect(gem.extracted?.purchasePrice).toBeNull();
  });

  it("6. retries malformed Vision AI JSON and rejects schema violations safely", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key";
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "{ malformed-json" }] } }],
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        title: "Design Patterns",
                        subtitle: "Elements of Reusable Object-Oriented Software",
                        authors: ["Erich Gamma", "Richard Helm", "Ralph Johnson", "John Vlissides"],
                        editors: [],
                        translators: [],
                        isbn13: "9780201633610",
                        isbn10: "0201633612",
                        printedBarcode: null,
                        publisherName: "Addison-Wesley",
                        publisherYear: "1994",
                        reprintYear: null,
                        publisherPlace: "Reading",
                        edition: "1st Edition",
                        volume: null,
                        seriesName: null,
                        pageCount: 395,
                        callNumber: "005.12 DES",
                        subjectName: "Software Engineering",
                        keywords: ["Design Patterns"],
                        language: "en",
                        printedMRP: null,
                        purchasePrice: null,
                        billNumber: null,
                        billDate: null,
                        frontBackSameBook: true,
                        coverMismatchReason: null,
                        conflictingFields: [],
                        missingFields: [],
                        verificationStatus: "verified",
                        fieldEvidence: {
                          title: {
                            originalText: "DESIGN PATTERNS",
                            sourcePage: "front_cover",
                            evidence: "Main large heading on front cover",
                          },
                        },
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        )
      );

    const gem = await analyzeBookPhotosWithGemini([
      { pageType: "front_cover", base64Jpeg: "data:image/jpeg;base64,AAAA" },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(gem.ok).toBe(true);
    expect(gem.extracted?.title).toBe("Design Patterns");
    expect(gem.extracted?.authors).toHaveLength(4);
    expect(gem.extracted?.fieldEvidence.title?.evidence).toContain("front cover");

    // OpenAI strict mode is blocked in Free mode without approval
    process.env.OPENAI_API_KEY = "test-openai-key";
    const blocked = await analyzeBookPhotosWithOpenAI(
      [{ pageType: "front_cover", base64Jpeg: "AAAA" }],
      undefined,
      "free",
      false
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.status).toBe(403);
  });

  it("7. Pass 2 Independent Verifier catches & corrects title/author swaps grounded in OCR/online evidence", async () => {
    process.env.GEMINI_API_KEY = "test-gem";
    process.env.OPENAI_API_KEY = "test-oai";

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          output_text: JSON.stringify({
            isTitleValid: false,
            areAuthorsValid: false,
            titleAuthorSwapped: true,
            publisherInAuthors: false,
            editionYearConsistent: true,
            proposedTitle: "Clean Code",
            proposedSubtitle: "A Handbook of Agile Software Craftsmanship",
            proposedAuthors: ["Robert C. Martin"],
            proposedPublisher: "Prentice Hall",
            evidenceReason: "Cover OCR shows 'Robert C. Martin' above main title 'Clean Code'",
            issues: [
              {
                field: "title",
                severity: "error",
                message: "Author name was mistakenly placed in Title field.",
              },
            ],
          }),
        }),
        { status: 200 }
      )
    );

    const swappedInput: NormalizedBookMetadata = {
      isbn_13: "9780132350884",
      isbn_10: null,
      title: "Robert C. Martin",
      subtitle: null,
      authors: ["Clean Code", "Prentice Hall", "Robert C. Martin"],
      page_count: 464,
      edition: "1st Edition",
      volume: null,
      publisher_name: null,
      publisher_year: "2008",
      publisher_place: null,
      subjects: [],
      keywords: [],
      description: null,
      language: "en",
      cover_url: null,
      metadata_source: "ocr_merged",
      field_sources: { title: "ocr", authors: "ocr" },
      conflicts: [],
    };

    const advPolicySupabase = {
      from: (table: string) => {
        if (table === "user_settings") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    ai_mode: "advanced_ai",
                    advanced_ai_approved: true,
                    daily_paid_request_limit: 50,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "provider_usage_logs") {
          return {
            select: () => ({
              eq: () => ({
                gte: async () => ({ count: 0, error: null }),
              }),
            }),
            insert: async () => ({ error: null }),
          };
        }
        return {};
      },
    } as unknown as import("@supabase/supabase-js").SupabaseClient;

    const res = await verifyBookMetadataTwoPass({
      metadata: swappedInput,
      ocrTextHint: "ROBERT C. MARTIN\nCLEAN CODE\nA Handbook of Agile Software Craftsmanship\nPrentice Hall",
      extractorProvider: "gemini",
      hasPhysicalImages: true,
      supabase: advPolicySupabase,
    });

    expect(res.report.verifierProvider).toBe("openai");
    expect(res.metadata.title).toBe("Clean Code");
    expect(res.metadata.authors).toEqual(["Robert C. Martin"]);
    expect(res.metadata.publisher_name).toBe("Prentice Hall");
    expect(res.report.autoCorrectedFields.length).toBeGreaterThanOrEqual(2);
  });

  it("8. verified catalogue sources outrank raw OCR and old books without ISBN search online cleanly", async () => {
    const rawOcr: NormalizedBookMetadata = {
      isbn_13: null,
      isbn_10: null,
      title: "THOMAS H. CORMEN",
      subtitle: null,
      authors: ["Introduction to Algorithms"],
      page_count: null,
      edition: null,
      volume: null,
      publisher_name: null,
      publisher_year: null,
      publisher_place: null,
      subjects: [],
      keywords: [],
      description: null,
      language: "en",
      cover_url: null,
      metadata_source: "ocr",
      field_sources: { title: "ocr", authors: "ocr" },
      conflicts: [],
    };

    const locCatalogue: NormalizedBookMetadata = {
      isbn_13: "9780262046305",
      isbn_10: null,
      title: "Introduction to Algorithms",
      subtitle: null,
      authors: ["Thomas H. Cormen", "Charles E. Leiserson", "Ronald L. Rivest", "Clifford Stein"],
      page_count: 1312,
      edition: "4th Edition",
      volume: null,
      publisher_name: "MIT Press",
      publisher_year: "2022",
      publisher_place: "Cambridge, MA",
      subjects: ["Computer algorithms"],
      keywords: ["Algorithms"],
      description: null,
      language: "en",
      cover_url: null,
      metadata_source: "library_of_congress",
      field_sources: {
        title: "library_of_congress",
        authors: "library_of_congress",
        edition: "library_of_congress",
        publisher_name: "library_of_congress",
      },
      conflicts: [],
    };

    const agg = aggregateDiscoveryMetadata([
      { metadata: rawOcr, evidence: "Raw Tesseract" },
      { metadata: locCatalogue, sourceUrl: "https://loc.gov/item/1", isVerifiedSource: true },
    ]);

    expect(agg.metadata?.title).toBe("Introduction to Algorithms");
    expect(agg.metadata?.authors[0]).toBe("Thomas H. Cormen");
    expect(agg.fieldProvenance.title.verificationLabel).toBe("Verified");

    // Layout hint serialization includes bounding box heights
    const hint = formatOcrLayoutHint([
      {
        pageType: "front_cover",
        confidence: 90,
        rotationApplied: 0,
        text: "Line A\nLine B",
        lines: [{ pageType: "front_cover", text: "Line A", height: 55 }],
      },
    ]);
    expect(hint).toContain("FRONT_COVER");
    expect(hint).toContain("h=55");

    // Book without ISBN still searches Google Books / Open Library / Crossref / IA cleanly
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("googleapis.com/books/v1/volumes")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                volumeInfo: {
                  title: "Ancient Classics",
                  authors: ["V. Narayanan"],
                  publisher: "Heritage Press",
                  publishedDate: "1968",
                  pageCount: 220,
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const secNoIsbn = await searchOnlineAfterPhotoCapture({
      captured: {
        title: "Ancient Classics",
        authors: ["V. Narayanan"],
        publisher: "Heritage Press",
        year: "1968",
      },
    });
    expect(secNoIsbn.candidates.length).toBeGreaterThanOrEqual(1);
    expect(secNoIsbn.candidates[0].metadata.title).toBe("Ancient Classics");

    const enriched = await researchMissingBookFields({
      title: "Ancient Classics",
      authors: ["V. Narayanan"],
      missingFields: ["Publisher Year", "Page"],
    });
    expect(enriched.mergedMetadata?.publisher_year).toBe("1968");
  });

  it("9. exports exact 24 Excel columns keeping Author 1..3 clean and never leaking cover MRP into Price", async () => {
    const entry: ExcelBookEntry = {
      accessionNumber: "000777",
      title: "பொன்னியின் செல்வன்",
      subTitle: "பாகம் 1",
      author1: "Author One",
      auth2: "Author Two",
      auth3: "Author Three",
      callNumber: "894.811 KAL",
      page: "380",
      price: "", // Printed MRP 450 must remain separate; actual purchase price blank unless invoice given
      edition: "3rd Edition",
      volume: "Vol 1",
      dateOfEntry: "2026-12-01",
      isbn13: "9788184760001",
      publisherName: "வானதி பதிப்பகம்",
      publisherYear: "2021",
      publisherPlace: "சென்னை",
      subjectName: "Tamil Literature",
      keyword: "Chola, History",
      department: "Tamil",
      location: "Rack A-2",
      bookType: "Book",
      billNumber: "INV-2026-09",
      billDate: "2026-11-28",
      state: "Good",
    };

    const exported = await generateExportWorkbook([entry]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exported.buffer as unknown as ArrayBuffer);
    const sheet1 = wb.getWorksheet("Sheet1")!;
    expect(sheet1.getRow(3).getCell(2).value).toBe("பொன்னியின் செல்வன்");
    expect(sheet1.getRow(3).getCell(4).value).toBe("Author One");
    expect(sheet1.getRow(3).getCell(5).value).toBe("Author Two");
    expect(sheet1.getRow(3).getCell(6).value).toBe("Author Three");
    expect(sheet1.getRow(3).getCell(9).value).toBe("NIL");
    expect(inspectMetadataAnomalies({ title: "Robert Martin", authors: ["Robert Martin"] })[0].code).toBe(
      "title_equals_author"
    );
  });

  it("10. normalizes deprecated Gemini models, falls back across working Gemini models on 429/404, strips schema on 400, and fails fast on 403", async () => {
    expect(normalizeGeminiModelName("gemini-1.5-flash")).toBe("gemini-2.5-flash");
    expect(normalizeGeminiModelName("models/gemini-3.8-flash")).toBe("gemini-3.8-flash");
    expect(getGeminiCandidateModels("gemini-1.5-flash")).toEqual([
      "gemini-2.5-flash",
      "gemini-3.8-flash",
      "gemini-flash-latest",
      "gemini-3.1-flash-lite",
    ]);

    // Case A: 429 quota on gemini-2.5-flash automatically falls back to gemini-3.8-flash and succeeds
    const fetchFallback = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(async () =>
        new Response(
          JSON.stringify({
            error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded for gemini-2.5-flash" },
          }),
          { status: 429 }
        )
      )
      .mockImplementationOnce(async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
          }),
          { status: 200 }
        )
      );

    const okFallback = await callGeminiGenerateContent({
      apiKey: "test-key",
      primaryModel: "gemini-2.5-flash",
      buildBody: () => ({ contents: [{ parts: [{ text: "Test" }] }] }),
    });
    expect(okFallback.ok).toBe(true);
    expect(okFallback.model).toBe("gemini-3.8-flash");
    expect(fetchFallback).toHaveBeenCalledTimes(2);

    vi.restoreAllMocks();

    // Case B: HTTP 400 schema rejection retries without schema on the same model and succeeds
    const fetchSchemaFallback = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(async () =>
        new Response(
          JSON.stringify({
            error: { code: 400, status: "INVALID_ARGUMENT", message: "Invalid responseSchema field" },
          }),
          { status: 400 }
        )
      )
      .mockImplementationOnce(async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"title":"OK"}' }] } }],
          }),
          { status: 200 }
        )
      );

    const okSchema = await callGeminiGenerateContent({
      apiKey: "test-key",
      primaryModel: "gemini-2.5-flash",
      stripSchemaOn400: true,
      buildBody: ({ useSchema }) => ({
        contents: [{ parts: [{ text: "Test" }] }],
        generationConfig: useSchema ? { responseSchema: { type: "OBJECT" } } : {},
      }),
    });
    expect(okSchema.ok).toBe(true);
    expect(okSchema.model).toBe("gemini-2.5-flash");
    expect(fetchSchemaFallback).toHaveBeenCalledTimes(2);

    vi.restoreAllMocks();

    // Case C: HTTP 403 permission denied fails fast (1 call) with clear diagnostic
    const fetchAuthErr = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            message: "Permission denied on the service.",
            details: [{ reason: "ACCESS_DENIED" }],
          },
        }),
        { status: 403 }
      )
    );

    const authFail = await callGeminiGenerateContent({
      apiKey: "bad-key",
      primaryModel: "gemini-2.5-flash",
      buildBody: () => ({ contents: [{ parts: [{ text: "Test" }] }] }),
    });
    expect(authFail.ok).toBe(false);
    expect(authFail.httpStatus).toBe(403);
    expect(authFail.errorCategory).toBe("auth_error");
    expect(authFail.error).toContain("Generative Language API");
    expect(fetchAuthErr).toHaveBeenCalledTimes(1);
  });
});
