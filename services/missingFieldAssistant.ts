import type {
  DataCompletionSummary,
  ExcelBookEntry,
  FieldProvenance,
  MetadataSource,
  MissingFieldRecommendation,
  VerificationStatus,
} from "@/types";

interface CompletionFieldDef {
  key: keyof ExcelBookEntry;
  colNum: number;
  label: string;
  sourceKey?: string;
}

const EXCEL_COMPLETION_FIELDS: CompletionFieldDef[] = [
  { key: "accessionNumber", colNum: 1, label: "Accession Number" },
  { key: "title", colNum: 2, label: "Title", sourceKey: "title" },
  { key: "subTitle", colNum: 3, label: "Sub-Title", sourceKey: "subtitle" },
  { key: "author1", colNum: 4, label: "Author 1", sourceKey: "authors" },
  { key: "auth2", colNum: 5, label: "Auth 2", sourceKey: "authors" },
  { key: "auth3", colNum: 6, label: "Auth 3", sourceKey: "authors" },
  { key: "callNumber", colNum: 7, label: "Call Number", sourceKey: "call_number" },
  { key: "page", colNum: 8, label: "Page", sourceKey: "page_count" },
  { key: "price", colNum: 9, label: "Price", sourceKey: "price" },
  { key: "edition", colNum: 10, label: "Edition", sourceKey: "edition" },
  { key: "volume", colNum: 11, label: "Volume", sourceKey: "volume" },
  { key: "dateOfEntry", colNum: 12, label: "Date of Entry ( YYYY-MM-DD)" },
  { key: "isbn13", colNum: 13, label: "ISBN 13", sourceKey: "isbn_13" },
  { key: "publisherName", colNum: 14, label: "Publisher Name", sourceKey: "publisher_name" },
  { key: "publisherYear", colNum: 15, label: "Publisher Year", sourceKey: "publisher_year" },
  { key: "publisherPlace", colNum: 16, label: "Publisher Place", sourceKey: "publisher_place" },
  { key: "subjectName", colNum: 17, label: "Subject Name", sourceKey: "subjects" },
  { key: "keyword", colNum: 18, label: "Keyword", sourceKey: "keywords" },
  { key: "department", colNum: 19, label: "Department" },
  { key: "location", colNum: 20, label: "Location" },
  { key: "bookType", colNum: 21, label: "Book Type (Book or Ref)" },
  { key: "billNumber", colNum: 22, label: "Bill Number", sourceKey: "bill_number" },
  { key: "billDate", colNum: 23, label: "Bill Date", sourceKey: "bill_date" },
  { key: "state", colNum: 24, label: "STATE" },
];

export const OPTIONAL_NOT_APPLICABLE_FIELDS = new Set<keyof ExcelBookEntry>([
  "subTitle",
  "auth2",
  "auth3",
  "volume",
  "billNumber",
  "billDate",
]);

/**
 * Diagnoses unresolved fields and identifies the single minimal photo capture
 * needed for each missing group rather than requesting all photos needlessly.
 */
