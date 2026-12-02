"use client";

import * as React from "react";
import {
  Save,
  ArrowRightCircle,
  RotateCcw,
  X,
  Edit3,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Sparkles,
  Trash2,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { inspectExcelEntryAnomalies } from "@/lib/metadata/fieldGuards";
import { MISSING_BOOK_VALUE, normalizeBookFieldValue } from "@/lib/excel/constants";
import type {
  ExcelBookEntry,
  FieldProvenance,
  FieldStatus,
  LibrarySettings,
  MetadataConflict,
  MetadataSource,
  SourceReference,
  VerificationStatus,
} from "@/types";

interface FieldMeta {
  key: keyof ExcelBookEntry;
  colNum: number;
  excelLabel: string;
  required?: boolean;
  type?: "text" | "number" | "date" | "select";
  placeholder?: string;
  conflictKey?: string;
  sourceKey?: string;
}

const EXCEL_FIELD_DEFINITIONS: FieldMeta[] = [
  { key: "accessionNumber", colNum: 1, excelLabel: "Accession Number", required: true },
  { key: "title", colNum: 2, excelLabel: "Title", required: true, conflictKey: "title", sourceKey: "title" },
  { key: "subTitle", colNum: 3, excelLabel: "Sub-Title", conflictKey: "subtitle", sourceKey: "subtitle" },
  { key: "author1", colNum: 4, excelLabel: "Author 1", conflictKey: "authors", sourceKey: "authors" },
  { key: "auth2", colNum: 5, excelLabel: "Auth 2", sourceKey: "authors" },
  { key: "auth3", colNum: 6, excelLabel: "Auth 3", sourceKey: "authors" },
  { key: "callNumber", colNum: 7, excelLabel: "Call Number", placeholder: "e.g. 005.133 COR" },
  { key: "page", colNum: 8, excelLabel: "Page", type: "number", conflictKey: "page_count", sourceKey: "page_count" },
  { key: "price", colNum: 9, excelLabel: "Price", type: "number", placeholder: "Actual purchase price" },
  { key: "edition", colNum: 10, excelLabel: "Edition", conflictKey: "edition", sourceKey: "edition" },
  { key: "volume", colNum: 11, excelLabel: "Volume", conflictKey: "volume", sourceKey: "volume" },
  { key: "dateOfEntry", colNum: 12, excelLabel: "Date of Entry ( YYYY-MM-DD)", type: "date", required: true },
  { key: "isbn13", colNum: 13, excelLabel: "ISBN 13" },
  { key: "publisherName", colNum: 14, excelLabel: "Publisher Name", conflictKey: "publisher_name", sourceKey: "publisher_name" },
  { key: "publisherYear", colNum: 15, excelLabel: "Publisher Year", conflictKey: "publisher_year", sourceKey: "publisher_year" },
  { key: "publisherPlace", colNum: 16, excelLabel: "Publisher Place", conflictKey: "publisher_place", sourceKey: "publisher_place" },
  { key: "subjectName", colNum: 17, excelLabel: "Subject Name", sourceKey: "subjects" },
  { key: "keyword", colNum: 18, excelLabel: "Keyword", sourceKey: "keywords" },
  { key: "department", colNum: 19, excelLabel: "Department", type: "select" },
  { key: "location", colNum: 20, excelLabel: "Location", type: "select" },
  { key: "bookType", colNum: 21, excelLabel: "Book Type (Book or Ref)", type: "select" },
  { key: "billNumber", colNum: 22, excelLabel: "Bill Number" },
  { key: "billDate", colNum: 23, excelLabel: "Bill Date", type: "date" },
  { key: "state", colNum: 24, excelLabel: "STATE", type: "select" },
];

function StatusPill({
  status,
  sourceLabel,
}: {
  status: FieldStatus;
  sourceLabel?: string;
}) {
  if (status === "low_confidence") {
    return (
      <Badge variant="warning" className="text-[10px] px-1.5 py-0">
        Low OCR Conf.{sourceLabel ? ` · ${sourceLabel}` : ""}
      </Badge>
    );
  }
  if (status === "verified") {
    return (
      <Badge variant="success" className="text-[10px] px-1.5 py-0">
        Verified{sourceLabel ? ` · ${sourceLabel}` : ""}
      </Badge>
    );
  }
  if (status === "auto_filled") {
    return (
      <Badge variant="info" className="text-[10px] px-1.5 py-0">
        {sourceLabel || "Auto-filled"}
      </Badge>
    );
  }
  if (status === "conflicting") {
    return (
      <Badge variant="warning" className="text-[10px] px-1.5 py-0">
        Conflicting
      </Badge>
    );
  }
  if (status === "not_applicable") {
    return (
      <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
        N/A
      </Badge>
    );
  }
  if (status === "missing") {
    return (
      <Badge variant="warning" className="text-[10px] px-1.5 py-0">
        Missing
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
      Manual
    </Badge>
  );
}

const COMPACT_SOURCE_NAMES: Record<string, string> = {
  local_db: "Local DB",
  isbn_cache: "Cache",
  excel_import: "Import",
  google_books: "Google",
  open_library: "OpenLib",
  internet_archive: "Archive.org",
  library_of_congress: "LoC",
  crossref: "Crossref",
  worldcat: "WorldCat",
  isbndb: "ISBNdb",
  inflibnet_indcat: "IndCat",
  indian_isbn_agency: "ISBN India",
  publisher_site: "Publisher",
  university_library: "University",
  google_search: "Google Web",
  gemini_research: "Gemini AI",
  openai_research: "OpenAI Web",
  ocr: "OCR",
  gemini_vision: "Gemini Vision",
  openai_vision: "OpenAI Vision",
  ocr_merged: "OCR+Vision",
  merged: "Merged",
  manual: "Manual",
};

const OPTIONAL_NA_KEYS = new Set<keyof ExcelBookEntry>([
  "subTitle",
  "auth2",
  "auth3",
  "volume",
  "billNumber",
  "billDate",
]);

export function BookDetailsForm({
  entry,
  onChange,
  fieldSources,
  fieldProvenance = {},
  sourceReferences = [],
  conflicts = [],
  lowConfidenceFields = [],
  notApplicableFields = [],
  onToggleNotApplicable,
  extraAuthors = [],
  editors = [],
  translators = [],
  seriesName = null,
  reprintYear = null,
  settings,
  verificationStatus,
  onVerificationStatusChange,
  saving = false,
  showScanNext = true,
  saveLabel = "Save Book",
  saveAndNextLabel = "Save and Scan Next",
  onSave,
  onSaveAndNext,
  onRescan,
  onClear,
  onCancel,
  onAiAutoFillFromForm,
  aiFillingFromForm = false,
  formErrors = {},
}: {
  entry: ExcelBookEntry;
  onChange: (field: keyof ExcelBookEntry, value: string) => void;
  fieldSources: Record<string, MetadataSource | "manual">;
  fieldProvenance?: Record<string, FieldProvenance>;
  sourceReferences?: SourceReference[];
  conflicts?: MetadataConflict[];
  lowConfidenceFields?: string[];
  notApplicableFields?: string[];
  onToggleNotApplicable?: (fieldKey: keyof ExcelBookEntry) => void;
  extraAuthors?: string[];
  editors?: string[];
  translators?: string[];
  seriesName?: string | null;
  reprintYear?: string | null;
  settings: LibrarySettings;
  verificationStatus: VerificationStatus;
  onVerificationStatusChange: (status: VerificationStatus) => void;
  saving?: boolean;
  showScanNext?: boolean;
  saveLabel?: string;
  saveAndNextLabel?: string;
  onSave: () => void;
  onSaveAndNext?: () => void;
  onRescan?: () => void;
  onClear?: () => void;
  onCancel?: () => void;
  onAiAutoFillFromForm?: () => void;
  aiFillingFromForm?: boolean;
  formErrors?: Partial<Record<keyof ExcelBookEntry, string>>;
}) {
  const titleInputRef = React.useRef<HTMLInputElement | null>(null);
  const [manuallyEdited, setManuallyEdited] = React.useState<Set<string>>(new Set());
  const [showProvenance, setShowProvenance] = React.useState(false);

  const conflictByKey = React.useMemo(() => {
    const map = new Map<string, MetadataConflict>();
    for (const c of conflicts) {
      map.set(c.field, c);
    }
    return map;
  }, [conflicts]);

  const handleFieldEdit = (key: keyof ExcelBookEntry, value: string) => {
    setManuallyEdited((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    onChange(key, value);
  };

  const applyConflictChoice = (meta: FieldMeta, chosenValue: string) => {
    if (meta.conflictKey === "authors") {
      const parts = chosenValue.split(",").map((p) => p.trim());
      handleFieldEdit("author1", parts[0] ?? "");
      handleFieldEdit("auth2", parts[1] ?? "");
      handleFieldEdit("auth3", parts[2] ?? "");
    } else {
      handleFieldEdit(meta.key, chosenValue);
    }
  };

  const getFieldStatus = (meta: FieldMeta): FieldStatus => {
    const rawVal = normalizeBookFieldValue(entry[meta.key] ?? "");
    if (meta.conflictKey && conflictByKey.has(meta.conflictKey) && !manuallyEdited.has(meta.key)) {
      return "conflicting";
    }
    if (!rawVal && notApplicableFields.includes(meta.key)) {
      return "not_applicable";
    }
    if (!rawVal) {
      return "missing";
    }
    if (manuallyEdited.has(meta.key)) {
      return "manual";
    }
    if (
      meta.sourceKey &&
      lowConfidenceFields.includes(meta.sourceKey)
    ) {
      return "low_confidence";
    }
    if (verificationStatus === "verified") {
      return "verified";
    }
    if (meta.sourceKey && fieldSources[meta.sourceKey] && fieldSources[meta.sourceKey] !== "manual") {
      return "auto_filled";
    }
    return "manual";
  };

  return (
    <div className="space-y-5">
      {/* Header & Verification Controls */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4 mb-5">
          <div>
            <h3 className="text-base font-semibold text-[#0F172A]">
              Complete 24-Field Library &amp; Excel Verification Form
            </h3>
            <p className="text-xs text-[#64748B]">
              Exact column mapping for <span className="font-mono">book template.xlsx</span>.
              Missing values remain blank unless verified and entered by staff.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="verification-status-select" className="normal-case text-xs">
              Verification:
            </Label>
            <Select
              id="verification-status-select"
              value={verificationStatus}
              onChange={(e) =>
                onVerificationStatusChange(e.target.value as VerificationStatus)
              }
              className="h-9 text-xs font-medium min-w-[170px]"
            >
              <option value="verified">Verified</option>
              <option value="pending_verification">Pending Verification</option>
              <option value="unmatched">Unmatched</option>
            </Select>
            {onAiAutoFillFromForm && (
              <Button
                type="button"
                size="sm"
                disabled={
                  aiFillingFromForm ||
                  (!entry.title.trim() && !entry.author1.trim() && !entry.isbn13.trim())
                }
                onClick={onAiAutoFillFromForm}
                className="bg-[#065F46] text-white hover:bg-[#064E3B]"
              >
                {aiFillingFromForm ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                <span>
                  {aiFillingFromForm ? "AI Filling..." : "AI Fill Details from Title & Author"}
                </span>
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => titleInputRef.current?.focus()}
            >
              <Edit3 className="h-3.5 w-3.5" />
              <span>Edit Details</span>
            </Button>
          </div>
        </div>

        {(editors.length > 0 || translators.length > 0 || seriesName || reprintYear) && (
          <div className="mb-4 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-[#334155] flex flex-wrap gap-x-5 gap-y-1">
            {editors.length > 0 && (
              <span>
                <strong>Editors (separate from Authors):</strong> {editors.join(", ")}
              </span>
            )}
            {translators.length > 0 && (
              <span>
                <strong>Translators:</strong> {translators.join(", ")}
              </span>
            )}
            {seriesName && (
              <span>
                <strong>Series:</strong> {seriesName}
              </span>
            )}
            {reprintYear && (
              <span>
                <strong>Reprint Year (distinct from Edition Year):</strong> {reprintYear}
              </span>
            )}
          </div>
        )}

        {(() => {
          const liveAnomalies = entry.title || entry.author1
            ? inspectExcelEntryAnomalies(entry)
            : [];
          if (liveAnomalies.length === 0) return null;
          return (
            <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-[#B45309]">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>Bibliographic Field Sanity Check</span>
              </div>
              {liveAnomalies.map((iss, idx) => (
                <p key={`${iss.code}-${idx}`}>• {iss.message}</p>
              ))}
            </div>
          );
        })()}

        {extraAuthors.length > 0 && (
          <div className="mb-4 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900">
            <strong>Additional Authors Retained Internally:</strong>{" "}
            {extraAuthors.join(", ")}. (Excel template exports Author 1, Auth 2, and Auth 3; full
            author list is preserved in the database.)
          </div>
        )}

        {conflicts.length > 0 && (
          <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs text-amber-950">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" />
            <div>
              <p className="font-semibold">
                Metadata differences detected across discovery providers
              </p>
              <p className="mt-0.5 text-amber-900/80">
                Conflicting values are never auto-accepted silently. Review the highlighted fields
                below and select or edit your verified value.
              </p>
            </div>
          </div>
        )}

        {/* 24 Fields Grid in Exact Template Order */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {EXCEL_FIELD_DEFINITIONS.map((meta) => {
            const status = getFieldStatus(meta);
            const conflict = meta.conflictKey ? conflictByKey.get(meta.conflictKey) : undefined;
            const rawSource = meta.sourceKey ? fieldSources[meta.sourceKey] : undefined;
            const sourceLabel = rawSource ? COMPACT_SOURCE_NAMES[rawSource] ?? rawSource : undefined;
            const errorMsg = formErrors[meta.key];
            const rawValue = entry[meta.key] ?? "";
            const isMissing = normalizeBookFieldValue(rawValue) === "";
            const val = meta.type === "select" || meta.type === "date"
              ? normalizeBookFieldValue(rawValue)
              : rawValue;

            const deptOptions = settings.departments.map((d) => d.name);
            const locOptions = settings.locations.map((l) => l.name);
            const stateOptions = settings.state_options;

            return (
              <div
                key={meta.key}
                className={cn(
                  "rounded-xl border p-3 transition-colors",
                  errorMsg
                    ? "border-red-300 bg-red-50/40"
                    : status === "conflicting" || status === "low_confidence"
                      ? "border-amber-300 bg-amber-50/40"
                      : status === "missing" && meta.required
                        ? "border-amber-200 bg-amber-50/20"
                        : "border-slate-200/80 bg-slate-50/30"
                )}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor={`field-${meta.key}`}
                    className="text-xs font-semibold text-[#0F172A] truncate"
                    title={`Column ${meta.colNum}: ${meta.excelLabel}`}
                  >
                    <span className="mr-1 font-mono text-[10px] text-[#64748B]">
                      #{meta.colNum}
                    </span>
                    {meta.excelLabel}
                    {meta.required && <span className="ml-0.5 text-[#DC2626]">*</span>}
                  </label>
                  <div className="flex items-center gap-1.5">
                    {onToggleNotApplicable &&
                      OPTIONAL_NA_KEYS.has(meta.key) &&
                      isMissing && (
                        <button
                          type="button"
                          onClick={() => onToggleNotApplicable(meta.key)}
                          className="text-[10px] font-medium text-[#64748B] hover:text-[#065F46] underline cursor-pointer"
                        >
                          {notApplicableFields.includes(meta.key) ? "Mark Missing" : "Mark N/A"}
                        </button>
                      )}
                    <StatusPill status={status} sourceLabel={sourceLabel} />
                  </div>
                </div>

                {meta.key === "department" ? (
                  <Select
                    id={`field-${meta.key}`}
                    value={val}
                    onChange={(e) => handleFieldEdit(meta.key, e.target.value)}
                  >
                    <option value="">{MISSING_BOOK_VALUE}</option>
                    {val && !deptOptions.includes(val) && (
                      <option value={val}>{val}</option>
                    )}
                    {deptOptions.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </Select>
                ) : meta.key === "location" ? (
                  <Select
                    id={`field-${meta.key}`}
                    value={val}
                    onChange={(e) => handleFieldEdit(meta.key, e.target.value)}
                  >
                    <option value="">{MISSING_BOOK_VALUE}</option>
                    {val && !locOptions.includes(val) && (
                      <option value={val}>{val}</option>
                    )}
                    {locOptions.map((l) => (
                      <option key={l} value={l}>
                        {l}
                      </option>
                    ))}
                  </Select>
                ) : meta.key === "bookType" ? (
                  <Select
                    id={`field-${meta.key}`}
                    value={val}
                    onChange={(e) => handleFieldEdit(meta.key, e.target.value)}
                  >
                    <option value="">{MISSING_BOOK_VALUE}</option>
                    <option value="Book">Book</option>
                    <option value="Ref">Ref</option>
                  </Select>
                ) : meta.key === "state" ? (
                  <Select
                    id={`field-${meta.key}`}
                    value={val}
                    onChange={(e) => handleFieldEdit(meta.key, e.target.value)}
                  >
                    <option value="">{MISSING_BOOK_VALUE}</option>
                    {val && !stateOptions.includes(val) && (
                      <option value={val}>{val}</option>
                    )}
                    {stateOptions.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    ref={meta.key === "title" ? titleInputRef : undefined}
                    id={`field-${meta.key}`}
                    type={meta.type === "date" ? "date" : "text"}
                    inputMode={
                      meta.key === "page" || meta.key === "publisherYear"
                        ? "numeric"
                        : meta.key === "price"
                          ? "decimal"
                          : undefined
                    }
                    value={val}
                    onChange={(e) => handleFieldEdit(meta.key, e.target.value)}
                    placeholder={meta.key === "accessionNumber" ? "Enter Accession Number" : MISSING_BOOK_VALUE}
                    title={meta.placeholder}
                    className={cn(
                      "h-9 text-sm bg-white",
                      (meta.key === "accessionNumber" ||
                        meta.key === "isbn13" ||
                        meta.key === "dateOfEntry" ||
                        meta.key === "billDate" ||
                        meta.key === "price") &&
                        "font-mono tabular-nums"
                    )}
                  />
                )}
                {meta.type === "date" && isMissing && !meta.required && (
                  <p className="mt-1 text-xs text-slate-500">{MISSING_BOOK_VALUE}</p>
                )}

                {conflict && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {conflict.values.map((choice) => (
                      <button
                        key={`${choice.source}-${choice.value}`}
                        type="button"
                        onClick={() => applyConflictChoice(meta, choice.value)}
                        className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-[11px] font-medium text-amber-950 hover:bg-amber-100 cursor-pointer"
                      >
                        {COMPACT_SOURCE_NAMES[choice.source] ?? choice.source}:{" "}
                        <span className="font-semibold">{choice.value}</span>
                      </button>
                    ))}
                  </div>
                )}

                {errorMsg && (
                  <p className="mt-1 text-[11px] font-medium text-[#DC2626]">{errorMsg}</p>
                )}
              </div>
            );
          })}
        </div>

        {(Object.keys(fieldProvenance).length > 0 || sourceReferences.length > 0) && (
          <div className="mt-5 border-t border-slate-100 pt-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-[#0F172A]">
                Field Provenance, Verification Status &amp; Reference URLs
              </p>
              <button
                type="button"
                onClick={() => setShowProvenance((v) => !v)}
                className="text-xs font-medium text-[#065F46] hover:underline cursor-pointer"
              >
                {showProvenance ? "Hide Details" : "Inspect Provenance"}
              </button>
            </div>
            {showProvenance && (
              <div className="mt-3 space-y-2 text-xs">
                {Object.entries(fieldProvenance).map(([fieldKey, prov]) => (
                  <div
                    key={fieldKey}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5"
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-semibold text-[#0F172A] mr-2">
                        {fieldKey}
                      </span>
                      <span className="text-[#64748B]">
                        {prov.sourceProvider} · {prov.verificationStatus}
                        {prov.evidence ? ` · ${prov.evidence}` : ""}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {prov.sourceUrl && (
                        <a
                          href={prov.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[#065F46] hover:underline"
                        >
                          Source URL
                        </a>
                      )}
                      <span className="text-[10px] text-slate-400">
                        {prov.retrievedAt.slice(0, 19).replace("T", " ")}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Action Buttons (Sticky on mobile for rapid Save & Scan Next) */}
      <div className="sticky bottom-16 z-20 rounded-xl border border-slate-200 bg-white/95 backdrop-blur-xs p-3.5 shadow-md lg:static lg:bottom-auto">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {onRescan && (
              <Button
                type="button"
                variant="outline"
                onClick={onRescan}
                disabled={saving}
              >
                <RotateCcw className="h-4 w-4" />
                <span>Rescan Barcode</span>
              </Button>
            )}
            {onClear && (
              <Button
                type="button"
                variant="outline"
                onClick={onClear}
                disabled={saving}
                className="border-red-200 text-[#DC2626] hover:bg-red-50 hover:text-[#B91C1C]"
              >
                <Trash2 className="h-4 w-4" />
                <span>Clear Form</span>
              </Button>
            )}
            {onCancel && (
              <Button
                type="button"
                variant="ghost"
                onClick={onCancel}
                disabled={saving}
              >
                <X className="h-4 w-4" />
                <span>Cancel</span>
              </Button>
            )}
          </div>

          <div className="flex flex-1 flex-wrap items-center justify-end gap-2.5">
            <Button
              type="button"
              variant="outline"
              onClick={onSave}
              disabled={saving}
              className="h-11"
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4 text-[#065F46]" />
              )}
              <span>{saveLabel}</span>
            </Button>

            {showScanNext && onSaveAndNext && (
              <Button
                type="button"
                onClick={onSaveAndNext}
                disabled={saving}
                className="h-11 px-5 flex-1 sm:flex-none"
              >
                {saving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                <span>{saveAndNextLabel}</span>
                <ArrowRightCircle className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
