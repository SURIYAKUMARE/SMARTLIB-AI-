"use client";

import * as React from "react";
import { Clock, Layers, CheckCircle2, AlertTriangle, HelpCircle, Zap } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { ScanBookWorkspace, type ScanSessionStats } from "@/components/scanner/ScanBookWorkspace";
import { getCurrentDateInTimezone } from "@/lib/excel/constants";
import type { BookTypeOption, LibrarySettings, SessionDefaultsConfig } from "@/types";

export function BulkEntryPanel({ settings }: { settings: LibrarySettings }) {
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

      <ScanBookWorkspace
        settings={settings}
        isBulkMode={true}
        sessionDefaults={defaults}
        fastVerifiedSave={fastVerifiedSave}
        onStatsUpdate={setStats}
      />
    </div>
  );
}
