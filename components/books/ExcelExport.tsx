"use client";

import * as React from "react";
import { Download, FileSpreadsheet, CheckCircle2, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/components/ui/toast";
import { EXACT_EXCEL_HEADERS } from "@/lib/excel/constants";
import type { LibrarySettings } from "@/types";

export function ExcelExport({
  settings,
  preselectedIds = [],
}: {
  settings: LibrarySettings;
  preselectedIds?: string[];
}) {
  const { toast } = useToast();
  const [filter, setFilter] = React.useState<string>(
    preselectedIds.length > 0 ? "selected" : "all"
  );
  const [department, setDepartment] = React.useState("");
  const [dateFrom, setDateFrom] = React.useState("");
  const [dateTo, setDateTo] = React.useState("");
  const [exporting, setExporting] = React.useState(false);

  const handleDownload = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams({ filter });
      if (filter === "selected" && preselectedIds.length > 0) {
        params.set("ids", preselectedIds.join(","));
      }
      if (filter === "department" && department) {
        params.set("department", department);
      }
      if (filter === "date_range") {
        if (dateFrom) params.set("dateFrom", dateFrom);
        if (dateTo) params.set("dateTo", dateTo);
      }

      const res = await fetch(`/api/excel/export?${params.toString()}`);
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        toast({
          title: "Export Failed",
          description: err.error ?? `HTTP ${res.status}`,
          variant: "error",
        });
        return;
      }

      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] ?? `Library_Book_Records_${new Date().toISOString().slice(0, 10)}.xlsx`;
      const recordCount = res.headers.get("X-Record-Count") ?? "0";

      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);

      toast({
        title: "Excel Workbook Downloaded",
        description: `Exported ${recordCount} records using exact original template (${filename}).`,
        variant: "success",
      });
    } catch {
      toast({
        title: "Export Error",
        description: "Network failure while generating Excel file.",
        variant: "error",
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-[#065F46]" />
            <span>Exact Original Template Export (`book template.xlsx`)</span>
          </CardTitle>
          <CardDescription>
            Generates an <span className="font-mono">.xlsx</span> workbook preserving Sheet1,
            Sheet2, Sheet3, blank Row 1, Row 2 exact 24 column headers, text-formatted Accession
            Numbers &amp; ISBN-13s, and <span className="font-mono">YYYY-MM-DD</span> dates.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="export-filter">Export Scope</Label>
              <Select
                id="export-filter"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="all">All Registered Books</option>
                {preselectedIds.length > 0 && (
                  <option value="selected">
                    Selected Books ({preselectedIds.length})
                  </option>
                )}
                <option value="today">Today&apos;s Books</option>
                <option value="department">Department-wise Books</option>
                <option value="date_range">Date-Range Books</option>
                <option value="verified">Verified Books Only</option>
                <option value="pending">Pending Verification Books</option>
              </Select>
            </div>

            {filter === "department" && (
              <div className="space-y-1.5">
                <Label htmlFor="export-dept">Department</Label>
                <Select
                  id="export-dept"
                  value={department}
                  onChange={(e) => setDepartment(e.target.value)}
                >
                  <option value="">— Choose Department —</option>
                  {settings.departments.map((d) => (
                    <option key={d.id} value={d.name}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              </div>
            )}

            {filter === "date_range" && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="export-from">From Date</Label>
                  <Input
                    id="export-from"
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                    className="font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="export-to">To Date</Label>
                  <Input
                    id="export-to"
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                    className="font-mono"
                  />
                </div>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="flex items-center gap-2 text-xs text-[#64748B]">
              <CheckCircle2 className="h-4 w-4 text-[#16A34A]" />
              <span>Original template file on server is never modified; placeholder rows 1 &amp; 2 are replaced by saved records.</span>
            </div>

            <Button
              type="button"
              onClick={() => void handleDownload()}
              disabled={exporting || (filter === "department" && !department)}
              className="h-11 px-6"
            >
              {exporting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              <span>Download Completed Excel (.xlsx)</span>
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Template Specification Summary */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Preserved 24-Column Template Header Order</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap gap-1.5">
            {EXACT_EXCEL_HEADERS.map((h, i) => (
              <Badge key={h} variant="secondary" className="font-mono text-[11px]">
                {i + 1}. {h}
              </Badge>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
