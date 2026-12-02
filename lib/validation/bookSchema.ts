import { z } from "zod";
import { normalizeBookFieldValue } from "@/lib/excel/constants";
import { looksLikeAddressOrContact } from "@/lib/metadata/fieldGuards";

const missingAsEmpty = (value: unknown) => typeof value === "string" ? normalizeBookFieldValue(value) : value;
const textField = (max: number) => z.preprocess(missingAsEmpty, z.string().max(max).default(""));

const optionalDateString = z.preprocess(missingAsEmpty, z.string()
  .refine(
    (val) => val === "" || /^\d{4}-\d{2}-\d{2}$/.test(val),
    "Date must be formatted as YYYY-MM-DD"
  ));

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
  title: z.preprocess(missingAsEmpty, z.string().min(1, "Title is required").max(500)
    .refine((value) => !looksLikeAddressOrContact(value), "Enter the printed book title instead of an address or contact line.")),
  subTitle: textField(500),
  author1: textField(200),
  auth2: textField(200),
  auth3: textField(200),
  callNumber: textField(120),
  page: z.preprocess(missingAsEmpty, z.string()
    .refine(
      (val) => val === "" || (/^\d+$/.test(val) && Number(val) > 0 && Number(val) <= 50000),
      "Page must be a positive whole number"
    )),
  price: z.preprocess(missingAsEmpty, z.string()
    .refine(
      (val) => val === "" || (/^\d+(\.\d{1,2})?$/.test(val) && Number(val) >= 0),
      "Price must be a valid non-negative amount (up to 2 decimals)"
    )),
  edition: textField(120),
  volume: textField(120),
  dateOfEntry: optionalDateString.refine((val) => val.length > 0, "Date of Entry is required"),
  isbn13: textField(32),
  publisherName: textField(250),
  publisherYear: z.preprocess(missingAsEmpty, z.string()
    .refine(
      (val) => val === "" || /^\d{4}$/.test(val),
      "Publisher Year must be a 4-digit year"
    )),
  publisherPlace: textField(200),
  subjectName: textField(250),
  keyword: textField(500),
  department: textField(150),
  location: textField(150),
  bookType: z.preprocess(missingAsEmpty, z.enum(["", "Book", "Ref"]).default("")),
  billNumber: textField(120),
  billDate: optionalDateString.default(""),
  state: textField(100),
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
