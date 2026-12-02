"use client";

import * as React from "react";
import type { LibrarySettings } from "@/types";

export const DEFAULT_LIBRARY_SETTINGS: LibrarySettings = {
  library_name: "College Central Library",
  library_logo_url: null,
  default_book_type: "Book",
  state_options: [
    "Available",
    "Good",
    "New",
    "Reference Only",
    "Damaged",
    "Binding",
    "Missing",
  ],
  default_state: "Available",
  accession_auto_increment: true,
  accession_prefix: "",
  preferred_scanner_mode: "hardware",
  hardware_scanner_suffix: "enter",
  scanner_sound_enabled: true,
  scanner_vibration_enabled: true,
  default_timezone: "Asia/Kolkata",
  ai_mode: "free",
  advanced_ai_approved: false,
  daily_paid_request_limit: 50,
  session_defaults: {},
  departments: [],
  locations: [],
};

export function useSettings() {
  const [settings, setSettings] = React.useState<LibrarySettings>(DEFAULT_LIBRARY_SETTINGS);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const refresh = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch("/api/settings", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? `HTTP ${res.status}`);
        return;
      }
      const data = (await res.json()) as LibrarySettings;
      setSettings(data);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setError("Settings request timed out; using defaults.");
      } else {
        setError(err instanceof Error ? err.message : "Failed to load settings");
      }
    } finally {
      clearTimeout(timer);
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  return { settings, loading, error, refresh, setSettings };
}
