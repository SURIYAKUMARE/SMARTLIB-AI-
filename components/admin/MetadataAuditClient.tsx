"use client";

import * as React from "react";
import Link from "next/link";
import {
  ShieldAlert,
  RefreshCw,
  CheckCircle2,
  Loader2,
  AlertTriangle,
  ExternalLink,
  ArrowRight,
  Sparkles,
  Check,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import type {
  ExcelBookEntry,
  MetadataAuditFlaggedRecord,
  MetadataAuditIssueCode,
  MetadataAuditProposal,
} from "@/types";

const ISSUE_LABELS: Record<MetadataAuditIssueCode, string> = {
  author_as_title: "Author in Title",
  duplicate_authors: "Duplicate Authors",
  missing_title: "Missing Title",
  untitled_placeholder: "Placeholder Title",
  invalid_isbn: "Invalid ISBN",
  isbn_in_title: "ISBN in Title",
  conflicting_edition: "Edition/Year Conflict",
  publisher_as_author: "Publisher in Author",
  year_in_author: "Year in Author",
  outdated_extraction_version: "Legacy AI Version",
};

interface AuditResponse {
  totalScanned: number;
  flaggedCount: number;
  highSeverityCount: number;
  outdatedCount: number;
  records: MetadataAuditFlaggedRecord[];
}

export function MetadataAuditClient() {
  const { toast } = useToast();
  const [loading, setLoading] = React.useState(true);
  const [filterMode, setFilterMode] = React.useState<"all" | "high_med" | "outdated">("all");
  const [auditData, setAuditData] = React.useState<AuditResponse>({
    totalScanned: 0,
    flaggedCount: 0,
    highSeverityCount: 0,
    outdatedCount: 0,
    records: [],
  });

  const [reanalyzingId, setReanalyzingId] = React.useState<string | null>(null);
  const [applyingId, setApplyingId] = React.useState<string | null>(null);
  const [activeProposal, setActiveProposal] = React.useState<MetadataAuditProposal | null>(null);
  const [editableProposed, setEditableProposed] = React.useState<ExcelBookEntry | null>(null);

  const loadAudit = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/metadata-audit?limit=250", {
        cache: "no-store",
      });
      const json = (await res.json()) as AuditResponse & { error?: string };
      if (!res.ok) {
        toast({
          title: "Metadata Audit unavailable",
          description: json.error ?? "Administrator permissions required.",
          variant: "error",
        });
        return;
      }
      setAuditData({
        totalScanned: json.totalScanned ?? 0,
        flaggedCount: json.flaggedCount ?? 0,
        highSeverityCount: json.highSeverityCount ?? 0,
        outdatedCount: json.outdatedCount ?? 0,
        records: json.records ?? [],
      });
    } catch {
      toast({
        title: "Network error",
        description: "Could not load metadata audit scan.",
        variant: "error",
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  React.useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const handleReanalyze = async (copyId: string) => {
    setReanalyzingId(copyId);
    try {
      const res = await fetch("/api/admin/metadata-audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reanalyze", copyId }),
      });
      const json = (await res.json()) as { proposal?: MetadataAuditProposal; error?: string };
      if (!res.ok || !json.proposal) {
        toast({
          title: "Re-analysis failed",
          description: json.error ?? "Unable to verify against online sources.",
          variant: "error",
        });
        return;
      }
      setActiveProposal(json.proposal);
      setEditableProposed({ ...json.proposal.proposedEntry });
    } catch {
      toast({
        title: "Network error",
        description: "Failed to run audit re-analysis.",
        variant: "error",
      });
    } finally {
      setReanalyzingId(null);
    }
  };

  const handleApplyApproval = async () => {
    if (!activeProposal || !editableProposed) return;
    const targetRecord = auditData.records.find((r) => r.copyId === activeProposal.copyId);
    setApplyingId(activeProposal.copyId);
    try {
      const res = await fetch("/api/admin/metadata-audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply",
          copyId: activeProposal.copyId,
          approvedEntry: {
            title: editableProposed.title,
            subTitle: editableProposed.subTitle,
            author1: editableProposed.author1,
            auth2: editableProposed.auth2,
            auth3: editableProposed.auth3,
            page: editableProposed.page,
            edition: editableProposed.edition,
            volume: editableProposed.volume,
            isbn13: editableProposed.isbn13,
            publisherName: editableProposed.publisherName,
            publisherYear: editableProposed.publisherYear,
            publisherPlace: editableProposed.publisherPlace,
            subjectName: editableProposed.subjectName,
            keyword: editableProposed.keyword,
          },
          extraAuthors: targetRecord?.extraAuthors ?? [],
        }),
      });
      const json = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !json.success) {
        toast({
          title: "Could not apply correction",
          description: json.error ?? "Save rejected by server.",
          variant: "error",
        });
        return;
      }
      toast({
        title: "Approved Correction Saved",
        description: `Record #${activeProposal.accessionNumber} updated & added to Permanent Correction Memory.`,
        variant: "success",
      });
      setActiveProposal(null);
      setEditableProposed(null);
      await loadAudit();
    } catch {
      toast({
        title: "Network error",
        description: "Failed to save approved correction.",
        variant: "error",
      });
    } finally {
      setApplyingId(null);
    }
  };

  const visibleRecords = React.useMemo(() => {
    if (filterMode === "high_med") {
      return auditData.records.filter((r) =>
        r.issues.some((i) => i.severity === "high" || i.severity === "medium")
      );
    }
    if (filterMode === "outdated") {
      return auditData.records.filter((r) =>
        r.issues.some((i) => i.code === "outdated_extraction_version")
      );
    }
    return auditData.records;
  }, [auditData.records, filterMode]);

  return (
    <div className="space-y-4">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="text-xs text-[#64748B]">Catalogue Scanned</p>
          <p className="mt-1 text-2xl font-bold text-[#0F172A]">{auditData.totalScanned}</p>
        </div>
        <div className="rounded-xl border border-red-200 bg-red-50/60 p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="text-xs text-red-900">High-Priority Anomalies</p>
          <p className="mt-1 text-2xl font-bold text-red-900">{auditData.highSeverityCount}</p>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="text-xs text-amber-900">Total Flagged Records</p>
          <p className="mt-1 text-2xl font-bold text-amber-950">{auditData.flaggedCount}</p>
        </div>
        <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <p className="text-xs text-sky-900">Older Extraction Version</p>
          <p className="mt-1 text-2xl font-bold text-sky-950">{auditData.outdatedCount}</p>
        </div>
      </div>

      {/* Filter & Refresh Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={filterMode === "all" ? "default" : "outline"}
            onClick={() => setFilterMode("all")}
          >
            All Flagged ({auditData.flaggedCount})
          </Button>
          <Button
            type="button"
            size="sm"
            variant={filterMode === "high_med" ? "default" : "outline"}
            onClick={() => setFilterMode("high_med")}
          >
            Metadata Anomalies Only
          </Button>
          <Button
            type="button"
            size="sm"
            variant={filterMode === "outdated" ? "default" : "outline"}
            onClick={() => setFilterMode("outdated")}
          >
            Outdated Pipeline ({auditData.outdatedCount})
          </Button>
        </div>

        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={() => void loadAudit()}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Rescan Catalogue</span>
        </Button>
      </div>

      {/* Side-by-Side Proposal Modal / Drawer */}
      {activeProposal && editableProposed && (
        <div className="rounded-xl border-2 border-[#065F46] bg-white p-4 shadow-md space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#065F46]" />
                <h2 className="text-base font-bold text-[#0F172A]">
                  Side-by-Side Correction Review — Accession #{activeProposal.accessionNumber}
                </h2>
                <Badge variant="info">Administrator Approval Required</Badge>
              </div>
              <p className="mt-1 text-xs text-[#64748B]">
                Library-owned fields (Accession Number, Purchase Price, Call Number, Department,
                Location, Bill Number/Date) are strictly preserved.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setActiveProposal(null);
                setEditableProposed(null);
              }}
            >
              <X className="h-4 w-4" />
              <span>Dismiss</span>
            </Button>
          </div>

          {activeProposal.changedFields.length === 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
              Online verification found no automatic field replacements beyond the existing values.
              You may still edit any bibliographic field below before approving &amp; stamping the
              latest extraction version.
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-[#0F172A]">
                Detected Field Differences ({activeProposal.changedFields.length}):
              </p>
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[#475569]">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Field</th>
                      <th className="px-3 py-2 font-semibold">Current Value</th>
                      <th className="px-3 py-2 font-semibold">Proposed Value</th>
                      <th className="px-3 py-2 font-semibold">Supporting Evidence</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeProposal.changedFields.map((cf) => (
                      <tr key={cf.field} className="bg-white">
                        <td className="px-3 py-2 font-medium text-[#0F172A]">{cf.label}</td>
                        <td className="px-3 py-2 text-red-700 line-through">
                          {cf.oldValue || "(blank)"}
                        </td>
                        <td className="px-3 py-2 font-semibold text-[#065F46]">
                          <span className="inline-flex items-center gap-1">
                            <ArrowRight className="h-3 w-3 text-slate-400" />
                            {cf.proposedValue || "(blank)"}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-[#475569]">
                          <span>{cf.evidence}</span>
                          {cf.sourceUrl && (
                            <a
                              href={cf.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="ml-2 inline-flex items-center gap-0.5 text-[#065F46] hover:underline"
                            >
                              Source
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Editable Verification Fields before Approve */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 bg-slate-50/70 rounded-lg p-3 border border-slate-200">
            <div>
              <label className="text-[11px] font-medium text-[#475569]">Approved Title</label>
              <Input
                value={editableProposed.title}
                onChange={(e) =>
                  setEditableProposed((p) => (p ? { ...p, title: e.target.value } : p))
                }
              />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#475569]">Sub-Title</label>
              <Input
                value={editableProposed.subTitle}
                onChange={(e) =>
                  setEditableProposed((p) => (p ? { ...p, subTitle: e.target.value } : p))
                }
              />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#475569]">Author 1</label>
              <Input
                value={editableProposed.author1}
                onChange={(e) =>
                  setEditableProposed((p) => (p ? { ...p, author1: e.target.value } : p))
                }
              />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#475569]">Auth 2</label>
              <Input
                value={editableProposed.auth2}
                onChange={(e) =>
                  setEditableProposed((p) => (p ? { ...p, auth2: e.target.value } : p))
                }
              />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#475569]">Auth 3</label>
              <Input
                value={editableProposed.auth3}
                onChange={(e) =>
                  setEditableProposed((p) => (p ? { ...p, auth3: e.target.value } : p))
                }
              />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#475569]">Publisher Name</label>
              <Input
                value={editableProposed.publisherName}
                onChange={(e) =>
                  setEditableProposed((p) => (p ? { ...p, publisherName: e.target.value } : p))
                }
              />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#475569]">Edition</label>
              <Input
                value={editableProposed.edition}
                onChange={(e) =>
                  setEditableProposed((p) => (p ? { ...p, edition: e.target.value } : p))
                }
              />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#475569]">Publisher Year</label>
              <Input
                value={editableProposed.publisherYear}
                onChange={(e) =>
                  setEditableProposed((p) => (p ? { ...p, publisherYear: e.target.value } : p))
                }
              />
            </div>
            <div>
              <label className="text-[11px] font-medium text-[#475569]">ISBN 13</label>
              <Input
                value={editableProposed.isbn13}
                onChange={(e) =>
                  setEditableProposed((p) => (p ? { ...p, isbn13: e.target.value } : p))
                }
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setActiveProposal(null);
                setEditableProposed(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={applyingId === activeProposal.copyId || !editableProposed.title.trim()}
              onClick={() => void handleApplyApproval()}
            >
              {applyingId === activeProposal.copyId ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Check className="h-4 w-4" />
              )}
              <span>Approve &amp; Save Correction</span>
            </Button>
          </div>
        </div>
      )}

      {/* Flagged Records Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#64748B]">
            <Loader2 className="h-4 w-4 animate-spin text-[#065F46]" />
            <span>Scanning library catalogue for metadata anomalies...</span>
          </div>
        ) : visibleRecords.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center px-4">
            <CheckCircle2 className="h-8 w-8 text-[#065F46]" />
            <p className="text-sm font-semibold text-[#0F172A]">
              No matching anomalies detected
            </p>
            <p className="text-xs text-[#64748B]">
              All scanned records pass Title/Author/Publisher/ISBN sanity and version checks.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[#475569]">
                <tr>
                  <th className="px-3.5 py-2.5 font-semibold">Accession #</th>
                  <th className="px-3.5 py-2.5 font-semibold">Current Title &amp; Authors</th>
                  <th className="px-3.5 py-2.5 font-semibold">ISBN / Publisher / Edition</th>
                  <th className="px-3.5 py-2.5 font-semibold">Detected Issues</th>
                  <th className="px-3.5 py-2.5 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleRecords.map((rec) => (
                  <tr key={rec.copyId} className="hover:bg-slate-50/70">
                    <td className="px-3.5 py-3 align-top font-mono font-semibold text-[#0F172A]">
                      <div>{rec.accessionNumber}</div>
                      <Link
                        href={`/books/${rec.copyId}`}
                        className="mt-1 inline-block text-[11px] font-sans font-medium text-[#065F46] hover:underline"
                      >
                        Open Record
                      </Link>
                    </td>
                    <td className="px-3.5 py-3 align-top max-w-xs">
                      <p className="font-semibold text-[#0F172A]">
                        {rec.currentEntry.title || "(missing title)"}
                      </p>
                      <p className="mt-0.5 text-[#475569]">
                        {[
                          rec.currentEntry.author1,
                          rec.currentEntry.auth2,
                          rec.currentEntry.auth3,
                        ]
                          .filter(Boolean)
                          .join(", ") || "(no authors)"}
                      </p>
                    </td>
                    <td className="px-3.5 py-3 align-top text-[#475569]">
                      <div>ISBN: {rec.currentEntry.isbn13 || "—"}</div>
                      <div>Pub: {rec.currentEntry.publisherName || "—"}</div>
                      <div>
                        Ed: {rec.currentEntry.edition || "—"} • Yr:{" "}
                        {rec.currentEntry.publisherYear || "—"}
                      </div>
                    </td>
                    <td className="px-3.5 py-3 align-top space-y-1">
                      <div className="flex flex-wrap gap-1">
                        {rec.issues.map((iss, idx) => (
                          <Badge
                            key={`${iss.code}-${idx}`}
                            variant={
                              iss.severity === "high"
                                ? "error"
                                : iss.severity === "medium"
                                  ? "warning"
                                  : "secondary"
                            }
                            className="text-[10px]"
                          >
                            {iss.severity === "high" && (
                              <AlertTriangle className="h-2.5 w-2.5 mr-1" />
                            )}
                            {ISSUE_LABELS[iss.code] ?? iss.code}
                          </Badge>
                        ))}
                      </div>
                      <p className="text-[11px] text-[#64748B]">
                        {rec.issues[0]?.message}
                      </p>
                    </td>
                    <td className="px-3.5 py-3 align-top text-right">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={reanalyzingId === rec.copyId}
                        onClick={() => void handleReanalyze(rec.copyId)}
                      >
                        {reanalyzingId === rec.copyId ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ShieldAlert className="h-3.5 w-3.5 text-[#065F46]" />
                        )}
                        <span>Re-Analyze &amp; Review</span>
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
