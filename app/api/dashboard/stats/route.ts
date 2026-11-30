import { NextResponse } from "next/server";
import { getAuthenticatedContext } from "@/lib/auth/session";
import { getCurrentDateInTimezone } from "@/lib/excel/constants";
import type { DashboardStatsResponse, ScanHistoryItem } from "@/types";

export async function GET() {
  const auth = await getAuthenticatedContext();
  if (!auth.ok) return auth.response;

  const { supabase } = auth.ctx;

  const { data: libSettings } = await supabase
    .from("user_settings")
    .select("default_timezone")
    .eq("scope", "library")
    .maybeSingle();

  const timezone = libSettings?.default_timezone || "Asia/Kolkata";
  const todayStr = getCurrentDateInTimezone(timezone);

  const weekAgoDate = new Date();
  weekAgoDate.setDate(weekAgoDate.getDate() - 7);
  const weekAgoIso = weekAgoDate.toISOString();

  const [
    totalCopiesRes,
    uniqueIsbnsRes,
    verifiedRes,
    pendingRes,
    unmatchedRes,
    scannedTodayRes,
    scannedWeekRes,
    deptRes,
    recentScansRes,
    recentExportsRes,
  ] = await Promise.all([
    supabase.from("book_copies").select("id", { count: "exact", head: true }),
    supabase
      .from("books")
      .select("isbn_13", { count: "exact", head: true })
      .not("isbn_13", "is", null)
      .neq("isbn_13", ""),
    supabase
      .from("book_copies")
      .select("id", { count: "exact", head: true })
      .eq("verification_status", "verified"),
    supabase
      .from("book_copies")
      .select("id", { count: "exact", head: true })
      .eq("verification_status", "pending_verification"),
    supabase
      .from("scan_history")
      .select("id", { count: "exact", head: true })
      .in("scan_result", ["not_found", "unmapped_barcode", "invalid_barcode"]),
    supabase
      .from("book_copies")
      .select("id", { count: "exact", head: true })
      .eq("date_of_entry", todayStr),
    supabase
      .from("scan_history")
      .select("id", { count: "exact", head: true })
      .gte("scanned_at", weekAgoIso),
    supabase.from("book_copies").select("department").limit(5000),
    supabase
      .from("scan_history")
      .select("*, staff:profiles!scan_history_scanned_by_fkey(full_name, email)")
      .order("scanned_at", { ascending: false })
      .limit(10),
    supabase
      .from("export_history")
      .select("id, filename, filter_type, record_count, created_at")
      .order("created_at", { ascending: false })
      .limit(6),
  ]);

  const deptCounts = new Map<string, number>();
  for (const row of deptRes.data ?? []) {
    const dept = (row.department as string | null)?.trim() || "Unassigned";
    deptCounts.set(dept, (deptCounts.get(dept) ?? 0) + 1);
  }

  const departmentDistribution = Array.from(deptCounts.entries())
    .map(([department, count]) => ({ department, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  const recentScans: ScanHistoryItem[] = (recentScansRes.data ?? []).map((row) => {
    const staff = (row as unknown as { staff?: { full_name?: string; email?: string } | null })
      .staff;
    return {
      ...(row as ScanHistoryItem),
      staff_name: staff?.full_name || staff?.email || "Staff",
    };
  });

  const payload: DashboardStatsResponse = {
    configured: true,
    totalBooks: totalCopiesRes.count ?? 0,
    totalUniqueIsbns: uniqueIsbnsRes.count ?? 0,
    scannedToday: scannedTodayRes.count ?? 0,
    scannedThisWeek: scannedWeekRes.count ?? 0,
    verifiedBooks: verifiedRes.count ?? 0,
    pendingVerification: pendingRes.count ?? 0,
    unmatchedBarcodes: unmatchedRes.count ?? 0,
    departmentDistribution,
    recentScans,
    recentExports: recentExportsRes.data ?? [],
  };

  return NextResponse.json(payload);
}
