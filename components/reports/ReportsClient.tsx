"use client";

import * as React from "react";
import { Download, Loader2, IndianRupee } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

interface ReportsData {
  periodMetrics: {
    todayDate: string;
    dailyCount: number;
    weeklyCount: number;
    monthlyCount: number;
    totalCopies: number;
    totalVerifiedPurchaseValue: number;
    verifiedPriceCount: number;
  };
  departmentInventory: Array<{ department: string; count: number; totalValue: number }>;
  publisherInventory: Array<{ publisher: string; count: number }>;
  locationInventory: Array<{ location: string; count: number }>;
  pendingVerification: Array<{
    id: string;
    accession_number: string;
    department: string | null;
    date_of_entry: string;
    book?: { title?: string; isbn_13?: string | null } | null;
  }>;
  pendingVerificationTotal: number;
  duplicateIsbnCopies: Array<{
    isbn13: string;
    title: string;
    copyCount: number;
    accessionNumbers: string[];
  }>;
  failedLookups: Array<{
    id: string;
    accession_number: string | null;
    raw_barcode: string;
    scanner_mode: string;
    scan_result: string;
    error_message: string | null;
    scanned_at: string;
  }>;
}

export function ReportsClient() {
  const [data, setData] = React.useState<ReportsData | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    fetch("/api/reports", { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        setData(body as ReportsData);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load reports"))
      .finally(() => setLoading(false));
  }, []);

  const downloadReport = (reportType: string) => {
    window.location.href = `/api/reports?format=xlsx&reportType=${encodeURIComponent(reportType)}`;
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-6 text-sm text-[#64748B]">
        <Loader2 className="h-4 w-4 animate-spin text-[#065F46]" />
        <span>Generating live library inventory reports...</span>
      </div>
    );
  }

  if (error || !data) {
    return (
      <Card className="border-amber-200 bg-amber-50/40">
        <CardContent className="p-5 text-sm text-amber-950">
          {error ?? "Reports unavailable."}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      {/* Entry Period & Verified Purchase Value Cards */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-5">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-[#64748B]">Daily Entries ({data.periodMetrics.todayDate})</p>
            <p className="mt-1 text-2xl font-bold tabular-nums">{data.periodMetrics.dailyCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-[#64748B]">Weekly Entries (7d)</p>
            <p className="mt-1 text-2xl font-bold tabular-nums">{data.periodMetrics.weeklyCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-[#64748B]">Monthly Entries</p>
            <p className="mt-1 text-2xl font-bold tabular-nums">{data.periodMetrics.monthlyCount}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-[#64748B]">Verified Purchase Value</p>
            <p className="mt-1 flex items-center gap-1 text-2xl font-bold tabular-nums text-[#065F46]">
              <IndianRupee className="h-5 w-5" />
              {data.periodMetrics.totalVerifiedPurchaseValue.toLocaleString(undefined, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </p>
            <p className="text-[11px] text-[#64748B]">
              From {data.periodMetrics.verifiedPriceCount} verified priced copies
            </p>
          </CardContent>
        </Card>
        <Card className="flex flex-col justify-center">
          <CardContent className="p-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => downloadReport("summary")}
              className="w-full"
            >
              <Download className="h-4 w-4" />
              <span>Summary Excel</span>
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Department, Location, Publisher Breakdowns */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Department Inventory</CardTitle>
              <CardDescription>Copy count &amp; recorded value</CardDescription>
            </div>
            <Button size="sm" variant="ghost" onClick={() => downloadReport("department")}>
              <Download className="h-4 w-4" />
            </Button>
          </CardHeader>
          <CardContent className="max-h-72 overflow-y-auto space-y-2 text-xs">
            {data.departmentInventory.length === 0 ? (
              <p className="text-[#64748B]">No data available.</p>
            ) : (
              data.departmentInventory.map((d) => (
                <div
                  key={d.department}
                  className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2"
                >
                  <span className="font-medium truncate pr-2">{d.department}</span>
                  <div className="text-right font-mono shrink-0">
                    <span className="font-bold">{d.count}</span>{" "}
                    <span className="text-[#64748B]">({d.totalValue.toFixed(2)})</span>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Location Inventory</CardTitle>
              <CardDescription>Shelves, halls &amp; stacks</CardDescription>
            </div>
            <Button size="sm" variant="ghost" onClick={() => downloadReport("location")}>
              <Download className="h-4 w-4" />
            </Button>
          </CardHeader>
          <CardContent className="max-h-72 overflow-y-auto space-y-2 text-xs">
            {data.locationInventory.length === 0 ? (
              <p className="text-[#64748B]">No data available.</p>
            ) : (
              data.locationInventory.map((l) => (
                <div
                  key={l.location}
                  className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2"
                >
                  <span className="font-medium truncate pr-2">{l.location}</span>
                  <span className="font-mono font-bold">{l.count}</span>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Publisher Inventory</CardTitle>
              <CardDescription>Top publishers in catalogue</CardDescription>
            </div>
            <Button size="sm" variant="ghost" onClick={() => downloadReport("publisher")}>
              <Download className="h-4 w-4" />
            </Button>
          </CardHeader>
          <CardContent className="max-h-72 overflow-y-auto space-y-2 text-xs">
            {data.publisherInventory.length === 0 ? (
              <p className="text-[#64748B]">No data available.</p>
            ) : (
              data.publisherInventory.slice(0, 30).map((p) => (
                <div
                  key={p.publisher}
                  className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2"
                >
                  <span className="font-medium truncate pr-2">{p.publisher}</span>
                  <span className="font-mono font-bold">{p.count}</span>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Duplicate ISBN Multi-Copy + Pending Verification + Failed Lookups */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Multi-Copy ISBN Report</CardTitle>
              <CardDescription>
                Same ISBN assigned to distinct physical Accession Numbers
              </CardDescription>
            </div>
            <Button size="sm" variant="outline" onClick={() => downloadReport("duplicate_isbn")}>
              <Download className="h-4 w-4" />
              <span>Excel</span>
            </Button>
          </CardHeader>
          <CardContent className="max-h-72 overflow-y-auto space-y-2 text-xs">
            {data.duplicateIsbnCopies.length === 0 ? (
              <p className="text-[#64748B]">No multi-copy ISBN groups yet.</p>
            ) : (
              data.duplicateIsbnCopies.map((g) => (
                <div key={g.isbn13} className="rounded-xl border border-slate-200 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold truncate">{g.title}</span>
                    <Badge variant="default">{g.copyCount} copies</Badge>
                  </div>
                  <p className="mt-1 font-mono text-[#64748B]">
                    ISBN: {g.isbn13} · Accessions: {g.accessionNumbers.join(", ")}
                  </p>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>
                Pending Verification ({data.pendingVerificationTotal})
              </CardTitle>
              <CardDescription>Copies awaiting librarian verification</CardDescription>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => downloadReport("pending_verification")}
            >
              <Download className="h-4 w-4" />
              <span>Excel</span>
            </Button>
          </CardHeader>
          <CardContent className="max-h-72 overflow-y-auto space-y-2 text-xs">
            {data.pendingVerification.length === 0 ? (
              <p className="text-[#64748B]">All registered books are verified.</p>
            ) : (
              data.pendingVerification.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50/40 px-3 py-2"
                >
                  <div className="min-w-0 pr-2">
                    <p className="font-mono font-bold text-[#0F172A]">{r.accession_number}</p>
                    <p className="truncate text-[#64748B]">{r.book?.title || "Untitled"}</p>
                  </div>
                  <span className="font-mono text-[#64748B]">{r.date_of_entry}</span>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Failed Barcode Lookups */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>Failed Barcode Lookup Report ({data.failedLookups.length})</CardTitle>
            <CardDescription>
              Unmatched, invalid, or error lookups logged without creating duplicate records
            </CardDescription>
          </div>
          <Button size="sm" variant="outline" onClick={() => downloadReport("failed_lookups")}>
            <Download className="h-4 w-4" />
            <span>Download Excel</span>
          </Button>
        </CardHeader>
        <CardContent className="max-h-64 overflow-y-auto">
          {data.failedLookups.length === 0 ? (
            <p className="text-xs text-[#64748B]">No failed lookups logged.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-100 text-[#64748B]">
                <tr>
                  <th className="pb-2">Time</th>
                  <th className="pb-2">Accession #</th>
                  <th className="pb-2">Barcode</th>
                  <th className="pb-2">Outcome</th>
                  <th className="pb-2">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.failedLookups.map((f) => (
                  <tr key={f.id}>
                    <td className="py-2 font-mono">
                      {new Date(f.scanned_at).toLocaleString()}
                    </td>
                    <td className="py-2 font-mono">{f.accession_number || "—"}</td>
                    <td className="py-2 font-mono">{f.raw_barcode}</td>
                    <td className="py-2">
                      <Badge variant="warning">{f.scan_result}</Badge>
                    </td>
                    <td className="py-2 text-[#64748B]">{f.error_message || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
