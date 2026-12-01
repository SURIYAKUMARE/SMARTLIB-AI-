"use client";

import * as React from "react";
import Link from "next/link";
import {
  Search,
  Download,
  Trash2,
  Eye,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  BookOpen,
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
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useSettings } from "@/hooks/useSettings";
import type { BookCopyRecord, ExcelBookEntry, UserRole } from "@/types";

interface CatalogItem extends BookCopyRecord {
  excelEntry: ExcelBookEntry;
}

export function AllBooksClient({ userRole }: { userRole: UserRole }) {
  const { toast } = useToast();
  const { settings } = useSettings();

  const [items, setItems] = React.useState<CatalogItem[]>([]);
  const [total, setTotal] = React.useState(0);
  const [totalPages, setTotalPages] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const [pageSize] = React.useState(25);
  const [loading, setLoading] = React.useState(true);

  const [search, setSearch] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [department, setDepartment] = React.useState("");
  const [location, setLocation] = React.useState("");
  const [publisher, setPublisher] = React.useState("");
  const [bookType, setBookType] = React.useState("");
  const [verificationStatus, setVerificationStatus] = React.useState("");
  const [dateFrom, setDateFrom] = React.useState("");
  const [dateTo, setDateTo] = React.useState("");
  const [sortBy, setSortBy] = React.useState("created_at");
  const [sortOrder, setSortOrder] = React.useState<"desc" | "asc">("desc");

  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(new Set());
  const [deleteTarget, setDeleteTarget] = React.useState<CatalogItem | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = React.useState(false);
  const [deleteAllOpen, setDeleteAllOpen] = React.useState(false);
  const [deleteAllConfirmText, setDeleteAllConfirmText] = React.useState("");
  const [clearCacheOnDeleteAll, setClearCacheOnDeleteAll] = React.useState(true);
  const [clearHistoryOnDeleteAll, setClearHistoryOnDeleteAll] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);

  const hasActiveFilters = Boolean(
    search.trim() ||
      department ||
      location ||
      publisher.trim() ||
      bookType ||
      verificationStatus ||
      dateFrom ||
      dateTo
  );

  const handleClearFilters = () => {
    setSearch("");
    setDebouncedSearch("");
    setDepartment("");
    setLocation("");
    setPublisher("");
    setBookType("");
    setVerificationStatus("");
    setDateFrom("");
    setDateTo("");
    setPage(1);
  };

  React.useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const fetchCatalogue = React.useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        sortBy,
        sortOrder,
      });
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (department) params.set("department", department);
      if (location) params.set("location", location);
      if (publisher.trim()) params.set("publisher", publisher.trim());
      if (bookType) params.set("bookType", bookType);
      if (verificationStatus) params.set("verificationStatus", verificationStatus);
      if (dateFrom) params.set("dateFrom", dateFrom);
      if (dateTo) params.set("dateTo", dateTo);

      const res = await fetch(`/api/books?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        toast({
          title: "Catalogue Load Failed",
          description: body.error ?? `HTTP ${res.status}`,
          variant: "error",
        });
        return;
      }
      const data = (await res.json()) as {
        items: CatalogItem[];
        total: number;
        totalPages: number;
      };
      setItems(data.items ?? []);
      setTotal(data.total ?? 0);
      setTotalPages(data.totalPages ?? 0);
    } finally {
      setLoading(false);
    }
  }, [
    bookType,
    dateFrom,
    dateTo,
    debouncedSearch,
    department,
    location,
    page,
    pageSize,
    publisher,
    sortBy,
    sortOrder,
    toast,
    verificationStatus,
  ]);

  React.useEffect(() => {
    void fetchCatalogue();
  }, [fetchCatalogue]);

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

  const handleQuickVerify = async (item: CatalogItem) => {
    const res = await fetch(`/api/books/${item.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ verificationStatus: "verified" }),
    });
    if (!res.ok) {
      toast({ title: "Verify Failed", variant: "error" });
      return;
    }
    toast({
      title: "Record Verified",
      description: `Accession #${item.accession_number} marked as Verified.`,
      variant: "success",
    });
    void fetchCatalogue();
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/books/${deleteTarget.id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        toast({
          title: "Delete Failed",
          description: body.error ?? `HTTP ${res.status}`,
          variant: "error",
        });
        return;
      }
      toast({
        title: "Book Copy Deleted",
        description: `Accession #${deleteTarget.accession_number} removed.`,
        variant: "success",
      });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(deleteTarget.id);
        return next;
      });
      setDeleteTarget(null);
      void fetchCatalogue();
    } finally {
      setDeleting(false);
    }
  };

  const handleConfirmDeleteSelected = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setDeleting(true);
    try {
      const res = await fetch("/api/books", {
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
        title: "Selected Books Deleted",
        description: `Permanently removed ${body.deletedCount ?? ids.length} selected book record(s).`,
        variant: "success",
      });
      setSelectedIds(new Set());
      setBulkDeleteOpen(false);
      void fetchCatalogue();
    } finally {
      setDeleting(false);
    }
  };

  const handleConfirmDeleteAll = async () => {
    if (deleteAllConfirmText.trim().toUpperCase() !== "DELETE ALL") return;
    setDeleting(true);
    try {
      const res = await fetch("/api/books", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "delete_all",
          confirmText: "DELETE ALL",
          clearIsbnCache: clearCacheOnDeleteAll,
          clearScanHistory: clearHistoryOnDeleteAll,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        deletedCount?: number;
        error?: string;
      };
      if (!res.ok) {
        toast({
          title: "Clear All Failed",
          description: body.error ?? `HTTP ${res.status}`,
          variant: "error",
        });
        return;
      }
      toast({
        title: "All Books Deleted",
        description: `Cleared ${body.deletedCount ?? 0} book record(s) from the library catalogue.`,
        variant: "success",
      });
      setSelectedIds(new Set());
      setDeleteAllConfirmText("");
      setDeleteAllOpen(false);
      setPage(1);
      void fetchCatalogue();
    } finally {
      setDeleting(false);
    }
  };

  const handleExportSelected = async () => {
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds).join(",");
    window.location.href = `/api/excel/export?filter=selected&ids=${encodeURIComponent(ids)}`;
  };

  return (
    <div className="space-y-4">
      {/* Filters Bar */}
      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by Accession #, ISBN-13, Title, or Publisher..."
                className="pl-9"
              />
            </div>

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
                  <Button type="button" size="sm" onClick={handleExportSelected}>
                    <Download className="h-4 w-4" />
                    <span>Export Selected ({selectedIds.size})</span>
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
              <Button asChild size="sm" variant="outline">
                <Link href="/export">Export All</Link>
              </Button>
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

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
            <Select
              value={department}
              onChange={(e) => {
                setDepartment(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by Department"
            >
              <option value="">All Departments</option>
              {(settings.departments ?? []).map((d) => (
                <option key={d.id} value={d.name}>
                  {d.name}
                </option>
              ))}
            </Select>

            <Select
              value={location}
              onChange={(e) => {
                setLocation(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by Location"
            >
              <option value="">All Locations</option>
              {(settings.locations ?? []).map((l) => (
                <option key={l.id} value={l.name}>
                  {l.name}
                </option>
              ))}
            </Select>

            <Input
              value={publisher}
              onChange={(e) => {
                setPublisher(e.target.value);
                setPage(1);
              }}
              placeholder="Publisher filter..."
            />

            <Select
              value={bookType}
              onChange={(e) => {
                setBookType(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by Book Type"
            >
              <option value="">Book &amp; Ref</option>
              <option value="Book">Book</option>
              <option value="Ref">Ref</option>
            </Select>

            <Select
              value={verificationStatus}
              onChange={(e) => {
                setVerificationStatus(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by Verification Status"
            >
              <option value="">All Statuses</option>
              <option value="verified">Verified</option>
              <option value="pending_verification">Pending Verification</option>
              <option value="unmatched">Unmatched</option>
            </Select>

            <Input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              aria-label="From Entry Date"
              className="font-mono text-xs"
            />
            <Input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              aria-label="To Entry Date"
              className="font-mono text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B]">
            <span>
              Showing <strong className="text-[#0F172A]">{items.length}</strong> of{" "}
              <strong className="text-[#0F172A]">{total.toLocaleString()}</strong> physical book
              copies
            </span>

            <div className="flex items-center gap-2">
              <span>Sort:</span>
              <Select
                value={`${sortBy}:${sortOrder}`}
                onChange={(e) => {
                  const [col, ord] = e.target.value.split(":");
                  setSortBy(col);
                  setSortOrder(ord as "asc" | "desc");
                }}
                className="h-8 text-xs"
              >
                <option value="created_at:desc">Newest Added</option>
                <option value="accession_number:asc">Accession # (Ascending)</option>
                <option value="accession_number:desc">Accession # (Descending)</option>
                <option value="date_of_entry:desc">Entry Date (Newest)</option>
                <option value="department:asc">Department (A–Z)</option>
              </Select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Catalogue Table */}
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[#64748B]">
              <tr>
                <th className="w-10 px-3 py-3">
                  <Checkbox
                    checked={items.length > 0 && items.every((i) => selectedIds.has(i.id))}
                    onCheckedChange={toggleSelectAllOnPage}
                    aria-label="Select all rows on page"
                  />
                </th>
                <th className="px-3 py-3">Accession #</th>
                <th className="px-3 py-3">Title &amp; Authors</th>
                <th className="px-3 py-3">ISBN 13</th>
                <th className="px-3 py-3">Department / Location</th>
                <th className="px-3 py-3">Type</th>
                <th className="px-3 py-3">Entry Date</th>
                <th className="px-3 py-3">Status</th>
                <th className="px-3 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-[#64748B]">
                    <Loader2 className="mx-auto h-5 w-5 animate-spin text-[#065F46]" />
                    <p className="mt-2">Loading library catalogue...</p>
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-12 text-center text-[#64748B]">
                    <BookOpen className="mx-auto h-8 w-8 text-slate-300" />
                    <p className="mt-2 font-medium text-[#0F172A]">No book records matched</p>
                    <p className="mt-0.5 text-xs">
                      Adjust filters or scan new physical books to populate the catalogue.
                    </p>
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-3">
                      <Checkbox
                        checked={selectedIds.has(item.id)}
                        onCheckedChange={() => toggleSelect(item.id)}
                        aria-label={`Select Accession ${item.accession_number}`}
                      />
                    </td>
                    <td className="px-3 py-3 font-mono font-semibold text-[#065F46]">
                      <Link href={`/books/${item.id}`} className="hover:underline">
                        {item.accession_number}
                      </Link>
                    </td>
                    <td className="px-3 py-3 max-w-[260px]">
                      <p className="truncate font-semibold text-[#0F172A]">
                        {item.excelEntry.title}
                      </p>
                      <p className="truncate text-[#64748B]">
                        {[
                          item.excelEntry.author1,
                          item.excelEntry.auth2,
                          item.excelEntry.auth3,
                        ]
                          .filter(Boolean)
                          .join(", ") || "—"}
                      </p>
                    </td>
                    <td className="px-3 py-3 font-mono">{item.excelEntry.isbn13 || "—"}</td>
                    <td className="px-3 py-3">
                      <p className="text-[#0F172A]">{item.department || "—"}</p>
                      <p className="text-[#64748B]">{item.location || "—"}</p>
                    </td>
                    <td className="px-3 py-3">{item.book_type || "—"}</td>
                    <td className="px-3 py-3 font-mono tabular-nums">{item.date_of_entry}</td>
                    <td className="px-3 py-3">
                      <Badge
                        variant={
                          item.verification_status === "verified"
                            ? "success"
                            : item.verification_status === "pending_verification"
                              ? "warning"
                              : "error"
                        }
                      >
                        {item.verification_status === "verified"
                          ? "Verified"
                          : item.verification_status === "pending_verification"
                            ? "Pending"
                            : "Unmatched"}
                      </Badge>
                    </td>
                    <td className="px-3 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        {item.verification_status !== "verified" && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => void handleQuickVerify(item)}
                            title="Verify Record"
                          >
                            <CheckCircle2 className="h-4 w-4 text-[#16A34A]" />
                          </Button>
                        )}
                        <Button asChild size="sm" variant="ghost" title="View / Edit">
                          <Link href={`/books/${item.id}`}>
                            <Eye className="h-4 w-4 text-[#065F46]" />
                          </Link>
                        </Button>
                        {userRole === "administrator" && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setDeleteTarget(item)}
                            title="Delete Record"
                          >
                            <Trash2 className="h-4 w-4 text-[#DC2626]" />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs">
            <span className="text-[#64748B]">
              Page {page} of {totalPages}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft className="h-4 w-4" />
                <span>Previous</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                <span>Next</span>
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
      </Card>

      {/* Delete Confirmation Dialog */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={(o) => !o && setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm Permanent Deletion</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete physical copy{" "}
              <strong className="font-mono text-[#0F172A]">
                {deleteTarget?.accession_number}
              </strong>{" "}
              ({deleteTarget?.excelEntry.title})? This action is recorded in the audit log.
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
              onClick={() => void handleConfirmDelete()}
              disabled={deleting}
            >
              {deleting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>Delete Record</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete Selected Confirmation Dialog */}
      <Dialog open={bulkDeleteOpen} onOpenChange={(o) => !o && !deleting && setBulkDeleteOpen(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Selected Books ({selectedIds.size})</DialogTitle>
            <DialogDescription>
              Are you sure you want to permanently delete{" "}
              <strong className="text-[#0F172A]">{selectedIds.size}</strong> selected book copy
              record(s)? Any parent bibliographic entries with no remaining copies will also be
              cleaned up, and this action is recorded in the audit log.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-[#64748B]">
            Selected Accessions:{" "}
            <span className="font-mono font-medium text-[#0F172A]">
              {items
                .filter((i) => selectedIds.has(i.id))
                .slice(0, 6)
                .map((i) => i.accession_number)
                .join(", ")}
              {selectedIds.size > 6 ? ` +${selectedIds.size - 6} more` : ""}
            </span>
          </div>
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

      {/* Clear & Delete All Books Confirmation Dialog */}
      <Dialog open={deleteAllOpen} onOpenChange={(o) => !o && !deleting && setDeleteAllOpen(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[#DC2626]">
              <AlertTriangle className="h-5 w-5" />
              <span>Clear &amp; Delete All Library Books</span>
            </DialogTitle>
            <DialogDescription>
              This will permanently remove all{" "}
              <strong className="text-[#0F172A]">{total.toLocaleString()}</strong> physical book
              copies and catalogue records from your library database. Export an Excel backup first if
              needed.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            <label className="flex items-center gap-2 text-xs text-[#0F172A] cursor-pointer">
              <Checkbox
                checked={clearCacheOnDeleteAll}
                onCheckedChange={(v) => setClearCacheOnDeleteAll(Boolean(v))}
              />
              <span>Also clear cached ISBN lookup entries</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-[#0F172A] cursor-pointer">
              <Checkbox
                checked={clearHistoryOnDeleteAll}
                onCheckedChange={(v) => setClearHistoryOnDeleteAll(Boolean(v))}
              />
              <span>Also clear scan history logs (requires admin/service permissions)</span>
            </label>
            <div className="space-y-1.5 pt-1">
              <p className="text-xs font-medium text-[#0F172A]">
                Type <span className="font-mono font-bold text-[#DC2626]">DELETE ALL</span> to
                confirm:
              </p>
              <Input
                value={deleteAllConfirmText}
                onChange={(e) => setDeleteAllConfirmText(e.target.value)}
                placeholder="Type DELETE ALL"
                aria-label="Type DELETE ALL to confirm"
                disabled={deleting}
              />
            </div>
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
              <span>Delete All Books</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
