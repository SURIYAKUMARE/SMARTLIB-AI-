"use client";

import * as React from "react";
import {
  Sparkles,
  Radar,
  CheckCircle2,
  Camera,
  Loader2,
  AlertCircle,
  RotateCw,
  ExternalLink,
  Save,
  ArrowRightCircle,
  FileText,
  Receipt,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { computeDataCompletionSummary } from "@/services/missingFieldAssistant";
import type {
  ExcelBookEntry,
  FieldProvenance,
  MetadataSource,
  OcrPageType,
  SourceReference,
  VerificationStatus,
} from "@/types";

export function DataCompletionDashboard({
  entry,
  fieldSources,
  fieldProvenance = {},
  sourceReferences = [],
  verificationStatus,
  notApplicableFields = [],
  researchingMissing = false,
  deepResearching = false,
  saving = false,
  onFindMissingDetails,
  onDeepResearch,
  onRetryFailedSources,
  onRequestPhotoCapture,
  onVerifyAndSave,
  onSaveAndNext,
}: {
  entry: ExcelBookEntry;
  fieldSources: Record<string, MetadataSource | "manual">;
  fieldProvenance?: Record<string, FieldProvenance>;
  sourceReferences?: SourceReference[];
  verificationStatus: VerificationStatus;
  notApplicableFields?: string[];
  researchingMissing?: boolean;
  deepResearching?: boolean;
  saving?: boolean;
  onFindMissingDetails: (missingLabels: string[]) => void;
  onDeepResearch: () => void;
  onRetryFailedSources?: () => void;
  onRequestPhotoCapture?: (pageType: OcrPageType) => void;
  onVerifyAndSave?: () => void;
  onSaveAndNext?: () => void;
}) {
  const [showSourcesDrawer, setShowSourcesDrawer] = React.useState(false);
  const summary = React.useMemo(
    () =>
      computeDataCompletionSummary({
        entry,
        fieldSources,
        fieldProvenance,
        verificationStatus,
        notApplicableFields,
      }),
    [entry, fieldProvenance, fieldSources, notApplicableFields, verificationStatus]
  );

  const missingLabels = summary.recommendations.map((r) => r.label);

  return (
    <div className="rounded-xl border border-emerald-200 bg-white p-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-[#0F172A]">
              Data Completion Dashboard (24 Excel Fields)
            </h3>
            <Badge
              variant={summary.completionPercentage >= 85 ? "success" : "info"}
              className="text-xs"
            >
              {summary.completionPercentage}% Applicable Complete
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-[#64748B]">
            Real field completion across applicable columns — missing fields remain blank until
            verified or marked Not Applicable (N/A).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={researchingMissing || deepResearching || summary.missingCount === 0}
            onClick={() => onFindMissingDetails(missingLabels)}
          >
            {researchingMissing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-[#065F46]" />
            )}
            <span>Find Missing Details</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={deepResearching || researchingMissing}
            onClick={onDeepResearch}
          >
            {deepResearching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Radar className="h-3.5 w-3.5 text-[#065F46]" />
            )}
            <span>Deep AI Research</span>
          </Button>
          {onRetryFailedSources && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={deepResearching || researchingMissing}
              onClick={onRetryFailedSources}
            >
              <RotateCw className="h-3.5 w-3.5" />
              <span>Retry Failed Sources</span>
            </Button>
          )}
          {onRequestPhotoCapture && (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onRequestPhotoCapture("front_cover")}
              >
                <Camera className="h-3.5 w-3.5" />
                <span>Scan Book Photos</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onRequestPhotoCapture("copyright_page")}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>Scan Copyright Page</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onRequestPhotoCapture("purchase_invoice")}
              >
                <Receipt className="h-3.5 w-3.5" />
                <span>Scan Purchase Invoice</span>
              </Button>
            </>
          )}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setShowSourcesDrawer((v) => !v)}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>View Information Sources ({sourceReferences.length})</span>
          </Button>
          {onVerifyAndSave && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={onVerifyAndSave}
            >
              <Save className="h-3.5 w-3.5 text-[#065F46]" />
              <span>Verify and Save</span>
            </Button>
          )}
          {onSaveAndNext && (
            <Button
              type="button"
              size="sm"
              disabled={saving}
              onClick={onSaveAndNext}
            >
              <span>Save and Scan Next</span>
              <ArrowRightCircle className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>

      {showSourcesDrawer && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5 text-xs">
          <p className="font-semibold text-[#0F172A]">
            Verified &amp; Grounded Information Sources
          </p>
          {sourceReferences.length === 0 ? (
            <p className="text-[#64748B]">
              No external URLs recorded yet for this book. Run Find Missing Details or Deep AI Research.
            </p>
          ) : (
            <ul className="space-y-1">
              {sourceReferences.map((ref, idx) => (
                <li
                  key={`${ref.provider}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded bg-white px-2.5 py-1.5 border border-slate-200"
                >
                  <span className="text-[#0F172A] truncate">
                    <strong className="text-[#065F46] uppercase text-[10px] mr-1.5">
                      {ref.provider}
                    </strong>
                    {ref.title || ref.label}
                  </span>
                  {ref.url && (
                    <a
                      href={ref.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#065F46] hover:underline font-medium shrink-0"
                    >
                      Open Source
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <p className="text-[11px] text-[#64748B]">Total Excel</p>
          <p className="text-base font-bold text-[#0F172A]">{summary.totalFields}</p>
        </div>
        <div className="rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2">
          <p className="text-[11px] text-sky-900">Auto-Retrieved</p>
          <p className="text-base font-bold text-sky-950">{summary.autoRetrievedCount}</p>
        </div>
        <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2">
          <p className="text-[11px] text-[#065F46]">Verified</p>
          <p className="text-base font-bold text-[#065F46]">{summary.verifiedCount}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <p className="text-[11px] text-[#64748B]">Manual Filled</p>
          <p className="text-base font-bold text-[#0F172A]">{summary.manualCount}</p>
        </div>
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2">
          <p className="text-[11px] text-amber-900">Missing</p>
          <p className="text-base font-bold text-amber-950">{summary.missingCount}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <p className="text-[11px] text-[#64748B]">Not Applicable</p>
          <p className="text-base font-bold text-[#0F172A]">{summary.notApplicableCount}</p>
        </div>
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2">
          <p className="text-[11px] text-[#065F46]">Completion %</p>
          <p className="text-base font-bold text-[#065F46]">{summary.completionPercentage}%</p>
        </div>
      </div>

      {/* Intelligent Missing Field Assistant (targeted single-photo hints) */}
      {summary.recommendations.length > 0 ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-950">
            <AlertCircle className="h-4 w-4 text-[#D97706] shrink-0" />
            <span>
              Intelligent Missing Field Assistant — Capture only the specific page needed:
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {summary.recommendations.map((rec) => (
              <div
                key={rec.fieldKey}
                className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs"
              >
                <span className="text-[#0F172A]">{rec.actionHint}</span>
                {rec.recommendedPhoto && onRequestPhotoCapture && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-[11px] shrink-0"
                    onClick={() => onRequestPhotoCapture(rec.recommendedPhoto!)}
                  >
                    <Camera className="h-3 w-3" />
                    <span>Capture {rec.recommendedPhoto.replace(/_/g, " ")}</span>
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-[#065F46]">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>All applicable bibliographic &amp; library fields are complete.</span>
        </div>
      )}
    </div>
  );
}
