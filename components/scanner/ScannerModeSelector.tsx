"use client";

import * as React from "react";
import { Camera, Barcode, Keyboard } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ScannerMode } from "@/types";

const MODES: Array<{
  id: ScannerMode;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: "hardware",
    label: "Barcode Machine",
    description: "USB / Bluetooth HID keyboard-wedge scanner",
    icon: Barcode,
  },
  {
    id: "camera",
    label: "Phone Camera",
    description: "Rear/front mobile camera or webcam",
    icon: Camera,
  },
  {
    id: "manual",
    label: "Manual Entry",
    description: "Type ISBN/Barcode or Title & Author AI Search",
    icon: Keyboard,
  },
];

export function ScannerModeSelector({
  mode,
  onChange,
  disabled,
}: {
  mode: ScannerMode;
  onChange: (mode: ScannerMode) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
      {MODES.map((m) => {
        const Icon = m.icon;
        const active = mode === m.id;
        return (
          <button
            key={m.id}
            type="button"
            disabled={disabled}
            onClick={() => onChange(m.id)}
            className={cn(
              "flex items-center gap-3 rounded-xl border p-3.5 text-left transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed",
              active
                ? "border-[#065F46] bg-emerald-50/70 ring-2 ring-[#065F46]/20"
                : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
            )}
          >
            <div
              className={cn(
                "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
                active ? "bg-[#065F46] text-white" : "bg-slate-100 text-[#64748B]"
              )}
            >
              <Icon className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p
                className={cn(
                  "text-sm font-semibold",
                  active ? "text-[#065F46]" : "text-[#0F172A]"
                )}
              >
                {m.label}
              </p>
              <p className="truncate text-xs text-[#64748B]">{m.description}</p>
            </div>
          </button>
        );
      })}
    </div>
  );
}
