"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { ScanBookWorkspace } from "@/components/scanner/ScanBookWorkspace";
import { useSettings } from "@/hooks/useSettings";

export function ScanPageClient() {
  const { settings, loading } = useSettings();

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-6 text-sm text-[#64748B]">
        <Loader2 className="h-4 w-4 animate-spin text-[#065F46]" />
        <span>Loading scanner preferences and library lists...</span>
      </div>
    );
  }

  return <ScanBookWorkspace settings={settings} />;
}
