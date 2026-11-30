"use client";

import * as React from "react";
import { getAllOfflineDrafts, syncOfflineDrafts, type SyncReport } from "@/services/offlineSyncService";

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = React.useState(true);
  const [pendingCount, setPendingCount] = React.useState(0);
  const [isSyncing, setIsSyncing] = React.useState(false);

  const refreshPendingCount = React.useCallback(async () => {
    try {
      const drafts = await getAllOfflineDrafts();
      setPendingCount(drafts.length);
    } catch {
      setPendingCount(0);
    }
  }, []);

  const syncNow = React.useCallback(async (): Promise<SyncReport | null> => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return null;
    setIsSyncing(true);
    try {
      const report = await syncOfflineDrafts();
      await refreshPendingCount();
      return report;
    } finally {
      setIsSyncing(false);
    }
  }, [refreshPendingCount]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    setIsOnline(navigator.onLine);
    void refreshPendingCount();

    const handleOnline = () => {
      setIsOnline(true);
      void refreshPendingCount();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    const interval = setInterval(() => {
      void refreshPendingCount();
    }, 10_000);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      clearInterval(interval);
    };
  }, [refreshPendingCount]);

  return {
    isOnline,
    pendingCount,
    isSyncing,
    refreshPendingCount,
    syncNow,
  };
}
