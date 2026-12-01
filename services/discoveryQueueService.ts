import type { SupabaseClient } from "@supabase/supabase-js";
import type { AiOperatingMode, BulkResearchQueueItem, DiscoverySessionSnapshot } from "@/types";

const MAX_MEMORY_JOBS = 200;
const memoryJobStore = new Map<string, DiscoverySessionSnapshot>();

export function setMemoryDiscoveryJob(snapshot: DiscoverySessionSnapshot): void {
  if (memoryJobStore.size >= MAX_MEMORY_JOBS) {
    const oldest = memoryJobStore.keys().next().value;
    if (oldest) memoryJobStore.delete(oldest);
  }
  memoryJobStore.set(snapshot.discoveryId, {
    ...snapshot,
    stages: [...snapshot.stages],
  });
}

export function getMemoryDiscoveryJob(discoveryId: string): DiscoverySessionSnapshot | null {
  return memoryJobStore.get(discoveryId) ?? null;
}

/**
 * Persists a discovery job snapshot to Supabase `discovery_jobs` so Vercel serverless calls,
 * browser refreshes, and bulk background lookups retain durable progress without data loss.
 */
export async function persistDiscoveryJob(options: {
  snapshot: DiscoverySessionSnapshot;
  accessionNumber?: string | null;
  operatingMode?: AiOperatingMode;
  actorId?: string | null;
  errorMessage?: string | null;
  supabase?: SupabaseClient | null;
}): Promise<void> {
  setMemoryDiscoveryJob(options.snapshot);
  if (!options.supabase) return;

  try {
    await options.supabase.from("discovery_jobs").upsert(
      {
        discovery_id: options.snapshot.discoveryId,
        accession_number: options.accessionNumber ?? null,
        raw_barcode: options.snapshot.barcode,
        status: options.snapshot.status,
        operating_mode: options.operatingMode ?? "free",
        stages: options.snapshot.stages,
        result: options.snapshot.result ?? null,
        error_message: options.errorMessage ?? null,
        actor_id: options.actorId ?? null,
        updated_at: options.snapshot.updatedAt,
      },
      { onConflict: "discovery_id" }
    );
  } catch {
    // Non-blocking: works even if 006_discovery_jobs_and_catalogue.sql hasn't run yet
  }
}

export async function loadDiscoveryJob(
  discoveryId: string,
  supabase?: SupabaseClient | null
): Promise<DiscoverySessionSnapshot | null> {
  const local = getMemoryDiscoveryJob(discoveryId);
  if (local) return local;
  if (!supabase) return null;

  try {
    const { data } = await supabase
      .from("discovery_jobs")
      .select("discovery_id, raw_barcode, status, stages, result, updated_at")
      .eq("discovery_id", discoveryId)
      .maybeSingle();

    if (!data) return null;
    const snap: DiscoverySessionSnapshot = {
      discoveryId: String(data.discovery_id),
      barcode: String(data.raw_barcode),
      status: data.status as DiscoverySessionSnapshot["status"],
      stages: Array.isArray(data.stages) ? data.stages : [],
      result: data.result ?? undefined,
      updatedAt: String(data.updated_at ?? new Date().toISOString()),
    };
    setMemoryDiscoveryJob(snap);
    return snap;
  } catch {
    return null;
  }
}

export async function cancelDurableDiscoveryJob(
  discoveryId: string,
  supabase?: SupabaseClient | null
): Promise<void> {
  const existing = getMemoryDiscoveryJob(discoveryId);
  if (existing) {
    existing.status = "cancelled";
    existing.updatedAt = new Date().toISOString();
    setMemoryDiscoveryJob(existing);
  }
  if (!supabase) return;

  try {
    await supabase
      .from("discovery_jobs")
      .update({
        status: "cancelled",
        updated_at: new Date().toISOString(),
      })
      .eq("discovery_id", discoveryId);
  } catch {
    // Non-blocking
  }
}

const BULK_QUEUE_STORAGE_KEY = "smartlib:bulk-research-queue:v1";

export function loadPersistedBulkQueue(): BulkResearchQueueItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(BULK_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BulkResearchQueueItem[]) : [];
  } catch {
    return [];
  }
}

export function savePersistedBulkQueue(items: BulkResearchQueueItem[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(BULK_QUEUE_STORAGE_KEY, JSON.stringify(items.slice(0, 500)));
  } catch {
    // Storage quota full — ignore cleanly
  }
}
