import type { NormalizedBookMetadata, OfflineDraftRecord } from "@/types";

const DB_NAME = "smartlib-offline-db";
const DB_VERSION = 1;
const DRAFTS_STORE = "drafts";
const METADATA_CACHE_STORE = "isbn_cache";

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this environment."));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DRAFTS_STORE)) {
        const draftStore = db.createObjectStore(DRAFTS_STORE, { keyPath: "id" });
        draftStore.createIndex("accessionNumber", "accessionNumber", { unique: false });
        draftStore.createIndex("createdAt", "createdAt", { unique: false });
      }
      if (!db.objectStoreNames.contains(METADATA_CACHE_STORE)) {
        db.createObjectStore(METADATA_CACHE_STORE, { keyPath: "isbn13" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB"));
  });
}

export async function saveOfflineDraft(draft: OfflineDraftRecord): Promise<void> {
  const db = await openOfflineDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DRAFTS_STORE, "readwrite");
      tx.objectStore(DRAFTS_STORE).put(draft);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to save offline draft"));
    });
  } finally {
    db.close();
  }
}

export async function getAllOfflineDrafts(): Promise<OfflineDraftRecord[]> {
  if (typeof indexedDB === "undefined") return [];
  const db = await openOfflineDb();
  try {
    return await new Promise<OfflineDraftRecord[]>((resolve, reject) => {
      const tx = db.transaction(DRAFTS_STORE, "readonly");
      const req = tx.objectStore(DRAFTS_STORE).getAll();
      req.onsuccess = () => resolve((req.result as OfflineDraftRecord[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error("Failed to read offline drafts"));
    });
  } finally {
    db.close();
  }
}

export async function deleteOfflineDraft(id: string): Promise<void> {
  const db = await openOfflineDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DRAFTS_STORE, "readwrite");
      tx.objectStore(DRAFTS_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to delete offline draft"));
    });
  } finally {
    db.close();
  }
}

export async function hasOfflineAccession(accessionNumber: string): Promise<boolean> {
  const drafts = await getAllOfflineDrafts();
  return drafts.some((d) => d.accessionNumber === accessionNumber.trim());
}

export async function cacheMetadataOffline(
  isbn13: string,
  metadata: NormalizedBookMetadata
): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const db = await openOfflineDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(METADATA_CACHE_STORE, "readwrite");
      tx.objectStore(METADATA_CACHE_STORE).put({
        isbn13,
        metadata,
        cachedAt: new Date().toISOString(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Failed to cache offline metadata"));
    });
  } finally {
    db.close();
  }
}

export async function getOfflineCachedMetadata(
  isbn13: string
): Promise<NormalizedBookMetadata | null> {
  if (typeof indexedDB === "undefined") return null;
  const db = await openOfflineDb();
  try {
    return await new Promise<NormalizedBookMetadata | null>((resolve, reject) => {
      const tx = db.transaction(METADATA_CACHE_STORE, "readonly");
      const req = tx.objectStore(METADATA_CACHE_STORE).get(isbn13);
      req.onsuccess = () => {
        const record = req.result as { metadata?: NormalizedBookMetadata } | undefined;
        resolve(record?.metadata ?? null);
      };
      req.onerror = () => reject(req.error ?? new Error("Failed to read offline cache"));
    });
  } finally {
    db.close();
  }
}

export interface SyncReport {
  syncedCount: number;
  conflictCount: number;
  errorCount: number;
  results: Array<{
    id: string;
    accessionNumber: string;
    status: "synced" | "conflict" | "error";
    message: string;
  }>;
}

export async function syncOfflineDrafts(): Promise<SyncReport> {
  const drafts = await getAllOfflineDrafts();
  const report: SyncReport = {
    syncedCount: 0,
    conflictCount: 0,
    errorCount: 0,
    results: [],
  };

  for (const draft of drafts) {
    try {
      const res = await fetch("/api/books", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entry: draft.entry,
          extraAuthors: draft.extraAuthors,
          coverUrl: draft.coverUrl,
          metadataSource: draft.metadataSource,
          fieldSources: draft.fieldSources,
          rawScannedBarcode: draft.rawScannedBarcode,
          detectedFormat: draft.detectedFormat,
          scannerMode: draft.scannerMode,
          verificationStatus: draft.verificationStatus,
        }),
      });

      if (res.ok) {
        await deleteOfflineDraft(draft.id);
        report.syncedCount += 1;
        report.results.push({
          id: draft.id,
          accessionNumber: draft.accessionNumber,
          status: "synced",
          message: "Synchronized to library database.",
        });
      } else {
        const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
        const isConflict = res.status === 409 || body.code === "DUPLICATE_ACCESSION";
        await saveOfflineDraft({
          ...draft,
          syncStatus: isConflict ? "conflict" : "error",
          syncError: body.error ?? `HTTP ${res.status}`,
        });
        if (isConflict) {
          report.conflictCount += 1;
        } else {
          report.errorCount += 1;
        }
        report.results.push({
          id: draft.id,
          accessionNumber: draft.accessionNumber,
          status: isConflict ? "conflict" : "error",
          message: body.error ?? `Sync failed (HTTP ${res.status})`,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Network failure while syncing";
      await saveOfflineDraft({
        ...draft,
        syncStatus: "error",
        syncError: msg,
      });
      report.errorCount += 1;
      report.results.push({
        id: draft.id,
        accessionNumber: draft.accessionNumber,
        status: "error",
        message: msg,
      });
    }
  }

  return report;
}
