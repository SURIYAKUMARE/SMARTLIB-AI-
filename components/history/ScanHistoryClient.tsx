"use client";

import * as React from "react";
import {
  Search,
  Loader2,
  History,
  ChevronLeft,
  ChevronRight,
  Trash2,
  X,
  AlertTriangle,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import type { ScanHistoryItem, UserRole } from "@/types";

export function ScanHistoryClient({ userRole = "administrator" }: { userRole?: UserRole }) {
  const { toast } = useToast();

  const [items, setItems] = React.useState<ScanHistoryItem[]>([]);
  const [total, setTotal] = React.useState(0);
  const [totalPages, setTotalPages] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const [loading, setLoading] = React.useState(true);

  const [search, setSearch] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [scannerMode, setScannerMode] = React.useState("");
  const [scanResult, setScanResult] = React.useState("");
  const [dateFrom, setDateFrom] = React.useState("");
  const [dateTo, setDateTo] = React.useState("");

  React.useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(new Set());
  const [deleteTarget, setDeleteTarget] = React.useState<ScanHistoryItem | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = React.useState(false);
  const [deleteAllOpen, setDeleteAllOpen] = React.useState(false);
  const [deleteAllConfirmText, setDeleteAllConfirmText] = React.useState("");
  const [deleting, setDeleting] = React.useState(false);

  const hasActiveFilters = Boolean(
    search.trim() || scannerMode || scanResult || dateFrom || dateTo
  );

  const handleClearFilters = () => {
    setSearch("");
    setDebouncedSearch("");
    setScannerMode("");
    setScanResult("");
    setDateFrom("");
    setDateTo("");
    setPage(1);
  };

  const loadHistory = React.useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: "30" });
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (scannerMode) params.set("scannerMode", scannerMode);
      if (scanResult) params.set("scanResult", scanResult);
      if (dateFrom) params.set("dateFrom", dateFrom);
      if (dateTo) params.set("dateTo", dateTo);

      const res = await fetch(`/api/scans?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        toast({
          title: "Scan History Load Failed",
          description: body.error ?? `HTTP ${res.status}`,
          variant: "error",
        });
        return;
      }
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
  }, [dateFrom, dateTo, debouncedSearch, page, scanResult, scannerMode, toast]);

  React.useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllOnPage = () => {
    const allSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        items.forEach((i) => next.delete(i.id));
      } else {
        items.forEach((i) => next.add(i.id));
      }
      return next;
    });
  };

  const handleConfirmDeleteSingle = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/scans/${deleteTarget.id}`, { method: "DELETE" });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast({
          title: "Delete Failed",
          description: body.error ?? `HTTP ${res.status}`,
          variant: "error",
        });
        return;
      }
      toast({
        title: "Scan Event Deleted",
        description: `Removed scan entry for "${deleteTarget.raw_barcode}".`,
        variant: "success",
      });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(deleteTarget.id);
        return next;
      });
      setDeleteTarget(null);
      void loadHistory();
    } finally {
      setDeleting(false);
    }
  };

  const handleConfirmDeleteSelected = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setDeleting(true);
    try {
      const res = await fetch("/api/scans", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_selected", ids }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        deletedCount?: number;
        error?: string;
      };
      if (!res.ok) {
        toast({
          title: "Delete Selected Failed",
          description: body.error ?? `HTTP ${res.status}`,
          variant: "error",
        });
        return;
      }
      toast({
        title: "Selected Scan Logs Deleted",
        description: `Removed ${body.deletedCount ?? ids.length} scan event(s).`,
        variant: "success",
      });
      setSelectedIds(new Set());
      setBulkDeleteOpen(false);
      void loadHistory();
    } finally {
      setDeleting(false);
    }
  };

  const handleConfirmDeleteAll = async () => {
    if (deleteAllConfirmText.trim().toUpperCase() !== "DELETE ALL") return;
    setDeleting(true);
    try {
      const res = await fetch("/api/scans", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_all", confirmText: "DELETE ALL" }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        deletedCount?: number;
        error?: string;
      };
      if (!res.ok) {
        toast({
          title: "Clear Scan History Failed",
          description: body.error ?? `HTTP ${res.status}`,
          variant: "error",
        });
        return;
      }
      toast({
        title: "Scan History Cleared",
        description: `Deleted ${body.deletedCount ?? 0} scan event(s).`,
        variant: "success",
      });
      setSelectedIds(new Set());
      setDeleteAllConfirmText("");
      setDeleteAllOpen(false);
      setPage(1);
      void loadHistory();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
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
              aria-label="Filter by Scanner Mode"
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
              aria-label="Filter by Scan Outcome"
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
                aria-label="From Scan Date"
                className="font-mono text-xs"
              />
              <Input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setPage(1);
                }}
                aria-label="To Scan Date"
                className="font-mono text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B]">
            <span>
              Showing <strong className="text-[#0F172A]">{items.length}</strong> of{" "}
              <strong className="text-[#0F172A]">{total.toLocaleString()}</strong> scan events
            </span>

            <div className="flex flex-wrap items-center gap-2">
              {hasActiveFilters && (
                <Button type="button" size="sm" variant="ghost" onClick={handleClearFilters}>
                  <X className="h-4 w-4" />
                  <span>Clear Filters</span>
                </Button>
              )}
              {selectedIds.size > 0 && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setSelectedIds(new Set())}
                  >
                    <X className="h-4 w-4" />
                    <span>Clear Selection ({selectedIds.size})</span>
                  </Button>
                  {userRole === "administrator" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={() => setBulkDeleteOpen(true)}
                    >
                      <Trash2 className="h-4 w-4" />
                      <span>Delete Selected ({selectedIds.size})</span>
                    </Button>
                  )}
                </>
              )}
              {userRole === "administrator" && total > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setDeleteAllConfirmText("");
                    setDeleteAllOpen(true);
                  }}
                  className="border-red-200 text-[#DC2626] hover:bg-red-50 hover:text-[#B91C1C]"
                >
                  <Trash2 className="h-4 w-4" />
                  <span>Clear &amp; Delete All</span>
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[#64748B]">
              <tr>
                <th className="w-10 px-3 py-3">
                  <Checkbox
                    checked={items.length > 0 && items.every((i) => selectedIds.has(i.id))}
                    onCheckedChange={toggleSelectAllOnPage}
                    aria-label="Select all scan rows on page"
                  />
                </th>
                <th className="px-3 py-3">Date &amp; Time</th>
                <th className="px-3 py-3">Accession #</th>
                <th className="px-3 py-3">Raw Barcode</th>
                <th className="px-3 py-3">ISBN-13</th>
                <th className="px-3 py-3">Book Title</th>
                <th className="px-3 py-3">Mode</th>
                <th className="px-3 py-3">Source</th>
                <th className="px-3 py-3">Result</th>
                <th className="px-3 py-3">Staff</th>
                {userRole === "administrator" && <th className="px-3 py-3 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td
                    colSpan={userRole === "administrator" ? 11 : 10}
                    className="px-4 py-10 text-center text-[#64748B]"
                  >
                    <Loader2 className="mx-auto h-5 w-5 animate-spin text-[#065F46]" />
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td
                    colSpan={userRole === "administrator" ? 11 : 10}
                    className="px-4 py-12 text-center text-[#64748B]"
                  >
                    <History className="mx-auto h-8 w-8 text-slate-300" />
                    <p className="mt-2 font-medium text-[#0F172A]">No scan events recorded</p>
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-2.5">
                      <Checkbox
                        checked={selectedIds.has(item.id)}
                        onCheckedChange={() => toggleSelect(item.id)}
                        aria-label={`Select scan ${item.accession_number || item.raw_barcode}`}
                      />
                    </td>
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
                    {userRole === "administrator" && (
                      <td className="px-3 py-2.5 text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setDeleteTarget(item)}
                          title="Delete Scan Record"
                          aria-label={`Delete scan ${item.accession_number || item.raw_barcode}`}
                        >
                          <Trash2 className="h-4 w-4 text-[#DC2626]" />
                        </Button>
                      </td>
                    )}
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

      {/* Single Scan Delete Dialog */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(o) => !o && !deleting && setDeleteTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Scan Event</DialogTitle>
            <DialogDescription>
              Remove scan history record for barcode{" "}
              <strong className="font-mono text-[#0F172A]">{deleteTarget?.raw_barcode}</strong>
              {deleteTarget?.accession_number
                ? ` (Accession ${deleteTarget.accession_number})`
                : ""}
              ?
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setDeleteTarget(null)}
              disabled={deleting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void handleConfirmDeleteSingle()}
              disabled={deleting}
            >
              {deleting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>Delete Scan</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Bulk Delete Selected Dialog */}
      <Dialog
        open={bulkDeleteOpen}
        onOpenChange={(o) => !o && !deleting && setBulkDeleteOpen(false)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Selected Scan Events ({selectedIds.size})</DialogTitle>
            <DialogDescription>
              Permanently delete <strong className="text-[#0F172A]">{selectedIds.size}</strong>{" "}
              selected scan history record(s)?
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setBulkDeleteOpen(false)}
              disabled={deleting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void handleConfirmDeleteSelected()}
              disabled={deleting}
            >
              {deleting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>Confirm Delete Selected ({selectedIds.size})</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Clear & Delete All Scan History Dialog */}
      <Dialog
        open={deleteAllOpen}
        onOpenChange={(o) => !o && !deleting && setDeleteAllOpen(false)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[#DC2626]">
              <AlertTriangle className="h-5 w-5" />
              <span>Clear &amp; Delete All Scan History</span>
            </DialogTitle>
            <DialogDescription>
              This will permanently remove all{" "}
              <strong className="text-[#0F172A]">{total.toLocaleString()}</strong> scan history
              events. Saved books in All Books remain intact.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5 py-1">
            <p className="text-xs font-medium text-[#0F172A]">
              Type <span className="font-mono font-bold text-[#DC2626]">DELETE ALL</span> to confirm:
            </p>
            <Input
              value={deleteAllConfirmText}
              onChange={(e) => setDeleteAllConfirmText(e.target.value)}
              placeholder="Type DELETE ALL"
              aria-label="Type DELETE ALL scan history"
              disabled={deleting}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setDeleteAllOpen(false)}
              disabled={deleting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void handleConfirmDeleteAll()}
              disabled={deleting || deleteAllConfirmText.trim().toUpperCase() !== "DELETE ALL"}
            >
              {deleting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>Delete All Scan History</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