export function diagnoseMissingFieldsAndPhotoHints(
  entry: ExcelBookEntry,
  notApplicableFields: string[] = []
): MissingFieldRecommendation[] {
  const naSet = new Set(notApplicableFields);
  const recs: MissingFieldRecommendation[] = [];
  const isMissing = (k: keyof ExcelBookEntry) =>
    !naSet.has(k) && !String(entry[k] ?? "").trim();

  if (isMissing("title") || isMissing("author1")) {
    recs.push({
      fieldKey: isMissing("title") ? "title" : "author1",
      colNum: isMissing("title") ? 2 : 4,
      label: isMissing("title") ? "Title / Author" : "Author 1",
      recommendedPhoto: "title_page",
      actionHint: "Title or author is missing — capture the Title Page.",
    });
  }

  if (isMissing("publisherYear") || isMissing("edition") || isMissing("publisherPlace") || isMissing("callNumber")) {
    const firstMissing = isMissing("publisherYear")
      ? { key: "publisherYear", col: 15, lbl: "Publisher Year" }
      : isMissing("edition")
        ? { key: "edition", col: 10, lbl: "Edition" }
        : isMissing("publisherPlace")
          ? { key: "publisherPlace", col: 16, lbl: "Publisher Place" }
          : { key: "callNumber", col: 7, lbl: "Call Number" };

    recs.push({
      fieldKey: firstMissing.key,
      colNum: firstMissing.col,
      label: firstMissing.lbl,
      recommendedPhoto: "copyright_page",
      actionHint: `${firstMissing.lbl} is missing — capture the Copyright Page.`,
    });
  }

  if (isMissing("isbn13")) {
    recs.push({
      fieldKey: "isbn13",
      colNum: 13,
      label: "ISBN 13",
      recommendedPhoto: "back_cover",
      actionHint: "ISBN is missing — capture the Back Cover barcode or Copyright Page.",
    });
  }

  if (isMissing("page")) {
    recs.push({
      fieldKey: "page",
      colNum: 8,
      label: "Page",
      recommendedPhoto: "last_page",
      actionHint:
        "Page count is missing — capture the Last Numbered Page (verify separately numbered preface sections).",
    });
  }

  if (isMissing("price") || isMissing("billNumber") || isMissing("billDate")) {
    recs.push({
      fieldKey: isMissing("price") ? "price" : isMissing("billNumber") ? "billNumber" : "billDate",
      colNum: isMissing("price") ? 9 : isMissing("billNumber") ? 22 : 23,
      label: "Price / Bill Details",
      recommendedPhoto: "purchase_invoice",
      actionHint:
        "Purchase Price, Bill Number, or Bill Date is missing — capture the Purchase Invoice.",
    });
  }

  if (isMissing("subjectName") || isMissing("keyword")) {
    recs.push({
      fieldKey: "subjectName",
      colNum: 17,
      label: "Subject / Keywords",
      recommendedPhoto: "table_of_contents",
      actionHint:
        "Subject/Keywords missing — optionally capture the Table of Contents or run Find Missing Details.",
    });
  }

  return recs;
}

/**
 * Computes exact completion telemetry across all 24 Excel columns without fabricating values.
 */
export function computeDataCompletionSummary(options: {
  entry: ExcelBookEntry;
  fieldSources: Record<string, MetadataSource | "manual">;
  fieldProvenance?: Record<string, FieldProvenance>;
  manuallyEdited?: Set<string> | string[];
  verificationStatus: VerificationStatus;
  notApplicableFields?: string[];
}): DataCompletionSummary {
  const manualSet = new Set(options.manuallyEdited ?? []);
  const naSet = new Set(options.notApplicableFields ?? []);

  let autoRetrievedCount = 0;
  let verifiedCount = 0;
  let manualCount = 0;
  let missingCount = 0;
  let notApplicableCount = 0;

  for (const field of EXCEL_COMPLETION_FIELDS) {
    const val = String(options.entry[field.key] ?? "").trim();
    if (!val && naSet.has(field.key)) {
      notApplicableCount++;
      continue;
    }

    if (!val) {
      missingCount++;
      continue;
    }

    const src = field.sourceKey ? options.fieldSources[field.sourceKey] : undefined;
    const prov = field.sourceKey ? options.fieldProvenance?.[field.sourceKey] : undefined;
    const isAuto = Boolean(src && src !== "manual");
    const isVerified =
      options.verificationStatus === "verified" ||
      prov?.verificationStatus === "verified";

    if (isAuto) {
      autoRetrievedCount++;
    } else if (manualSet.has(field.key) || src === "manual" || !field.sourceKey) {
      manualCount++;
    }

    if (isVerified) {
      verifiedCount++;
    }
  }

  const totalFields = EXCEL_COMPLETION_FIELDS.length; // 24
  const applicableFieldsCount = Math.max(1, totalFields - notApplicableCount);
  const completedApplicable = applicableFieldsCount - missingCount;
  const completionPercentage = Math.round(
    (completedApplicable / applicableFieldsCount) * 100
  );

  return {
    totalFields,
    autoRetrievedCount,
    verifiedCount,
    manualCount,
    missingCount,
    notApplicableCount,
    applicableFieldsCount,
    completionPercentage,
    recommendations: diagnoseMissingFieldsAndPhotoHints(
      options.entry,
      options.notApplicableFields
    ),
  };
}
