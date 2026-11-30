"use client";

import * as React from "react";
import { Search, Loader2, History, ChevronLeft, ChevronRight } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { ScanHistoryItem } from "@/types";

export function ScanHistoryClient() {
  const [items, setItems] = React.useState<ScanHistoryItem[]>([]);
  const [total, setTotal] = React.useState(0);
  const [totalPages, setTotalPages] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const [loading, setLoading] = React.useState(true);

  const [search, setSearch] = React.useState("");
  const [scannerMode, setScannerMode] = React.useState("");
  const [scanResult, setScanResult] = React.useState("");
  const [dateFrom, setDateFrom] = React.useState("");
  const [dateTo, setDateTo] = React.useState("");

  const loadHistory = React.useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: "30" });
      if (search.trim()) params.set("search", search.trim());
      if (scannerMode) params.set("scannerMode", scannerMode);
      if (scanResult) params.set("scanResult", scanResult);
      if (dateFrom) params.set("dateFrom", dateFrom);
      if (dateTo) params.set("dateTo", dateTo);

      const res = await fetch(`/api/scans?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        items: ScanHistoryItem[];
        total: number;
        totalPages: number;
      };
      setItems(data.items ?? []);
      setTotal(data.total ?? 0);
      setTotalPages(data.totalPages ?? 0);
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, page, scanResult, scannerMode, search]);

  React.useEffect(() => {
    const t = setTimeout(() => {
      void loadHistory();
    }, 250);
    return () => clearTimeout(t);
  }, [loadHistory]);

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="p-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="relative lg:col-span-2">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search Accession #, Barcode, ISBN, or Title..."
              className="pl-9"
            />
          </div>

          <Select
            value={scannerMode}
            onChange={(e) => {
              setScannerMode(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All Modes</option>
            <option value="hardware">Hardware Machine</option>
            <option value="camera">Phone Camera</option>
            <option value="manual">Manual Entry</option>
            <option value="bulk">Bulk Entry</option>
          </Select>

          <Select
            value={scanResult}
            onChange={(e) => {
              setScanResult(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All Outcomes</option>
            <option value="saved">Saved</option>
            <option value="matched">Matched</option>
            <option value="not_found">Not Found</option>
            <option value="invalid_barcode">Invalid Barcode</option>
            <option value="unmapped_barcode">Unmapped Barcode</option>
            <option value="api_error">API Error</option>
          </Select>

          <div className="flex gap-2">
            <Input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="font-mono text-xs"
            />
            <Input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              className="font-mono text-xs"
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[#64748B]">
              <tr>
                <th className="px-3 py-3">Date &amp; Time</th>
                <th className="px-3 py-3">Accession #</th>
                <th className="px-3 py-3">Raw Barcode</th>
                <th className="px-3 py-3">ISBN-13</th>
                <th className="px-3 py-3">Book Title</th>
                <th className="px-3 py-3">Mode</th>
                <th className="px-3 py-3">Source</th>
                <th className="px-3 py-3">Result</th>
                <th className="px-3 py-3">Staff</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-[#64748B]">
                    <Loader2 className="mx-auto h-5 w-5 animate-spin text-[#065F46]" />
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-12 text-center text-[#64748B]">
                    <History className="mx-auto h-8 w-8 text-slate-300" />
                    <p className="mt-2 font-medium text-[#0F172A]">No scan events recorded</p>
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2.5 font-mono whitespace-nowrap">
                      {new Date(item.scanned_at).toLocaleString()}
                    </td>
                    <td className="px-3 py-2.5 font-mono font-semibold">
                      {item.accession_number || "—"}
                    </td>
                    <td className="px-3 py-2.5 font-mono">{item.raw_barcode}</td>
                    <td className="px-3 py-2.5 font-mono">
                      {item.normalized_isbn_13 || "—"}
                    </td>
                    <td className="px-3 py-2.5 max-w-[200px] truncate">
                      {item.book_title || item.error_message || "—"}
                    </td>
                    <td className="px-3 py-2.5 uppercase">{item.scanner_mode}</td>
                    <td className="px-3 py-2.5">{item.metadata_source || "—"}</td>
                    <td className="px-3 py-2.5">
                      <Badge
                        variant={
                          item.scan_result === "saved" || item.scan_result === "matched"
                            ? "success"
                            : item.scan_result === "not_found"
                              ? "warning"
                              : "error"
                        }
                      >
                        {item.scan_result}
                      </Badge>
                    </td>
                    <td className="px-3 py-2.5">{item.staff_name || "Staff"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs">
            <span className="text-[#64748B]">
              Total {total.toLocaleString()} scans · Page {page} of {totalPages}
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
              >
                <ChevronLeft className="h-4 w-4" />
                Prev
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
