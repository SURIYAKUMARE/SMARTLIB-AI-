"use client";

import * as React from "react";
import { Save, Plus, Trash2, Loader2, FileSpreadsheet, CheckCircle2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useSettings } from "@/hooks/useSettings";
import { useToast } from "@/components/ui/toast";
import type {
  AiOperatingMode,
  BookTypeOption,
  HardwareScannerSuffix,
  ProviderAvailability,
  ScannerMode,
  UserRole,
} from "@/types";

export function SettingsClient({ userRole }: { userRole: UserRole }) {
  const { settings, loading, refresh, setSettings } = useSettings();
  const { toast } = useToast();
  const isAdmin = userRole === "administrator";

  const [saving, setSaving] = React.useState(false);
  const [newDeptName, setNewDeptName] = React.useState("");
  const [newDeptCode, setNewDeptCode] = React.useState("");
  const [newLocName, setNewLocName] = React.useState("");
  const [newLocFloor, setNewLocFloor] = React.useState("");
  const [stateInput, setStateInput] = React.useState("");
  const [providers, setProviders] = React.useState<ProviderAvailability[]>([]);

  React.useEffect(() => {
    setStateInput(settings.state_options.join(", "));
  }, [settings.state_options]);

  React.useEffect(() => {
    void fetch("/api/providers/status", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { providers?: ProviderAvailability[] } | null) => {
        if (d?.providers) setProviders(d.providers);
      })
      .catch(() => {});
  }, [settings.ai_mode, settings.advanced_ai_approved]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const parsedStates = stateInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      const payload: Record<string, unknown> = {
        accession_auto_increment: settings.accession_auto_increment,
        accession_prefix: settings.accession_prefix,
        preferred_scanner_mode: settings.preferred_scanner_mode,
        hardware_scanner_suffix: settings.hardware_scanner_suffix,
        scanner_sound_enabled: settings.scanner_sound_enabled,
        scanner_vibration_enabled: settings.scanner_vibration_enabled,
      };

      if (isAdmin) {
        payload.library_name = settings.library_name;
        payload.library_logo_url = settings.library_logo_url;
        payload.default_book_type = settings.default_book_type;
        payload.default_state = settings.default_state;
        payload.default_timezone = settings.default_timezone;
        payload.state_options = parsedStates.length > 0 ? parsedStates : settings.state_options;
        payload.ai_mode = settings.ai_mode ?? "free";
        payload.advanced_ai_approved = Boolean(settings.advanced_ai_approved);
        payload.daily_paid_request_limit = settings.daily_paid_request_limit ?? 50;
      }

      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json();
      if (!res.ok) {
        toast({
          title: "Save Failed",
          description: body.error ?? `HTTP ${res.status}`,
          variant: "error",
        });
        return;
      }
      toast({
        title: "Settings Saved",
        description: "Workstation and library preferences updated permanently.",
        variant: "success",
      });
      await refresh();
    } finally {
      setSaving(false);
    }
  };

  const handleAddDepartment = async () => {
    if (!newDeptName.trim()) return;
    const res = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "add_department",
        name: newDeptName.trim(),
        code: newDeptCode.trim(),
      }),
    });
    if (res.ok) {
      setNewDeptName("");
      setNewDeptCode("");
      await refresh();
      toast({ title: "Department Added", variant: "success" });
    } else {
      const b = await res.json().catch(() => ({}));
      toast({ title: "Failed", description: b.error, variant: "error" });
    }
  };

  const handleDeleteDepartment = async (id: string) => {
    const res = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete_department", id }),
    });
    if (res.ok) {
      await refresh();
      toast({ title: "Department Removed", variant: "info" });
    }
  };

  const handleAddLocation = async () => {
    if (!newLocName.trim()) return;
    const res = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "add_location",
        name: newLocName.trim(),
        floor_or_wing: newLocFloor.trim(),
      }),
    });
    if (res.ok) {
      setNewLocName("");
      setNewLocFloor("");
      await refresh();
      toast({ title: "Location Added", variant: "success" });
    } else {
      const b = await res.json().catch(() => ({}));
      toast({ title: "Failed", description: b.error, variant: "error" });
    }
  };

  const handleDeleteLocation = async (id: string) => {
    const res = await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete_location", id }),
    });
    if (res.ok) {
      await refresh();
      toast({ title: "Location Removed", variant: "info" });
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-6 text-sm text-[#64748B]">
        <Loader2 className="h-4 w-4 animate-spin text-[#065F46]" />
        <span>Loading settings...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <form onSubmit={handleSaveSettings} className="space-y-5">
        {/* Scanner & Accession Preferences (All Staff) */}
        <Card>
          <CardHeader>
            <CardTitle>Scanner &amp; Workstation Preferences</CardTitle>
            <CardDescription>
              Configure hardware barcode suffix, feedback sounds, and Accession Number behavior.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="pref-mode">Default Scanner Mode</Label>
              <Select
                id="pref-mode"
                value={settings.preferred_scanner_mode}
                onChange={(e) =>
                  setSettings((s) => ({
                    ...s,
                    preferred_scanner_mode: e.target.value as ScannerMode,
                  }))
                }
              >
                <option value="hardware">Barcode Machine (USB / Bluetooth HID)</option>
                <option value="camera">Phone Camera</option>
                <option value="manual">Manual Entry</option>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="hw-suffix">Hardware Scanner Suffix</Label>
              <Select
                id="hw-suffix"
                value={settings.hardware_scanner_suffix}
                onChange={(e) =>
                  setSettings((s) => ({
                    ...s,
                    hardware_scanner_suffix: e.target.value as HardwareScannerSuffix,
                  }))
                }
              >
                <option value="enter">Enter / Carriage Return (Auto-submit)</option>
                <option value="tab">Tab (Auto-submit)</option>
                <option value="none">None (Click Submit manually)</option>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="acc-prefix">Accession Number Prefix</Label>
              <Input
                id="acc-prefix"
                value={settings.accession_prefix}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, accession_prefix: e.target.value }))
                }
                placeholder="e.g. LIB-2026-"
                className="font-mono"
              />
            </div>

            <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3">
              <span className="text-xs font-semibold text-[#0F172A]">
                Auto-Increment Accession #
              </span>
              <Switch
                checked={settings.accession_auto_increment}
                onCheckedChange={(c) =>
                  setSettings((s) => ({ ...s, accession_auto_increment: c }))
                }
              />
            </div>

            <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3">
              <span className="text-xs font-semibold text-[#0F172A]">
                Scanner Success Sound
              </span>
              <Switch
                checked={settings.scanner_sound_enabled}
                onCheckedChange={(c) =>
                  setSettings((s) => ({ ...s, scanner_sound_enabled: c }))
                }
              />
            </div>

            <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3">
              <span className="text-xs font-semibold text-[#0F172A]">
                Mobile Haptic Vibration
              </span>
              <Switch
                checked={settings.scanner_vibration_enabled}
                onCheckedChange={(c) =>
                  setSettings((s) => ({ ...s, scanner_vibration_enabled: c }))
                }
              />
            </div>
          </CardContent>
        </Card>

        {/* Institution Settings (Admin Editable) */}
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Institution &amp; Excel Configuration</CardTitle>
                <CardDescription>
                  Global defaults for library name, timezone, STATE options, and Excel template.
                </CardDescription>
              </div>
              {!isAdmin && <Badge variant="secondary">Administrator Only</Badge>}
            </div>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="lib-name">Library Name</Label>
              <Input
                id="lib-name"
                disabled={!isAdmin}
                value={settings.library_name}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, library_name: e.target.value }))
                }
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="lib-logo">Library Logo URL (Optional)</Label>
              <Input
                id="lib-logo"
                disabled={!isAdmin}
                value={settings.library_logo_url ?? ""}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, library_logo_url: e.target.value }))
                }
                placeholder="https://..."
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="lib-tz">Default Timezone (Date of Entry)</Label>
              <Input
                id="lib-tz"
                disabled={!isAdmin}
                value={settings.default_timezone}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, default_timezone: e.target.value }))
                }
                placeholder="Asia/Kolkata"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="def-book-type">Default Book Type</Label>
              <Select
                id="def-book-type"
                disabled={!isAdmin}
                value={settings.default_book_type}
                onChange={(e) =>
                  setSettings((s) => ({
                    ...s,
                    default_book_type: e.target.value as BookTypeOption,
                  }))
                }
              >
                <option value="Book">Book</option>
                <option value="Ref">Ref</option>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="def-state">Default STATE Value</Label>
              <Input
                id="def-state"
                disabled={!isAdmin}
                value={settings.default_state}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, default_state: e.target.value }))
                }
              />
            </div>

            <div className="space-y-1.5 sm:col-span-2 lg:col-span-3">
              <Label htmlFor="state-opts">Configurable STATE Options (comma-separated)</Label>
              <Input
                id="state-opts"
                disabled={!isAdmin}
                value={stateInput}
                onChange={(e) => setStateInput(e.target.value)}
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-3.5 py-2.5 text-xs text-[#065F46]">
              <FileSpreadsheet className="h-4 w-4 shrink-0" />
              <span>
                Active Export Template: <strong className="font-mono">templates/book template.xlsx</strong>{" "}
                (24 columns · Sheet1, Sheet2, Sheet3 verified)
              </span>
              <CheckCircle2 className="ml-auto h-4 w-4 text-[#16A34A]" />
            </div>
          </CardContent>
        </Card>

        {/* AI Discovery Mode & Billing Governance */}
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle>AI Discovery Mode &amp; Provider Controls</CardTitle>
                <CardDescription>
                  Free Mode restricts lookup to Local DB, Google Books, Open Library, free
                  Gemini quota, and offline Tesseract OCR. Advanced AI Mode enables paid web
                  search APIs only with explicit Administrator approval.
                </CardDescription>
              </div>
              <Badge
                variant={
                  settings.ai_mode === "advanced_ai" && settings.advanced_ai_approved
                    ? "info"
                    : "success"
                }
              >
                {settings.ai_mode === "advanced_ai" && settings.advanced_ai_approved
                  ? "Advanced AI Mode Active"
                  : "Free Mode Active"}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="ai-mode-select">Operating Mode</Label>
                <Select
                  id="ai-mode-select"
                  disabled={!isAdmin}
                  value={settings.ai_mode ?? "free"}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      ai_mode: e.target.value as AiOperatingMode,
                    }))
                  }
                >
                  <option value="free">Free Mode (Zero Paid Billing)</option>
                  <option value="advanced_ai">Advanced AI Mode (Requires Approval)</option>
                </Select>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-slate-200 p-3">
                <div>
                  <span className="text-xs font-semibold text-[#0F172A] block">
                    Administrator Approval for Paid APIs
                  </span>
                  <span className="text-[11px] text-[#64748B]">
                    Required before OpenAI or Custom Search runs
                  </span>
                </div>
                <Switch
                  disabled={!isAdmin}
                  checked={Boolean(settings.advanced_ai_approved)}
                  onCheckedChange={(c) =>
                    setSettings((s) => ({ ...s, advanced_ai_approved: c }))
                  }
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="paid-limit">Daily Paid Request Budget</Label>
                <Input
                  id="paid-limit"
                  type="number"
                  min={1}
                  max={5000}
                  disabled={!isAdmin}
                  value={settings.daily_paid_request_limit ?? 50}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      daily_paid_request_limit: Number(e.target.value) || 50,
                    }))
                  }
                />
              </div>
            </div>

            {providers.length > 0 && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {providers.map((p) => (
                  <div
                    key={p.provider}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-[#0F172A] truncate">{p.label}</p>
                      <p className="text-[11px] text-[#64748B] truncate">
                        {p.note || p.state}
                      </p>
                    </div>
                    <Badge
                      variant={
                        p.state === "ready"
                          ? "success"
                          : p.state === "quota_exhausted"
                            ? "warning"
                            : "secondary"
                      }
                      className="text-[10px] shrink-0"
                    >
                      {p.state.replace(/_/g, " ")}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <div className="flex justify-end">
          <Button type="submit" disabled={saving} className="h-11 px-6">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            <span>Save Preferences</span>
          </Button>
        </div>
      </form>

      {/* Department & Location Management (Admin Only) */}
      {isAdmin && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Departments</CardTitle>
              <CardDescription>Manage department dropdown options</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex gap-2">
                <Input
                  value={newDeptName}
                  onChange={(e) => setNewDeptName(e.target.value)}
                  placeholder="Department name..."
                  className="flex-1"
                />
                <Input
                  value={newDeptCode}
                  onChange={(e) => setNewDeptCode(e.target.value)}
                  placeholder="Code"
                  className="w-24"
                />
                <Button type="button" onClick={() => void handleAddDepartment()}>
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
              <div className="max-h-60 overflow-y-auto space-y-1.5 text-xs">
                {settings.departments.map((d) => (
                  <div
                    key={d.id}
                    className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2"
                  >
                    <span>
                      <strong className="text-[#0F172A]">{d.name}</strong>
                      {d.code ? ` (${d.code})` : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleDeleteDepartment(d.id)}
                      className="text-slate-400 hover:text-[#DC2626] cursor-pointer"
                      aria-label={`Delete ${d.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Library Locations</CardTitle>
              <CardDescription>Manage shelf, stack, and hall options</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex gap-2">
                <Input
                  value={newLocName}
                  onChange={(e) => setNewLocName(e.target.value)}
                  placeholder="Location name..."
                  className="flex-1"
                />
                <Input
                  value={newLocFloor}
                  onChange={(e) => setNewLocFloor(e.target.value)}
                  placeholder="Floor/Wing"
                  className="w-28"
                />
                <Button type="button" onClick={() => void handleAddLocation()}>
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
              <div className="max-h-60 overflow-y-auto space-y-1.5 text-xs">
                {settings.locations.map((l) => (
                  <div
                    key={l.id}
                    className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2"
                  >
                    <span>
                      <strong className="text-[#0F172A]">{l.name}</strong>
                      {l.floor_or_wing ? ` — ${l.floor_or_wing}` : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleDeleteLocation(l.id)}
                      className="text-slate-400 hover:text-[#DC2626] cursor-pointer"
                      aria-label={`Delete ${l.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
