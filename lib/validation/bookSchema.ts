import { z } from "zod";

const optionalDateString = z
  .string()
  .trim()
  .refine(
    (val) => val === "" || /^\d{4}-\d{2}-\d{2}$/.test(val),
    "Date must be formatted as YYYY-MM-DD"
  );

export const bookEntryFormSchema = z.object({
  accessionNumber: z
    .string()
    .trim()
    .min(1, "Accession Number is required")
    .max(64, "Accession Number must be 64 characters or fewer")
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9\-_/.]{0,63}$/,
      "Use letters, numbers, or - _ / . (must start with letter or digit)"
    ),
  title: z.string().trim().min(1, "Title is required").max(500),
  subTitle: z.string().trim().max(500).default(""),
  author1: z.string().trim().max(200).default(""),
  auth2: z.string().trim().max(200).default(""),
  auth3: z.string().trim().max(200).default(""),
  callNumber: z.string().trim().max(120).default(""),
  page: z
    .string()
    .trim()
    .refine(
      (val) => val === "" || (/^\d+$/.test(val) && Number(val) > 0 && Number(val) <= 50000),
      "Page must be a positive whole number"
    ),
  price: z
    .string()
    .trim()
    .refine(
      (val) => val === "" || (/^\d+(\.\d{1,2})?$/.test(val) && Number(val) >= 0),
      "Price must be a valid non-negative amount (up to 2 decimals)"
    ),
  edition: z.string().trim().max(120).default(""),
  volume: z.string().trim().max(120).default(""),
  dateOfEntry: optionalDateString.refine((val) => val.length > 0, "Date of Entry is required"),
  isbn13: z.string().trim().max(32).default(""),
  publisherName: z.string().trim().max(250).default(""),
  publisherYear: z
    .string()
    .trim()
    .refine(
      (val) => val === "" || /^\d{4}$/.test(val),
      "Publisher Year must be a 4-digit year"
    ),
  publisherPlace: z.string().trim().max(200).default(""),
  subjectName: z.string().trim().max(250).default(""),
  keyword: z.string().trim().max(500).default(""),
  department: z.string().trim().max(150).default(""),
  location: z.string().trim().max(150).default(""),
  bookType: z.enum(["", "Book", "Ref"]).default(""),
  billNumber: z.string().trim().max(120).default(""),
  billDate: optionalDateString.default(""),
  state: z.string().trim().max(100).default(""),
});

export type BookEntryFormValues = z.infer<typeof bookEntryFormSchema>;

export const saveBookPayloadSchema = z.object({
  entry: bookEntryFormSchema,
  isbn10: z.string().trim().max(16).nullable().optional(),
  extraAuthors: z.array(z.string().trim()).optional().default([]),
  description: z.string().nullable().optional(),
  language: z.string().nullable().optional(),
  coverUrl: z.string().nullable().optional(),
  metadataSource: z
    .enum([
      "local_db",
      "isbn_cache",
      "excel_import",
      "google_books",
      "open_library",
      "internet_archive",
      "library_of_congress",
      "crossref",
      "worldcat",
      "isbndb",
      "inflibnet_indcat",
      "indian_isbn_agency",
      "publisher_site",
      "university_library",
      "google_search",
      "gemini_research",
      "openai_research",
      "ocr",
      "gemini_vision",
      "openai_vision",
      "ocr_merged",
      "merged",
      "manual",
    ])
    .optional()
    .default("manual"),
  fieldSources: z.record(z.string()).optional().default({}),
  fieldProvenance: z.record(z.any()).optional(),
  sourceReferences: z.array(z.any()).optional(),
  discoveryMethod: z.string().max(80).nullable().optional(),
  notApplicableFields: z.array(z.string().max(64)).optional().default([]),
  editors: z.array(z.string().trim()).optional().default([]),
  translators: z.array(z.string().trim()).optional().default([]),
  seriesName: z.string().trim().max(250).nullable().optional(),
  reprintYear: z.string().trim().max(16).nullable().optional(),
  initialAiBaseline: z
    .object({
      title: z.string().nullable().optional(),
      subtitle: z.string().nullable().optional(),
      authors: z.array(z.string()).optional(),
      publisherName: z.string().nullable().optional(),
      publisherYear: z.string().nullable().optional(),
      publisherPlace: z.string().nullable().optional(),
      edition: z.string().nullable().optional(),
      volume: z.string().nullable().optional(),
      pageCount: z.union([z.number(), z.string()]).nullable().optional(),
      isbn13: z.string().nullable().optional(),
      subjects: z.array(z.string()).optional(),
      keywords: z.array(z.string()).optional(),
      source: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  rawScannedBarcode: z.string().nullable().optional(),
  detectedFormat: z.string().nullable().optional(),
  scannerMode: z.enum(["camera", "hardware", "manual", "bulk"]).optional().default("manual"),
  verificationStatus: z
    .enum(["verified", "pending_verification", "unmatched"])
    .optional()
    .default("pending_verification"),
  linkBarcodeMapping: z.boolean().optional().default(false),
  overwriteExisting: z.boolean().optional().default(false),
});
