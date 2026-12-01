"use client";

import * as React from "react";
import {
  Clock,
  Layers,
  CheckCircle2,
  AlertTriangle,
  HelpCircle,
  Zap,
  Pause,
  Play,
  RotateCw,
  Download,
  Loader2,
  FolderOpen,
  Trash2,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScanBookWorkspace, type ScanSessionStats } from "@/components/scanner/ScanBookWorkspace";
import { useToast } from "@/components/ui/toast";
import { getCurrentDateInTimezone, createEmptyExcelBookEntry } from "@/lib/excel/constants";
import {
  loadPersistedBulkQueue,
  savePersistedBulkQueue,
} from "@/services/discoveryQueueService";
import type {
  BarcodeFormat,
  BookLookupResponse,
  BookTypeOption,
  BulkQueueItemStatus,
  BulkResearchQueueItem,
  ExcelBookEntry,
  LibrarySettings,
  SessionDefaultsConfig,
} from "@/types";

export function BulkEntryPanel({ settings }: { settings: LibrarySettings }) {
  const { toast } = useToast();
  const [defaults, setDefaults] = React.useState<SessionDefaultsConfig>(() => ({
    department: {
      enabled: Boolean(settings.departments[0]?.name),
      value: settings.departments[0]?.name ?? "",
    },
    location: {
      enabled: Boolean(settings.locations[0]?.name),
      value: settings.locations[0]?.name ?? "",
    },
    bookType: { enabled: true, value: settings.default_book_type },
    billNumber: { enabled: false, value: "" },
    billDate: { enabled: false, value: "" },
    state: { enabled: true, value: settings.default_state },
    dateOfEntry: {
      enabled: true,
      value: getCurrentDateInTimezone(settings.default_timezone),
    },
  }));

  const [fastVerifiedSave, setFastVerifiedSave] = React.useState(false);
  const [backgroundQueueMode, setBackgroundQueueMode] = React.useState(false);
  const [queuePaused, setQueuePaused] = React.useState(false);
  const [queueFilter, setQueueFilter] = React.useState<"all" | BulkQueueItemStatus>("all");
  const [queueItems, setQueueItems] = React.useState<BulkResearchQueueItem[]>(() =>
    loadPersistedBulkQueue()
  );
  const [savedBatchEntries, setSavedBatchEntries] = React.useState<ExcelBookEntry[]>([]);
  const [selectedQueueItem, setSelectedQueueItem] =
    React.useState<BulkResearchQueueItem | null>(null);
  const [exportingBatch, setExportingBatch] = React.useState(false);

  const [stats, setStats] = React.useState<ScanSessionStats>({
    totalScanned: 0,
    savedCount: 0,
    pendingCount: 0,
    failedLookups: 0,
  });
  const [elapsedSeconds, setElapsedSeconds] = React.useState(0);

  React.useEffect(() => {
    const timer = setInterval(() => {
      setElapsedSeconds((s) => s + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  React.useEffect(() => {
    savePersistedBulkQueue(queueItems);
  }, [queueItems]);

  const handleQueueBackgroundItem = React.useCallback(
    (payload: {
      accessionNumber: string;
      rawBarcode: string;
      detectedFormat: BarcodeFormat;
    }) => {
      setQueueItems((prev) => {
        if (prev.some((item) => item.accessionNumber === payload.accessionNumber)) {
          toast({
            title: "Duplicate Accession in Queue",
            description: `Accession #${payload.accessionNumber} is already in the bulk queue.`,
            variant: "warning",
          });
          return prev;
        }
        const now = new Date().toISOString();
        const newItem: BulkResearchQueueItem = {
          id: `bq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          accessionNumber: payload.accessionNumber,
          rawBarcode: payload.rawBarcode,
          detectedFormat: payload.detectedFormat,
          status: "queued",
          createdAt: now,
          updatedAt: now,
        };
        return [newItem, ...prev];
      });
    },
    [toast]
  );

  // Background queue worker: processes one queued book at a time while user keeps scanning
  const activeWorkerRef = React.useRef(false);
  React.useEffect(() => {
    if (queuePaused || activeWorkerRef.current) return;
    const nextItem = queueItems.find((q) => q.status === "queued");
    if (!nextItem) return;

    activeWorkerRef.current = true;
    const targetId = nextItem.id;

    setQueueItems((prev) =>
      prev.map((q) =>
        q.id === targetId
          ? { ...q, status: "researching", updatedAt: new Date().toISOString() }
          : q
      )
    );

    void (async () => {
      try {
        const res = await fetch("/api/books/discover", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "discover",
            accessionNumber: nextItem.accessionNumber,
            barcode: nextItem.rawBarcode,
            format: nextItem.detectedFormat,
          }),
          cache: "no-store",
        });

        if (!res.ok) {
          throw new Error(`Discovery returned HTTP ${res.status}`);
        }
        const data = (await res.json()) as BookLookupResponse;
        const meta = data.metadata;
        const snap = createEmptyExcelBookEntry(
          nextItem.accessionNumber,
          settings.default_timezone
        );
        if (defaults.department.enabled) snap.department = defaults.department.value;
        if (defaults.location.enabled) snap.location = defaults.location.value;
        if (defaults.bookType.enabled) snap.bookType = defaults.bookType.value;
        if (defaults.state.enabled) snap.state = defaults.state.value;
        if (defaults.dateOfEntry.enabled && defaults.dateOfEntry.value) {
          snap.dateOfEntry = defaults.dateOfEntry.value;
        }
        if (meta) {
          snap.title = meta.title ?? "";
          snap.subTitle = meta.subtitle ?? "";
          snap.author1 = meta.authors?.[0] ?? "";
          snap.auth2 = meta.authors?.[1] ?? "";
          snap.auth3 = meta.authors?.[2] ?? "";
          snap.page = meta.page_count ? String(meta.page_count) : "";
          snap.edition = meta.edition ?? "";
          snap.volume = meta.volume ?? "";
          snap.isbn13 = meta.isbn_13 ?? data.isbn13 ?? nextItem.rawBarcode;
          snap.publisherName = meta.publisher_name ?? "";
          snap.publisherYear = meta.publisher_year ?? "";
          snap.publisherPlace = meta.publisher_place ?? "";
          snap.subjectName = meta.subjects?.[0] ?? "";
          snap.keyword = (meta.keywords?.length ? meta.keywords : meta.subjects ?? []).join(", ");
        } else {
          snap.isbn13 = data.isbn13 ?? nextItem.rawBarcode;
        }

        setQueueItems((prev) =>
          prev.map((q) =>
            q.id === targetId
              ? {
                  ...q,
                  status: data.found && meta ? "ready_for_review" : "needs_photos",
                  discoveryId: data.discoveryId,
                  lookupStatus: data.lookupStatus,
                  title: meta?.title,
                  authors: meta?.authors,
                  metadata: meta ?? null,
                  entrySnapshot: snap,
                  warnings: data.warnings,
                  updatedAt: new Date().toISOString(),
                }
              : q
          )
        );
      } catch (err) {
        setQueueItems((prev) =>
          prev.map((q) =>
            q.id === targetId
              ? {
                  ...q,
                  status: "failed",
                  errorMessage: err instanceof Error ? err.message : "Lookup failed",
                  updatedAt: new Date().toISOString(),
                }
              : q
          )
        );
      } finally {
        activeWorkerRef.current = false;
      }
    })();
  }, [defaults, queueItems, queuePaused, settings.default_timezone]);

  const retryFailedItems = () => {
    setQueueItems((prev) =>
      prev.map((q) =>
        q.status === "failed" || q.status === "needs_photos"
          ? { ...q, status: "queued", errorMessage: undefined, updatedAt: new Date().toISOString() }
          : q
      )
    );
    setQueuePaused(false);
  };

  const handleBatchExcelExport = async () => {
    const readyEntries = queueItems
      .filter((q) => q.status === "ready_for_review" && q.entrySnapshot?.title?.trim())
      .map((q) => q.entrySnapshot!);
    const combined = [...savedBatchEntries];
    const seenAcc = new Set(combined.map((e) => e.accessionNumber));
    for (const r of readyEntries) {
      if (!seenAcc.has(r.accessionNumber)) {
        combined.push(r);
        seenAcc.add(r.accessionNumber);
      }
    }

    if (combined.length === 0) {
      toast({
        title: "No Batch Records to Export",
        description: "Save or resolve at least one book in this bulk session first.",
        variant: "warning",
      });
      return;
    }

    setExportingBatch(true);
    try {
      const res = await fetch("/api/excel/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries: combined }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error ?? `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `smartlib-bulk-batch-${getCurrentDateInTimezone(settings.default_timezone)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      toast({
        title: "Batch Excel Exported",
        description: `Downloaded ${combined.length} record(s) in exact 24-column template format.`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Batch Export Failed",
        description: err instanceof Error ? err.message : "Failed to export Excel workbook",
        variant: "error",
      });
    } finally {
      setExportingBatch(false);
    }
  };

  const filteredQueue =
    queueFilter === "all" ? queueItems : queueItems.filter((q) => q.status === queueFilter);

  const handleExternalLoadConsumed = React.useCallback(() => {
    setSelectedQueueItem(null);
  }, []);

  const handleSavedEntry = React.useCallback((saved: ExcelBookEntry) => {
    setSavedBatchEntries((prev) => [...prev, saved]);
    setQueueItems((prev) =>
      prev.map((q) =>
        q.accessionNumber === saved.accessionNumber
          ? { ...q, status: "saved", entrySnapshot: saved, updatedAt: new Date().toISOString() }
          : q
      )
    );
  }, []);

  const formatDuration = (sec: number) => {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  };

  return (
    <div className="space-y-5">
      {/* Session Stats Bar */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <Layers className="h-5 w-5 text-[#065F46]" />
            <div>
              <p className="text-[11px] font-medium text-[#64748B]">Total Scanned</p>
              <p className="text-xl font-bold tabular-nums">{stats.totalScanned}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <CheckCircle2 className="h-5 w-5 text-[#16A34A]" />
            <div>
              <p className="text-[11px] font-medium text-[#64748B]">Saved</p>
              <p className="text-xl font-bold tabular-nums text-[#16A34A]">{stats.savedCount}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <HelpCircle className="h-5 w-5 text-[#D97706]" />
            <div>
              <p className="text-[11px] font-medium text-[#64748B]">Pending Verify</p>
              <p className="text-xl font-bold tabular-nums text-[#D97706]">{stats.pendingCount}</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center gap-3">
            <AlertTriangle className="h-5 w-5 text-[#DC2626]" />
            <div>
              <p className="text-[11px] font-medium text-[#64748B]">Failed Lookups</p>
              <p className="text-xl font-bold tabular-nums text-[#DC2626]">{stats.failedLookups}</p>
            </div>
          </CardContent>
        </Card>
        <Card className="col-span-2 sm:col-span-1">
          <CardContent className="p-4 flex items-center gap-3">
            <Clock className="h-5 w-5 text-[#64748B]" />
            <div>
              <p className="text-[11px] font-medium text-[#64748B]">Session Time</p>
              <p className="text-xl font-bold tabular-nums">{formatDuration(elapsedSeconds)}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Reusable Session Defaults Configuration */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Bulk Session Defaults (Reused Automatically Across Scans)</CardTitle>
              <p className="mt-1 text-xs text-[#64748B]">
                Toggle and pre-fill fields shared across this batch of books. Shortcuts:{" "}
                <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px]">Ctrl+S</kbd>{" "}
                Save ·{" "}
                <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px]">
                  Ctrl+Enter
                </kbd>{" "}
                Save &amp; Scan Next ·{" "}
                <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px]">Esc</kbd>{" "}
                Cancel
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-1.5">
                <Zap className="h-4 w-4 text-[#065F46]" />
                <span className="text-xs font-medium text-[#0F172A]">
                  Background Research Queue
                </span>
                <Switch
                  checked={backgroundQueueMode}
                  onCheckedChange={setBackgroundQueueMode}
                  aria-label="Enable background bulk scan queue"
                />
              </div>

              <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-1.5">
                <Zap className="h-4 w-4 text-[#065F46]" />
                <span className="text-xs font-medium text-[#0F172A]">
                  Fast-Entry (Verified Local Catalogue)
                </span>
                <Switch
                  checked={fastVerifiedSave}
                  onCheckedChange={setFastVerifiedSave}
                  aria-label="Enable verified-record fast-entry mode"
                />
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {/* Department */}
          <div className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0F172A]">Department</span>
              <Switch
                checked={defaults.department.enabled}
                onCheckedChange={(checked) =>
                  setDefaults((d) => ({ ...d, department: { ...d.department, enabled: checked } }))
                }
              />
            </div>
            <Select
              disabled={!defaults.department.enabled}
              value={defaults.department.value}
              onChange={(e) =>
                setDefaults((d) => ({
                  ...d,
                  department: { ...d.department, value: e.target.value },
                }))
              }
            >
              <option value="">— Select —</option>
              {settings.departments.map((dept) => (
                <option key={dept.id} value={dept.name}>
                  {dept.name}
                </option>
              ))}
            </Select>
          </div>

          {/* Location */}
          <div className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0F172A]">Location</span>
              <Switch
                checked={defaults.location.enabled}
                onCheckedChange={(checked) =>
                  setDefaults((d) => ({ ...d, location: { ...d.location, enabled: checked } }))
                }
              />
            </div>
            <Select
              disabled={!defaults.location.enabled}
              value={defaults.location.value}
              onChange={(e) =>
                setDefaults((d) => ({
                  ...d,
                  location: { ...d.location, value: e.target.value },
                }))
              }
            >
              <option value="">— Select —</option>
              {settings.locations.map((loc) => (
                <option key={loc.id} value={loc.name}>
                  {loc.name}
                </option>
              ))}
            </Select>
          </div>

          {/* Book Type */}
          <div className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0F172A]">Book Type</span>
              <Switch
                checked={defaults.bookType.enabled}
                onCheckedChange={(checked) =>
                  setDefaults((d) => ({ ...d, bookType: { ...d.bookType, enabled: checked } }))
                }
              />
            </div>
            <Select
              disabled={!defaults.bookType.enabled}
              value={defaults.bookType.value}
              onChange={(e) =>
                setDefaults((d) => ({
                  ...d,
                  bookType: { ...d.bookType, value: e.target.value as BookTypeOption },
                }))
              }
            >
              <option value="Book">Book</option>
              <option value="Ref">Ref</option>
            </Select>
          </div>

          {/* STATE */}
          <div className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0F172A]">STATE</span>
              <Switch
                checked={defaults.state.enabled}
                onCheckedChange={(checked) =>
                  setDefaults((d) => ({ ...d, state: { ...d.state, enabled: checked } }))
                }
              />
            </div>
            <Select
              disabled={!defaults.state.enabled}
              value={defaults.state.value}
              onChange={(e) =>
                setDefaults((d) => ({ ...d, state: { ...d.state, value: e.target.value } }))
              }
            >
              {settings.state_options.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </Select>
          </div>

          {/* Bill Number */}
          <div className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0F172A]">Bill Number</span>
              <Switch
                checked={defaults.billNumber.enabled}
                onCheckedChange={(checked) =>
                  setDefaults((d) => ({ ...d, billNumber: { ...d.billNumber, enabled: checked } }))
                }
              />
            </div>
            <Input
              disabled={!defaults.billNumber.enabled}
              value={defaults.billNumber.value}
              onChange={(e) =>
                setDefaults((d) => ({
                  ...d,
                  billNumber: { ...d.billNumber, value: e.target.value },
                }))
              }
              placeholder="e.g. INV-2026-441"
              className="h-9"
            />
          </div>

          {/* Bill Date */}
          <div className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#0F172A]">Bill Date</span>
              <Switch
                checked={defaults.billDate.enabled}
                onCheckedChange={(checked) =>
                  setDefaults((d) => ({ ...d, billDate: { ...d.billDate, enabled: checked } }))
                }
              />
            </div>
            <Input
              type="date"
              disabled={!defaults.billDate.enabled}
              value={defaults.billDate.value}
              onChange={(e) =>
                setDefaults((d) => ({
                  ...d,
                  billDate: { ...d.billDate, value: e.target.value },
                }))
              }
              className="h-9 font-mono"
            />
          </div>

          {/* Date of Entry */}
          <div className="rounded-xl border border-slate-200 p-3 space-y-2 sm:col-span-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[#0F172A]">
                  Date of Entry (YYYY-MM-DD)
                </span>
                <Badge variant="secondary" className="text-[10px]">
                  {settings.default_timezone}
                </Badge>
              </div>
              <Switch
                checked={defaults.dateOfEntry.enabled}
                onCheckedChange={(checked) =>
                  setDefaults((d) => ({
                    ...d,
                    dateOfEntry: { ...d.dateOfEntry, enabled: checked },
                  }))
                }
              />
            </div>
            <Input
              type="date"
              disabled={!defaults.dateOfEntry.enabled}
              value={defaults.dateOfEntry.value}
              onChange={(e) =>
                setDefaults((d) => ({
                  ...d,
                  dateOfEntry: { ...d.dateOfEntry, value: e.target.value },
                }))
              }
              className="h-9 font-mono"
            />
          </div>
        </CardContent>
      </Card>

      {/* Durable Background Research & Pending Verification Queue */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>
                Background Research &amp; Pending Verification Queue ({queueItems.length})
              </CardTitle>
              <p className="mt-0.5 text-xs text-[#64748B]">
                Persisted across refreshes. Continue scanning books while unresolved barcodes are
                researched automatically in the background.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setQueuePaused((p) => !p)}
              >
                {queuePaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                <span>{queuePaused ? "Resume Queue" : "Pause Queue"}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={retryFailedItems}
                disabled={
                  !queueItems.some((q) => q.status === "failed" || q.status === "needs_photos")
                }
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span>Retry Failed</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleBatchExcelExport()}
                disabled={exportingBatch}
              >
                {exportingBatch ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5 text-[#065F46]" />
                )}
                <span>Export Session Batch (.xlsx)</span>
              </Button>
              {queueItems.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setQueueItems([])}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Clear Queue</span>
                </Button>
              )}
            </div>
          </div>

          <div className="mt-2 flex flex-wrap gap-1.5">
            {(
              [
                { key: "all", label: "All" },
                { key: "queued", label: "Queued" },
                { key: "researching", label: "Researching" },
                { key: "ready_for_review", label: "Pending Verification" },
                { key: "needs_photos", label: "Needs Photos" },
                { key: "failed", label: "Failed" },
                { key: "saved", label: "Saved" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setQueueFilter(tab.key)}
                className={`rounded-full px-2.5 py-1 text-xs font-medium cursor-pointer border ${
                  queueFilter === tab.key
                    ? "bg-[#065F46] text-white border-[#065F46]"
                    : "bg-slate-50 text-[#64748B] border-slate-200 hover:bg-slate-100"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </CardHeader>

        {filteredQueue.length > 0 && (
          <CardContent className="space-y-2 max-h-72 overflow-y-auto">
            {filteredQueue.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="default" className="font-mono text-[10px]">
                      Acc #{item.accessionNumber}
                    </Badge>
                    <span className="font-mono text-[#0F172A]">{item.rawBarcode}</span>
                    <Badge
                      variant={
                        item.status === "ready_for_review" || item.status === "saved"
                          ? "success"
                          : item.status === "failed" || item.status === "needs_photos"
                            ? "warning"
                            : "info"
                      }
                      className="text-[10px]"
                    >
                      {item.status.replace(/_/g, " ")}
                    </Badge>
                  </div>
                  <p className="text-[#64748B] truncate">
                    {item.title
                      ? `${item.title}${item.authors?.length ? ` — ${item.authors[0]}` : ""}`
                      : item.errorMessage ||
                        item.warnings?.[0] ||
                        "Waiting / researching in background..."}
                  </p>
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-xs shrink-0"
                  onClick={() => setSelectedQueueItem(item)}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>Open in Editor</span>
                </Button>
              </div>
            ))}
          </CardContent>
        )}
      </Card>

      <ScanBookWorkspace
        settings={settings}
        isBulkMode={true}
        sessionDefaults={defaults}
        fastVerifiedSave={fastVerifiedSave}
        backgroundQueueMode={backgroundQueueMode}
        externalLoadItem={selectedQueueItem}
        onExternalLoadConsumed={handleExternalLoadConsumed}
        onQueueBackgroundItem={handleQueueBackgroundItem}
        onSavedEntry={handleSavedEntry}
        onStatsUpdate={setStats}
      />
    </div>
  );
}
