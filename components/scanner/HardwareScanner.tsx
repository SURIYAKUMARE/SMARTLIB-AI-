"use client";

import * as React from "react";
import { Barcode, CheckCircle2, Info, Keyboard, Send } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { triggerScanFeedback } from "@/lib/barcode/soundAndHaptics";
import { validateBarcode } from "@/services/barcodeValidator";
import type { BarcodeFormat, HardwareScannerSuffix } from "@/types";

export interface HardwareScanEvent {
  rawBarcode: string;
  detectedFormat: BarcodeFormat;
  timestamp: string;
}

export function HardwareScanner({
  disabled = false,
  autoFocus = false,
  suffix = "enter",
  soundEnabled = true,
  vibrationEnabled = true,
  onDetected,
}: {
  disabled?: boolean;
  autoFocus?: boolean;
  suffix?: HardwareScannerSuffix;
  soundEnabled?: boolean;
  vibrationEnabled?: boolean;
  onDetected: (event: HardwareScanEvent) => void;
}) {
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const [bufferValue, setBufferValue] = React.useState("");
  const [lastReceived, setLastReceived] = React.useState<HardwareScanEvent | null>(null);
  const [duplicateNotice, setDuplicateNotice] = React.useState<string | null>(null);
  const lastSubmitRef = React.useRef<{ value: string; time: number } | null>(null);

  // Global keyboard-wedge burst capture when user isn't typing in another editable control
  const burstRef = React.useRef<{ text: string; lastKeyAt: number }>({
    text: "",
    lastKeyAt: 0,
  });

  React.useEffect(() => {
    if (!disabled && autoFocus) {
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [disabled, autoFocus]);

  const submitBarcode = React.useCallback(
    (raw: string) => {
      const cleaned = raw.replace(/[\r\n\t]+/g, "").trim();
      if (!cleaned) return;

      const now = Date.now();
      if (
        lastSubmitRef.current &&
        lastSubmitRef.current.value === cleaned &&
        now - lastSubmitRef.current.time < 1200
      ) {
        setDuplicateNotice(`Ignored duplicate scan of "${cleaned}" within cooldown.`);
        setBufferValue("");
        return;
      }

      lastSubmitRef.current = { value: cleaned, time: now };
      setDuplicateNotice(null);

      const validation = validateBarcode(cleaned);
      const event: HardwareScanEvent = {
        rawBarcode: cleaned,
        detectedFormat: validation.format,
        timestamp: new Date().toISOString(),
      };

      triggerScanFeedback({
        soundEnabled,
        vibrationEnabled,
        type: validation.isValid ? "success" : "error",
      });

      setLastReceived(event);
      setBufferValue("");
      onDetected(event);
    },
    [onDetected, soundEnabled, vibrationEnabled]
  );

  React.useEffect(() => {
    if (disabled || suffix === "none") return;

    const handleWindowKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isOurInput = target === inputRef.current;
      if (isOurInput) return;

      // Do not intercept normal typing inside unrelated inputs, textareas, or selects
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        target?.isContentEditable
      ) {
        return;
      }

      const now = Date.now();
      const elapsed = now - burstRef.current.lastKeyAt;
      if (elapsed > 80) {
        burstRef.current.text = "";
      }

      const isTerminator =
        (suffix === "enter" && e.key === "Enter") ||
        (suffix === "tab" && e.key === "Tab");

      if (isTerminator && burstRef.current.text.length >= 4) {
        e.preventDefault();
        const captured = burstRef.current.text;
        burstRef.current.text = "";
        submitBarcode(captured);
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        burstRef.current.text += e.key;
        burstRef.current.lastKeyAt = now;
      }
    };

    window.addEventListener("keydown", handleWindowKeyDown);
    return () => window.removeEventListener("keydown", handleWindowKeyDown);
  }, [disabled, submitBarcode, suffix]);

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (suffix === "enter" && e.key === "Enter") {
      e.preventDefault();
      submitBarcode(bufferValue);
    } else if (suffix === "tab" && e.key === "Tab") {
      e.preventDefault();
      submitBarcode(bufferValue);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Barcode className="h-5 w-5 text-[#065F46]" />
            <span className="text-sm font-semibold text-[#0F172A]">
              HID Keyboard-Wedge Scanner Input
            </span>
          </div>
          <Badge variant={disabled ? "secondary" : "default"}>
            {disabled
              ? "Locked — Confirm Accession # First"
              : `Listening (${suffix === "none" ? "Manual Submit" : `${suffix.toUpperCase()} suffix`})`}
          </Badge>
        </div>

        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <Input
            ref={inputRef}
            value={bufferValue}
            disabled={disabled}
            onChange={(e) => setBufferValue(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={
              disabled
                ? "Enter a valid Accession Number above first..."
                : "Focus here and pull scanner trigger (USB / Bluetooth HID)..."
            }
            aria-label="Hardware Barcode Scanner Input"
            className="h-12 font-mono text-base tracking-wider bg-white"
          />
          <Button
            type="button"
            disabled={disabled || !bufferValue.trim()}
            onClick={() => submitBarcode(bufferValue)}
            className="h-12 px-5 shrink-0"
          >
            <Send className="h-4 w-4" />
            <span>Submit Scan</span>
          </Button>
        </div>

        <p className="mt-2.5 text-xs text-[#64748B]">
          Works automatically with wired USB, 2.4GHz wireless USB, USB OTG, and Bluetooth HID
          scanners acting as keyboards. Leading zeros are preserved.
        </p>
      </div>

      {lastReceived && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-[#065F46]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>
              Last Received: <strong className="font-mono text-sm">{lastReceived.rawBarcode}</strong>
            </span>
            <Badge variant="default">{lastReceived.detectedFormat}</Badge>
          </div>
          <span className="text-[#64748B]">
            {new Date(lastReceived.timestamp).toLocaleTimeString()}
          </span>
        </div>
      )}

      {duplicateNotice && (
        <p className="text-xs font-medium text-[#D97706]">{duplicateNotice}</p>
      )}

      <div className="flex items-start gap-2 rounded-xl border border-slate-200 bg-white p-3 text-xs text-[#64748B]">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#065F46]" />
        <div>
          <span className="font-medium text-[#0F172A]">Hardware Compatibility Note:</span>{" "}
          Standard keyboard-wedge HID scanners require no drivers or WebUSB/WebBluetooth permissions.
          Scanners locked in RS-232 serial or proprietary vendor-only modes must be switched to{" "}
          <span className="font-medium text-[#0F172A]">HID Keyboard Emulation</span> using the
          manufacturer&apos;s setup sheet.{" "}
          <Keyboard className="inline h-3.5 w-3.5 ml-1" />
        </div>
      </div>
    </div>
  );
}
