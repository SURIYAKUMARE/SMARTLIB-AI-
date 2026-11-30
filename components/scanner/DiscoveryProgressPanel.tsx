"use client";

import * as React from "react";
import {
  CheckCircle2,
  Loader2,
  AlertTriangle,
  XCircle,
  PauseCircle,
  SkipForward,
  StopCircle,
  RotateCw,
  Camera,
  FileEdit,
  ExternalLink,
  BookOpen,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type {
  AiOperatingMode,
  DiscoveryStageStatus,
  ProviderRunState,
  SourceReference,
} from "@/types";

const STATE_BADGE: Record<
  ProviderRunState,
  {
    label: string;
    variant: "success" | "warning" | "error" | "secondary" | "info";
  }
> = {
  waiting: { label: "Waiting", variant: "secondary" },
  searching: { label: "Searching", variant: "info" },
  found: { label: "Found", variant: "success" },
  partial_match: { label: "Partial Match", variant: "warning" },
  not_found: { label: "Not Found", variant: "secondary" },
  unavailable: { label: "Unavailable", variant: "secondary" },
  api_error: { label: "API Error", variant: "error" },
  skipped: { label: "Skipped", variant: "secondary" },
};

function StateIcon({ state }: { state: ProviderRunState }) {
  if (state === "found") return <CheckCircle2 className="h-4 w-4 text-[#16A34A] shrink-0" />;
  if (state === "searching")
    return <Loader2 className="h-4 w-4 animate-spin text-[#065F46] shrink-0" />;
  if (state === "partial_match")
    return <AlertTriangle className="h-4 w-4 text-[#D97706] shrink-0" />;
  if (state === "api_error") return <XCircle className="h-4 w-4 text-[#DC2626] shrink-0" />;
  if (state === "skipped") return <SkipForward className="h-4 w-4 text-slate-400 shrink-0" />;
  return <PauseCircle className="h-4 w-4 text-slate-400 shrink-0" />;
}

export function DiscoveryProgressPanel({
  accessionNumber,
  rawBarcode,
  isRunning,
  stages,
  sourceReferences = [],
  operatingMode = "free",
  onStopSearch,
  onRetryFailedSources,
  onScanBookPhotos,
  onManualEntry,
}: {
  accessionNumber: string;
  rawBarcode?: string | null;
  isRunning: boolean;
  stages: DiscoveryStageStatus[];
  sourceReferences?: SourceReference[];
  operatingMode?: AiOperatingMode;
  onStopSearch: () => void;
  onRetryFailedSources: () => void;
  onScanBookPhotos: () => void;
  onManualEntry: () => void;
}) {
  const [showSources, setShowSources] = React.useState(false);

  if (stages.length === 0) return null;

  return (
    <div className="rounded-xl border border-emerald-200 bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <BookOpen className="h-4 w-4 text-[#065F46]" />
            <h3 className="text-sm font-semibold text-[#0F172A]">
              Intelligent Multi-Source Discovery Progress
            </h3>
            <Badge variant={operatingMode === "advanced_ai" ? "info" : "success"}>
              {operatingMode === "advanced_ai" ? "Advanced AI Mode" : "Free Mode"}
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-[#64748B]">
            Accession Number:{" "}
            <strong className="font-mono text-[#0F172A]">{accessionNumber}</strong>
            {rawBarcode ? (
              <>
                {" "}
                · Scanned Barcode:{" "}
                <strong className="font-mono text-[#065F46]">{rawBarcode}</strong>
              </>
            ) : null}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isRunning && (
            <Button type="button" size="sm" variant="outline" onClick={onStopSearch}>
              <StopCircle className="h-3.5 w-3.5 text-[#DC2626]" />
              <span>Stop Search</span>
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isRunning}
            onClick={onRetryFailedSources}
          >
            <RotateCw className="h-3.5 w-3.5" />
            <span>Retry Failed Sources</span>
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={onScanBookPhotos}>
            <Camera className="h-3.5 w-3.5" />
            <span>Scan Book Photos</span>
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={onManualEntry}>
            <FileEdit className="h-3.5 w-3.5" />
            <span>Manual Entry</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setShowSources((v) => !v)}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>View Sources ({sourceReferences.length})</span>
          </Button>
        </div>
      </div>

      {/* Real-time per-provider status grid */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {stages.map((st) => {
          const badgeCfg = STATE_BADGE[st.state] ?? STATE_BADGE.waiting;
          return (
            <div
              key={st.key}
              className="flex items-start justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 px-3 py-2"
            >
              <div className="flex items-start gap-2 min-w-0">
                <div className="mt-0.5">
                  <StateIcon state={st.state} />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[#0F172A] truncate">
                    {st.label}
                    {st.state === "searching" ? ` — ${st.activeLabel}` : ""}
                  </p>
                  {st.message && (
                    <p
                      className="text-[11px] text-[#64748B] truncate"
                      title={st.message}
                    >
                      {st.message}
                    </p>
                  )}
                </div>
              </div>
              <Badge variant={badgeCfg.variant} className="shrink-0 text-[10px] px-1.5 py-0">
                {badgeCfg.label}
              </Badge>
            </div>
          );
        })}
      </div>

      {/* Expandable Evidence & Source URL Drawer */}
      {showSources && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
          <p className="text-xs font-semibold text-[#0F172A]">
            Discovered Evidence &amp; Reference Sources
          </p>
          {sourceReferences.length === 0 ? (
            <p className="text-xs text-[#64748B]">
              No external URLs recorded yet for this session.
            </p>
          ) : (
            <ul className="space-y-1.5 text-xs">
              {sourceReferences.map((ref, idx) => (
                <li
                  key={`${ref.provider}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-semibold text-[#065F46] uppercase text-[10px] mr-2">
                      {ref.provider}
                    </span>
                    <span className="text-[#0F172A]">{ref.title || ref.label}</span>
                    {ref.snippet && (
                      <p className="text-[11px] text-[#64748B] truncate">{ref.snippet}</p>
                    )}
                  </div>
                  {ref.url && (
                    <a
                      href={ref.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#065F46] hover:underline shrink-0"
                    >
                      <span>Open Source</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
