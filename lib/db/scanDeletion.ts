import type { SupabaseClient } from "@supabase/supabase-js";

export interface DeleteScanHistoryResult {
  deletedCount: number;
  deletedIds: string[];
}

const RLS_MIGRATION_HINT =
  "Permission denied by database RLS policy while deleting scan history. Apply supabase/migrations/007_scan_history_delete_policy.sql in your Supabase SQL Editor.";

/**
 * Deletes selected scan history rows by ID with audit logging and RLS zero-delete verification.
 */
export async function deleteScanHistoryByIds(
  supabase: SupabaseClient,
  userId: string | null,
  ids: string[]
): Promise<{ error?: string; statusCode?: number; result?: DeleteScanHistoryResult }> {
  const uniqueIds = Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { result: { deletedCount: 0, deletedIds: [] } };
  }

  const { data: existingRows, error: fetchErr } = await supabase
    .from("scan_history")
    .select("id")
    .in("id", uniqueIds);

  if (fetchErr) {
    return { error: fetchErr.message, statusCode: 500 };
  }

  const existingIds = ((existingRows ?? []) as Array<{ id: string }>).map((r) => r.id);
  if (existingIds.length === 0) {
    return { result: { deletedCount: 0, deletedIds: [] } };
  }

  const { error: delErr, count: delCount } = await supabase
    .from("scan_history")
    .delete({ count: "exact" })
    .in("id", existingIds);

  if (delErr) {
    const isRls =
      delErr.code === "42501" || /row-level security|permission denied/i.test(delErr.message);
    return {
      error: isRls ? RLS_MIGRATION_HINT : delErr.message,
      statusCode: isRls ? 403 : 500,
    };
  }

  if (typeof delCount === "number" && delCount === 0) {
    return { error: RLS_MIGRATION_HINT, statusCode: 403 };
  }

  const actualDeleted = typeof delCount === "number" ? delCount : existingIds.length;

  await supabase.from("audit_logs").insert({
    actor_id: userId,
    action: actualDeleted === 1 ? "delete_scan_history" : "bulk_delete_scan_history",
    entity_type: "scan_history",
    entity_id: existingIds.length === 1 ? existingIds[0] : "batch",
    details: { deleted_count: actualDeleted },
  });

  return {
    result: {
      deletedCount: actualDeleted,
      deletedIds: existingIds,
    },
  };
}

/**
 * Clears all scan_history rows cleanly with count tracking, RLS check, and audit log.
 */
export async function deleteAllScanHistory(
  supabase: SupabaseClient,
  userId: string | null
): Promise<{ error?: string; statusCode?: number; deletedCount?: number }> {
  const { count: beforeCount, error: countErr } = await supabase
    .from("scan_history")
    .select("id", { count: "exact", head: true });

  if (countErr) {
    return { error: countErr.message, statusCode: 500 };
  }

  if (!beforeCount || beforeCount === 0) {
    return { deletedCount: 0 };
  }

  const { error: delErr, count: delCount } = await supabase
    .from("scan_history")
    .delete({ count: "exact" })
    .not("id", "is", null);

  if (delErr) {
    const isRls =
      delErr.code === "42501" || /row-level security|permission denied/i.test(delErr.message);
    return {
      error: isRls ? RLS_MIGRATION_HINT : delErr.message,
      statusCode: isRls ? 403 : 500,
    };
  }

  if (typeof delCount === "number" && delCount === 0) {
    return { error: RLS_MIGRATION_HINT, statusCode: 403 };
  }

  const actualDeleted = typeof delCount === "number" ? delCount : beforeCount;

  await supabase.from("audit_logs").insert({
    actor_id: userId,
    action: "delete_all_scan_history",
    entity_type: "scan_history",
    entity_id: "all",
    details: { deleted_count: actualDeleted },
  });

  return { deletedCount: actualDeleted };
}
