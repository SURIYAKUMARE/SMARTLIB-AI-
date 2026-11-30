"use client";

import * as React from "react";
import {
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Loader2,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { EXACT_EXCEL_HEADERS, EXCEL_HEADER_TO_FIELD_MAP } from "@/lib/excel/constants";
import type { WorkbookPreviewResult } from "@/services/excelImportService";
import type { ExcelBookEntry } from "@/types";

interface PreviewResponse extends WorkbookPreviewResult {
  existingAccessions: string[];
}

export function ExcelImport() {
  const { toast } = useToast();
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const [selectedFile, setSelectedFile] = React.useState<File | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const [loadingPreview, setLoadingPreview] = React.useState(false);
  const [preview, setPreview] = React.useState<PreviewResponse | null>(null);
  const [duplicatePolicy, setDuplicatePolicy] = React.useState<"skip" | "update">("skip");
  const [rowOverrides, setRowOverrides] = React.useState<
    Record<number, "import" | "update" | "skip">
  >({});
  const [committing, setCommitting] = React.useState(false);
  const [commitResult, setCommitResult] = React.useState<{
    totalRows: number;
    importedCount: number;
    updatedCount: number;
    skippedCount: number;
    errorCount: number;
    errors: Array<{ rowNumber: number; accessionNumber: string; message: string }>;
  } | null>(null);

  const fetchPreview = async (
    file: File,
    opts?: {
      sheetName?: string;
      headerRow?: number;
      customMapping?: Record<number, keyof ExcelBookEntry | "">;
    }
  ) => {
    setLoadingPreview(true);
    setCommitResult(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      if (opts?.sheetName) formData.append("sheetName", opts.sheetName);
      if (opts?.headerRow) formData.append("headerRow", String(opts.headerRow));
      if (opts?.customMapping) {
        formData.append("customMapping", JSON.stringify(opts.customMapping));
      }

      const res = await fetch("/api/excel/import", {
        method: "POST",
        body: formData,
      });

      const body = (await res.json()) as PreviewResponse & { error?: string };
      if (!res.ok) {
        toast({
          title: "Workbook Preview Error",
          description: body.error ?? "Unable to parse uploaded file.",
          variant: "error",
        });
        return;
      }

      setPreview(body);
      setRowOverrides({});
    } catch {
      toast({
        title: "Upload Error",
        description: "Could not upload file for preview.",
        variant: "error",
      });
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleFileChosen = (file: File | undefined) => {
    if (!file) return;
    setSelectedFile(file);
    void fetchPreview(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    handleFileChosen(file);
  };

  const existingSet = React.useMemo(
    () => new Set(preview?.existingAccessions ?? []),
    [preview]
  );

  const activeRows = React.useMemo(
    () => (preview?.rows ?? []).filter((r) => !r.isPlaceholder),
    [preview]
  );

  const handleColumnMapChange = (colIndex: number, targetField: keyof ExcelBookEntry | "") => {
    if (!selectedFile || !preview) return;
    const nextMapping = {
      ...preview.columnMapping,
      [colIndex]: targetField,
    };
    void fetchPreview(selectedFile, {
      sheetName: preview.selectedSheet,
      headerRow: preview.detectedHeaderRow,
      customMapping: nextMapping,
    });
  };

  const handleCommitImport = async () => {
    if (!preview || !selectedFile) return;

    const payloadRows = activeRows
      .filter((r) => r.errors.length === 0)
      .map((r) => {
        const isExisting = existingSet.has(r.entry.accessionNumber);
        const explicitAction = rowOverrides[r.rowNumber];
        const action =
          explicitAction ??
          (isExisting ? (duplicatePolicy === "update" ? "update" : "skip") : "import");
        return {
          rowNumber: r.rowNumber,
          entry: r.entry,
          action,
        };
      });

    if (payloadRows.length === 0) {
      toast({
        title: "No Valid Rows",
        description: "Fix validation errors before importing.",
        variant: "warning",
      });
      return;
    }

    setCommitting(true);
    try {
      const res = await fetch("/api/excel/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: selectedFile.name,
          worksheetName: preview.selectedSheet,
          duplicatePolicy,
          rows: payloadRows,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        toast({
          title: "Import Failed",
          description: body.error ?? "Database import error.",
          variant: "error",
        });
        return;
      }
      setCommitResult(body);
      toast({
        title: "Import Completed",
        description: `${body.importedCount} imported, ${body.updatedCount} updated, ${body.skippedCount} skipped.`,
        variant: body.errorCount > 0 ? "warning" : "success",
      });
    } catch {
      toast({
        title: "Network Error",
        description: "Failed to commit imported records.",
        variant: "error",
      });
    } finally {
      setCommitting(false);
    }
  };

  const currentSheetMeta = preview?.sheets.find((s) => s.name === preview.selectedSheet);

  return (
    <div className="space-y-5">
      {/* Dropzone Card */}
      <Card>
        <CardHeader>
          <CardTitle>Upload Excel or CSV Workbook</CardTitle>
          <CardDescription>
            Supports the original 24-column <span className="font-mono">book template.xlsx</span>{" "}
            structure as well as custom XLSX/CSV files. Empty placeholder rows (such as template
            rows 1 and 2) are automatically skipped.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-8 text-center transition-colors cursor-pointer ${
              dragging
                ? "border-[#065F46] bg-emerald-50"
                : "border-slate-300 bg-slate-50/70 hover:border-[#065F46]"
            }`}
          >
            <Upload className="h-9 w-9 text-[#065F46]" />
            <p className="mt-3 text-sm font-semibold text-[#0F172A]">
              {selectedFile
                ? `Selected: ${selectedFile.name}`
                : "Drag and drop an .xlsx or .csv file here, or click to browse"}
            </p>
            <p className="mt-1 text-xs text-[#64748B]">
              Preserves Accession Numbers and 13-digit ISBNs as exact text without stripping
              leading zeros.
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.csv"
              onChange={(e) => handleFileChosen(e.target.files?.[0])}
              className="hidden"
            />
          </div>

          {loadingPreview && (
            <div className="mt-4 flex items-center gap-2 text-sm text-[#065F46]">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Analyzing workbook sheets, headers, and Accession Numbers...</span>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Preview & Column Mapping */}
      {preview && (
        <>
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <FileSpreadsheet className="h-5 w-5 text-[#065F46]" />
                    <span>Workbook Preview &amp; Column Mapping</span>
                  </CardTitle>
                  <CardDescription className="mt-1">
                    {preview.validRowCount} valid records · {preview.placeholderRowCount}{" "}
                    placeholder/empty rows excluded · {preview.errorRowCount} validation errors ·{" "}
                    {preview.existingAccessions.length} already exist in database
                  </CardDescription>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {preview.sheets.length > 1 && (
                    <Select
                      value={preview.selectedSheet}
                      onChange={(e) =>
                        selectedFile &&
                        void fetchPreview(selectedFile, { sheetName: e.target.value })
                      }
                      aria-label="Worksheet"
                    >
                      {preview.sheets.map((s) => (
                        <option key={s.name} value={s.name}>
                          {s.name} ({s.rowCount} rows)
                        </option>
                      ))}
                    </Select>
                  )}

                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="text-[#64748B]">Header Row:</span>
                    <Input
                      type="number"
                      min={1}
                      max={20}
                      value={preview.detectedHeaderRow}
                      onChange={(e) => {
                        const rowNum = Number(e.target.value);
                        if (selectedFile && rowNum >= 1) {
                          void fetchPreview(selectedFile, {
                            sheetName: preview.selectedSheet,
                            headerRow: rowNum,
                          });
                        }
                      }}
                      className="h-9 w-16 text-center"
                    />
                  </div>

                  <Select
                    value={duplicatePolicy}
                    onChange={(e) => setDuplicatePolicy(e.target.value as "skip" | "update")}
                    aria-label="Duplicate policy"
                  >
                    <option value="skip">Duplicates: Skip Existing</option>
                    <option value="update">Duplicates: Explicitly Update</option>
                  </Select>
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-4">
              {/* Column Mapper */}
              {currentSheetMeta && currentSheetMeta.headers.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#64748B]">
                    Detected Column Mapping
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {currentSheetMeta.headers.map((h) => (
                      <div
                        key={h.columnIndex}
                        className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2"
                      >
                        <span className="truncate text-xs font-medium text-[#0F172A]">
                          Col {h.columnIndex}: {h.headerText || "(Blank)"}
                        </span>
                        <Select
                          value={preview.columnMapping[h.columnIndex] ?? ""}
                          onChange={(e) =>
                            handleColumnMapChange(
                              h.columnIndex,
                              e.target.value as keyof ExcelBookEntry | ""
                            )
                          }
                          className="h-8 text-xs w-40"
                        >
                          <option value="">Ignore</option>
                          {EXACT_EXCEL_HEADERS.map((hdr) => (
                            <option key={hdr} value={EXCEL_HEADER_TO_FIELD_MAP[hdr]}>
                              {hdr}
                            </option>
                          ))}
                        </Select>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Data Rows Table */}
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[#64748B] border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2.5">Row</th>
                      <th className="px-3 py-2.5">Accession #</th>
                      <th className="px-3 py-2.5">Title</th>
                      <th className="px-3 py-2.5">ISBN 13</th>
                      <th className="px-3 py-2.5">Author 1</th>
                      <th className="px-3 py-2.5">Department</th>
                      <th className="px-3 py-2.5">Status</th>
                      <th className="px-3 py-2.5">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeRows.slice(0, 100).map((row) => {
                      const isDup = existingSet.has(row.entry.accessionNumber);
                      const hasErrors = row.errors.length > 0;
                      const currentAction =
                        rowOverrides[row.rowNumber] ??
                        (isDup ? (duplicatePolicy === "update" ? "update" : "skip") : "import");

                      return (
                        <tr key={row.rowNumber} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2 font-mono text-[#64748B]">{row.rowNumber}</td>
                          <td className="px-3 py-2 font-mono font-semibold">
                            {row.entry.accessionNumber || "—"}
                          </td>
                          <td className="px-3 py-2 max-w-[220px] truncate">
                            {row.entry.title || "—"}
                          </td>
                          <td className="px-3 py-2 font-mono">{row.entry.isbn13 || "—"}</td>
                          <td className="px-3 py-2">{row.entry.author1 || "—"}</td>
                          <td className="px-3 py-2">{row.entry.department || "—"}</td>
                          <td className="px-3 py-2">
                            {hasErrors ? (
                              <Badge variant="error" title={row.errors.join("; ")}>
                                <AlertCircle className="h-3 w-3" />
                                {row.errors[0]}
                              </Badge>
                            ) : isDup ? (
                              <Badge variant="warning">
                                <AlertTriangle className="h-3 w-3" />
                                Exists in DB
                              </Badge>
                            ) : (
                              <Badge variant="success">
                                <CheckCircle2 className="h-3 w-3" />
                                Ready
                              </Badge>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {!hasErrors && (
                              <Select
                                value={currentAction}
                                onChange={(e) =>
                                  setRowOverrides((prev) => ({
                                    ...prev,
                                    [row.rowNumber]: e.target.value as
                                      | "import"
                                      | "update"
                                      | "skip",
                                  }))
                                }
                                className="h-8 text-xs w-28"
                              >
                                {!isDup && <option value="import">Import</option>}
                                {isDup && <option value="update">Update</option>}
                                <option value="skip">Skip</option>
                              </Select>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {activeRows.length > 100 && (
                <p className="text-xs text-[#64748B]">
                  Showing first 100 of {activeRows.length} non-placeholder rows; all valid rows
                  will be processed upon confirmation.
                </p>
              )}

              <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                <Button
                  type="button"
                  onClick={() => void handleCommitImport()}
                  disabled={committing || preview.validRowCount === 0}
                  className="h-11 px-6"
                >
                  {committing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4" />
                  )}
                  <span>Confirm &amp; Import {preview.validRowCount} Valid Records</span>
                </Button>
              </div>
            </CardContent>
          </Card>
        </>
      )}

      {commitResult && (
        <Card className="border-emerald-200 bg-emerald-50/40">
          <CardHeader>
            <CardTitle>Import Summary</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-xl bg-white p-3 border border-slate-200">
                <p className="text-xs text-[#64748B]">Imported</p>
                <p className="text-xl font-bold text-[#16A34A]">{commitResult.importedCount}</p>
              </div>
              <div className="rounded-xl bg-white p-3 border border-slate-200">
                <p className="text-xs text-[#64748B]">Updated</p>
                <p className="text-xl font-bold text-[#065F46]">{commitResult.updatedCount}</p>
              </div>
              <div className="rounded-xl bg-white p-3 border border-slate-200">
                <p className="text-xs text-[#64748B]">Skipped</p>
                <p className="text-xl font-bold text-[#64748B]">{commitResult.skippedCount}</p>
              </div>
              <div className="rounded-xl bg-white p-3 border border-slate-200">
                <p className="text-xs text-[#64748B]">Errors</p>
                <p className="text-xl font-bold text-[#DC2626]">{commitResult.errorCount}</p>
              </div>
            </div>

            {commitResult.errors.length > 0 && (
              <div className="rounded-xl border border-red-200 bg-white p-3 text-xs text-[#DC2626]">
                <p className="font-semibold mb-1">Row Errors:</p>
                <ul className="space-y-1">
                  {commitResult.errors.map((err, i) => (
                    <li key={i}>
                      Row {err.rowNumber} ({err.accessionNumber}): {err.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
