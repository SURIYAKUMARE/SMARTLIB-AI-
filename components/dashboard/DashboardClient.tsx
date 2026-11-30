"use client";

import * as React from "react";
import Link from "next/link";
import {
  ScanBarcode,
  BookOpen,
  Hash,
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  Clock,
  AlertTriangle,
  FileSpreadsheet,
  Layers,
  Loader2,
  ArrowRight,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { DashboardStatsResponse } from "@/types";

export function DashboardClient() {
  const [stats, setStats] = React.useState<DashboardStatsResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    fetch("/api/dashboard/stats", { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) {
          throw new Error(body.error ?? `HTTP ${res.status}`);
        }
        if (active) setStats(body as DashboardStatsResponse);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load dashboard statistics.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const maxDeptCount = Math.max(
    1,
    ...(stats?.departmentDistribution.map((d) => d.count) ?? [1])
  );

  return (
    <div className="space-y-6">
      {/* Header Row with Prominent Scan CTA */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">
            Library Digitization Overview
          </h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Real-time inventory, barcode verification, and Excel export metrics from PostgreSQL.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button asChild variant="outline">
            <Link href="/bulk-entry">
              <Layers className="h-4 w-4 text-[#065F46]" />
              <span>Bulk Entry Mode</span>
            </Link>
          </Button>
          <Button asChild size="lg">
            <Link href="/scan">
              <ScanBarcode className="h-5 w-5" />
              <span>Scan New Book</span>
            </Link>
          </Button>
        </div>
      </div>

      {loading && (
        <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-6 text-sm text-[#64748B]">
          <Loader2 className="h-4 w-4 animate-spin text-[#065F46]" />
          <span>Loading live database metrics...</span>
        </div>
      )}

      {!loading && error && (
        <Card className="border-amber-200 bg-amber-50/50">
          <CardContent className="p-5 text-sm text-amber-950">
            <p className="font-semibold">Live Metrics Unavailable</p>
            <p className="mt-1 text-xs text-amber-900/80">{error}</p>
          </CardContent>
        </Card>
      )}

      {!loading && stats && (
        <>
          {/* 7 Real KPI Cards */}
          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-4 lg:grid-cols-7">
            {[
              {
                label: "Total Books",
                value: stats.totalBooks,
                icon: BookOpen,
                tone: "text-[#065F46]",
              },
              {
                label: "Unique ISBNs",
                value: stats.totalUniqueIsbns,
                icon: Hash,
                tone: "text-[#0F172A]",
              },
              {
                label: "Scanned Today",
                value: stats.scannedToday,
                icon: CalendarDays,
                tone: "text-[#065F46]",
              },
              {
                label: "This Week",
                value: stats.scannedThisWeek,
                icon: CalendarRange,
                tone: "text-[#0F172A]",
              },
              {
                label: "Verified",
                value: stats.verifiedBooks,
                icon: CheckCircle2,
                tone: "text-[#16A34A]",
              },
              {
                label: "Pending Verify",
                value: stats.pendingVerification,
                icon: Clock,
                tone: "text-[#D97706]",
              },
              {
                label: "Unmatched",
                value: stats.unmatchedBarcodes,
                icon: AlertTriangle,
                tone: "text-[#DC2626]",
              },
            ].map((kpi) => {
              const Icon = kpi.icon;
              return (
                <Card key={kpi.label}>
                  <CardContent className="p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
                        {kpi.label}
                      </span>
                      <Icon className={`h-4 w-4 ${kpi.tone}`} />
                    </div>
                    <p className={`mt-2 text-2xl font-bold tabular-nums ${kpi.tone}`}>
                      {kpi.value.toLocaleString()}
                    </p>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            {/* Department-wise Distribution */}
            <Card>
              <CardHeader>
                <CardTitle>Department Distribution</CardTitle>
                <CardDescription>Physical copies grouped by department</CardDescription>
              </CardHeader>
              <CardContent>
                {stats.departmentDistribution.length === 0 ? (
                  <p className="py-6 text-center text-xs text-[#64748B]">
                    No books catalogued yet. Scan your first book to populate department
                    statistics.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {stats.departmentDistribution.map((dept) => {
                      const pct = Math.round((dept.count / maxDeptCount) * 100);
                      return (
                        <div key={dept.department} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-[#0F172A] truncate">
                              {dept.department}
                            </span>
                            <span className="font-mono font-semibold tabular-nums text-[#64748B]">
                              {dept.count}
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                            <div
                              className="h-full rounded-full bg-[#065F46]"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Recent Scanning Activity */}
            <Card className="lg:col-span-2">
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>Recent Scanning Activity</CardTitle>
                  <CardDescription>Latest barcode captures &amp; lookup outcomes</CardDescription>
                </div>
                <Button asChild size="sm" variant="ghost">
                  <Link href="/history">
                    <span>View All</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </Button>
              </CardHeader>
              <CardContent>
                {stats.recentScans.length === 0 ? (
                  <p className="py-8 text-center text-xs text-[#64748B]">
                    No scan events recorded yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-100 text-[#64748B]">
                        <tr>
                          <th className="pb-2">Accession #</th>
                          <th className="pb-2">Barcode / ISBN</th>
                          <th className="pb-2">Title</th>
                          <th className="pb-2">Mode</th>
                          <th className="pb-2">Result</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {stats.recentScans.map((scan) => (
                          <tr key={scan.id}>
                            <td className="py-2.5 font-mono font-semibold">
                              {scan.accession_number || "—"}
                            </td>
                            <td className="py-2.5 font-mono text-[#64748B]">
                              {scan.normalized_isbn_13 || scan.raw_barcode}
                            </td>
                            <td className="py-2.5 max-w-[200px] truncate">
                              {scan.book_title || "—"}
                            </td>
                            <td className="py-2.5 uppercase text-[#64748B]">{scan.scanner_mode}</td>
                            <td className="py-2.5">
                              <Badge
                                variant={
                                  scan.scan_result === "saved" || scan.scan_result === "matched"
                                    ? "success"
                                    : scan.scan_result === "not_found"
                                      ? "warning"
                                      : "error"
                                }
                              >
                                {scan.scan_result}
                              </Badge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Recent Excel Exports */}
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <FileSpreadsheet className="h-4 w-4 text-[#065F46]" />
                  <span>Recent Excel Exports</span>
                </CardTitle>
                <CardDescription>
                  Completed workbooks generated using the original 24-column template
                </CardDescription>
              </div>
              <Button asChild size="sm" variant="outline">
                <Link href="/export">Open Export</Link>
              </Button>
            </CardHeader>
            <CardContent>
              {stats.recentExports.length === 0 ? (
                <p className="py-4 text-center text-xs text-[#64748B]">
                  No Excel exports generated yet.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {stats.recentExports.map((exp) => (
                    <div
                      key={exp.id}
                      className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-mono font-semibold text-[#0F172A]">
                          {exp.filename}
                        </p>
                        <p className="text-[#64748B]">
                          Scope: {exp.filter_type} ·{" "}
                          {new Date(exp.created_at).toLocaleDateString()}
                        </p>
                      </div>
                      <Badge variant="default" className="tabular-nums shrink-0">
                        {exp.record_count} rows
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
