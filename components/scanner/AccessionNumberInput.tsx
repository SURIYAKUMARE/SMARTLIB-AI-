"use client";

import * as React from "react";
import Link from "next/link";
import {
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Loader2,
  ArrowRight,
  Sparkles,
  ExternalLink,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { validateAccessionNumber, incrementAccessionNumber } from "@/lib/barcode/accession";
import { hasOfflineAccession } from "@/services/offlineSyncService";

export interface ExistingCopyPreview {
  id: string;
  accession_number: string;
  department: string | null;
  location: string | null;
  book_type: string | null;
  verification_status: string;
  date_of_entry: string;
  book?: {
    id: string;
    title: string;
    isbn_13: string | null;
    authors: string[];
    publisher_name: string | null;
    publisher_year: string | null;
  } | null;
}

export interface AccessionStatus {
  valid: boolean;
  available: boolean;
  checkedValue: string;
  checking: boolean;
  error: string | null;
  existingCopy: ExistingCopyPreview | null;
  confirmOverwrite: boolean;
}

export function AccessionNumberInput({
  value,
  onChange,
  onValidContinue,
  autoIncrement,
  onAutoIncrementChange,
  accessionPrefix = "",
  status,
  onStatusChange,
  inputRef,
  isOnline = true,
}: {
  value: string;
  onChange: (next: string) => void;
  onValidContinue: () => void;
  autoIncrement: boolean;
  onAutoIncrementChange: (next: boolean) => void;
  accessionPrefix?: string;
  status: AccessionStatus;
  onStatusChange: (next: AccessionStatus) => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  isOnline?: boolean;
}) {
  const checkCounterRef = React.useRef(0);

  const runCheck = React.useCallback(
    async (raw: string, advanceOnValid = false) => {
      const validation = validateAccessionNumber(raw);
      if (!validation.valid) {
        onStatusChange({
          valid: false,
          available: false,
          checkedValue: validation.value,
          checking: false,
          error: raw.trim() ? (validation.error ?? "Invalid Accession Number") : null,
          existingCopy: null,
          confirmOverwrite: false,
        });
        return;
      }

      const currentToken = ++checkCounterRef.current;
      onStatusChange({
        valid: true,
        available: false,
        checkedValue: validation.value,
        checking: true,
        error: null,
        existingCopy: null,
        confirmOverwrite: false,
      });

      const offlineDup = await hasOfflineAccession(validation.value);
      if (currentToken !== checkCounterRef.current) return;

      if (offlineDup) {
        onStatusChange({
          valid: true,
          available: false,
          checkedValue: validation.value,
          checking: false,
          error: `Accession Number "${validation.value}" is already queued in offline drafts.`,
          existingCopy: null,
          confirmOverwrite: false,
        });
        return;
      }

      if (!isOnline) {
        onStatusChange({
          valid: true,
          available: true,
          checkedValue: validation.value,
          checking: false,
          error: null,
          existingCopy: null,
          confirmOverwrite: false,
        });
        if (advanceOnValid) onValidContinue();
        return;
      }

      try {
        const res = await fetch(
          `/api/accession/check?accession=${encodeURIComponent(validation.value)}`,
          { cache: "no-store" }
        );
        if (currentToken !== checkCounterRef.current) return;

        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            error?: string;
            code?: string;
          };
          onStatusChange({
            valid: body.code === "SUPABASE_NOT_CONFIGURED",
            available: false,
            checkedValue: validation.value,
            checking: false,
            error: body.error ?? "Could not verify Accession Number.",
            existingCopy: null,
            confirmOverwrite: false,
          });
          return;
        }

        const data = (await res.json()) as {
          valid: boolean;
          available: boolean;
          accessionNumber: string;
          existingCopy: ExistingCopyPreview | null;
        };

        onStatusChange({
          valid: data.valid,
          available: data.available,
          checkedValue: data.accessionNumber,
          checking: false,
          error: data.available
            ? null
            : `Accession Number "${data.accessionNumber}" already exists.`,
          existingCopy: data.existingCopy,
          confirmOverwrite: false,
        });

        if (data.valid && data.available && advanceOnValid) {
          onValidContinue();
        }
      } catch {
        if (currentToken !== checkCounterRef.current) return;
        onStatusChange({
          valid: true,
          available: true,
          checkedValue: validation.value,
          checking: false,
          error: "Network check unavailable — uniqueness will be verified on save.",
          existingCopy: null,
          confirmOverwrite: false,
        });
        if (advanceOnValid) onValidContinue();
      }
    },
    [isOnline, onStatusChange, onValidContinue]
  );

  React.useEffect(() => {
    const trimmed = value.trim();
    if (!trimmed) {
      onStatusChange({
        valid: false,
        available: false,
        checkedValue: "",
        checking: false,
        error: null,
        existingCopy: null,
        confirmOverwrite: false,
      });
      return;
    }

    const timer = setTimeout(() => {
      void runCheck(value, false);
    }, 280);

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, isOnline]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (status.valid && (status.available || status.confirmOverwrite) && !status.checking) {
        onValidContinue();
      } else {
        void runCheck(value, true);
      }
    }
  };

  const handleSuggestNext = () => {
    const next = value.trim()
      ? incrementAccessionNumber(value, accessionPrefix)
      : accessionPrefix
        ? `${accessionPrefix}001`
        : "1001";
    onChange(next);
  };

  const readyToScan =
    status.valid &&
    !status.checking &&
    (status.available || status.confirmOverwrite) &&
    status.checkedValue === value.trim();

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#065F46] text-xs font-bold text-white">
              1
            </span>
            <h2 className="text-base font-semibold text-[#0F172A]">
              Accession Number (Mandatory First Step)
            </h2>
          </div>
          <p className="mt-1 text-xs text-[#64748B]">
            Enter the physical book&apos;s unique library Accession Number (preserves leading zeros,
            e.g. <span className="font-mono">000125</span> or{" "}
            <span className="font-mono">LIB-2026-001</span>).
          </p>
        </div>

        <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5">
          <Switch
            id="auto-increment-toggle"
            checked={autoIncrement}
            onCheckedChange={onAutoIncrementChange}
          />
          <Label htmlFor="auto-increment-toggle" className="cursor-pointer normal-case text-xs font-medium text-[#0F172A]">
            Auto-increment on Save &amp; Next
          </Label>
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Input
            ref={inputRef}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              accessionPrefix
                ? `e.g. ${accessionPrefix}001 or 000125`
                : "Enter Accession Number (e.g. 1001, 000125, LIB-2026-001)"
            }
            aria-label="Accession Number"
            className="h-12 pr-10 text-base font-semibold tabular-nums tracking-wide"
          />
          <div className="absolute right-3 top-1/2 -translate-y-1/2">
            {status.checking && <Loader2 className="h-4 w-4 animate-spin text-[#065F46]" />}
            {!status.checking && readyToScan && (
              <CheckCircle2 className="h-5 w-5 text-[#16A34A]" />
            )}
            {!status.checking && value.trim() && status.existingCopy && !status.confirmOverwrite && (
              <AlertTriangle className="h-5 w-5 text-[#D97706]" />
            )}
            {!status.checking && value.trim() && !status.valid && status.error && (
              <AlertCircle className="h-5 w-5 text-[#DC2626]" />
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" onClick={handleSuggestNext} className="h-12">
            <Sparkles className="h-4 w-4 text-[#065F46]" />
            <span>Next #</span>
          </Button>
          <Button
            type="button"
            onClick={() => void runCheck(value, true)}
            disabled={!value.trim() || status.checking}
            className="h-12 px-5"
          >
            <span>Continue</span>
            <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Status Messages */}
      <div className="mt-3 min-h-[20px]">
        {!value.trim() && (
          <p className="text-xs text-[#64748B]">
            Barcode scanning is locked until a valid, non-duplicate Accession Number is confirmed.
          </p>
        )}

        {value.trim() && status.valid && status.available && !status.checking && (
          <div className="flex items-center gap-2 text-xs font-medium text-[#16A34A]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>
              Accession Number <strong className="font-mono">{status.checkedValue}</strong> is
              valid and available. Scanner unlocked — press Enter or scan book barcode below.
            </span>
          </div>
        )}

        {value.trim() && !status.valid && status.error && (
          <div className="flex items-center gap-2 text-xs font-medium text-[#DC2626]">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{status.error}</span>
          </div>
        )}

        {value.trim() && status.valid && !status.available && !status.existingCopy && status.error && (
          <div className="flex items-center gap-2 text-xs font-medium text-[#DC2626]">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{status.error}</span>
          </div>
        )}

        {status.existingCopy && (
          <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-[#D97706]" />
                  <p className="text-sm font-semibold text-amber-950">
                    Duplicate Accession Number: {status.existingCopy.accession_number}
                  </p>
                  <Badge variant="warning">Already Registered</Badge>
                </div>
                <p className="mt-1 text-sm font-medium text-[#0F172A]">
                  {status.existingCopy.book?.title ?? "Untitled Record"}
                </p>
                <p className="mt-0.5 text-xs text-amber-900/80">
                  ISBN: {status.existingCopy.book?.isbn_13 || "None"} · Dept:{" "}
                  {status.existingCopy.department || "Unassigned"} · Location:{" "}
                  {status.existingCopy.location || "Unassigned"} · Entry:{" "}
                  {status.existingCopy.date_of_entry}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button asChild size="sm" variant="outline">
                  <Link href={`/books/${status.existingCopy.id}`}>
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Open Existing Record</span>
                  </Link>
                </Button>
                {!status.confirmOverwrite ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      onStatusChange({
                        ...status,
                        confirmOverwrite: true,
                      })
                    }
                  >
                    Confirm Update Existing Copy
                  </Button>
                ) : (
                  <Badge variant="success">Overwrite Confirmed</Badge>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
