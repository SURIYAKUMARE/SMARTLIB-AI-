import { afterEach, describe, expect, it, vi } from "vitest";
import { syncOfflineDrafts } from "@/services/offlineSyncService";
import { createEmptyExcelBookEntry } from "@/lib/excel/constants";
import type { OfflineDraftRecord } from "@/types";

describe("offlineSyncService", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    // @ts-expect-error cleanup mock indexedDB
    delete globalThis.indexedDB;
  });

  it("syncs pending offline drafts and records 409 conflicts safely", async () => {
    const store = new Map<string, OfflineDraftRecord>();
    const draft1: OfflineDraftRecord = {
      id: "draft-1",
      accessionNumber: "000101",
      rawScannedBarcode: "9780134685991",
      detectedFormat: "ISBN-13",
      scannerMode: "manual",
      entry: { ...createEmptyExcelBookEntry("000101"), title: "Book One" },
      extraAuthors: [],
      coverUrl: null,
      metadataSource: "manual",
      fieldSources: {},
      verificationStatus: "pending_verification",
      createdAt: "2026-11-30T10:00:00Z",
      syncStatus: "pending",
    };
    const draft2: OfflineDraftRecord = {
      ...draft1,
      id: "draft-2",
      accessionNumber: "000102",
      entry: { ...createEmptyExcelBookEntry("000102"), title: "Book Two" },
    };
    store.set(draft1.id, draft1);
    store.set(draft2.id, draft2);

    // Lightweight IndexedDB mock for unit test environment
    const mockDb = {
      objectStoreNames: { contains: () => true },
      close: vi.fn(),
      transaction: () => {
        const tx: Record<string, unknown> = {
          oncomplete: null,
          onerror: null,
          objectStore: () => ({
            getAll: () => {
              const req: Record<string, unknown> = { result: Array.from(store.values()) };
              queueMicrotask(() => (req.onsuccess as (() => void) | undefined)?.());
              return req;
            },
            put: (val: OfflineDraftRecord) => {
              store.set(val.id, val);
              queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
            },
            delete: (id: string) => {
              store.delete(id);
              queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
            },
          }),
        };
        return tx;
      },
    };

    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      writable: true,
      value: {
        open: () => {
          const req: Record<string, unknown> = { result: mockDb };
          queueMicrotask(() => (req.onsuccess as (() => void) | undefined)?.());
          return req as unknown as IDBOpenDBRequest;
        },
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const payload = JSON.parse(String(init?.body)) as { entry: { accessionNumber: string } };
      if (payload.entry.accessionNumber === "000101") {
        return new Response(JSON.stringify({ success: true }), { status: 201 });
      }
      return new Response(
        JSON.stringify({ error: "Duplicate Accession Number", code: "DUPLICATE_ACCESSION" }),
        { status: 409 }
      );
    });

    const report = await syncOfflineDrafts();
    expect(report.syncedCount).toBe(1);
    expect(report.conflictCount).toBe(1);
    expect(store.has("draft-1")).toBe(false);
    expect(store.get("draft-2")?.syncStatus).toBe("conflict");
  });
});
