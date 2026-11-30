"use client";

import * as React from "react";
import {
  Camera,
  Usb,
  Bluetooth,
  Keyboard,
  CheckCircle2,
  AlertCircle,
  Loader2,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { CameraScanner } from "@/components/scanner/CameraScanner";
import { HardwareScanner } from "@/components/scanner/HardwareScanner";
import { ManualScanner } from "@/components/scanner/ManualScanner";
import { validateBarcode } from "@/services/barcodeValidator";
import type { BarcodeFormat, BookLookupResponse, LibrarySettings } from "@/types";

export function ScannerTest({ settings }: { settings: LibrarySettings }) {
  const [activeTab, setActiveTab] = React.useState<"camera" | "usb" | "bluetooth" | "manual">(
    "usb"
  );
  const [cameraSupported, setCameraSupported] = React.useState<string>("Checking...");
  const [testingLookup, setTestingLookup] = React.useState(false);
  const [diagnostic, setDiagnostic] = React.useState<{
    rawBarcode: string;
    detectedFormat: BarcodeFormat;
    isValid: boolean;
    isIsbn: boolean;
    isbn13: string | null;
    isbn10: string | null;
    reason?: string;
    timestamp: string;
    lookupResult: BookLookupResponse | null;
    lookupError: string | null;
  } | null>(null);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    if (!window.isSecureContext) {
      setCameraSupported("Requires HTTPS (or localhost)");
    } else if (!navigator.mediaDevices?.getUserMedia) {
      setCameraSupported("MediaDevices API unavailable in this browser");
    } else {
      navigator.mediaDevices
        .enumerateDevices()
        .then((devs) => {
          const cams = devs.filter((d) => d.kind === "videoinput");
          setCameraSupported(
            cams.length > 0
              ? `Available (${cams.length} video input device${cams.length > 1 ? "s" : ""} detected)`
              : "Permission needed or no camera found"
          );
        })
        .catch(() => setCameraSupported("Available (permission required)"));
    }
  }, []);

  const runDiagnostic = async (rawBarcode: string, hintedFormat?: BarcodeFormat) => {
    const validation = validateBarcode(rawBarcode, hintedFormat);
    const ts = new Date().toISOString();

    setDiagnostic({
      rawBarcode: validation.rawBarcode,
      detectedFormat: validation.format,
      isValid: validation.isValid,
      isIsbn: validation.isIsbn,
      isbn13: validation.isbn13,
      isbn10: validation.isbn10,
      reason: validation.reason,
      timestamp: ts,
      lookupResult: null,
      lookupError: null,
    });

    if (!validation.isValid) return;

    setTestingLookup(true);
    try {
      const res = await fetch(
        `/api/books/lookup?barcode=${encodeURIComponent(validation.rawBarcode)}&format=${encodeURIComponent(validation.format)}`,
        { cache: "no-store" }
      );
      const data = (await res.json()) as BookLookupResponse;
      setDiagnostic((prev) =>
        prev
          ? {
              ...prev,
              lookupResult: res.ok ? data : null,
              lookupError: !res.ok ? (data.error ?? `HTTP ${res.status}`) : null,
            }
          : null
      );
    } catch {
      setDiagnostic((prev) =>
        prev ? { ...prev, lookupError: "Network error during lookup test." } : null
      );
    } finally {
      setTestingLookup(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs font-medium text-[#64748B]">Camera Availability</p>
            <p className="mt-1 text-sm font-semibold text-[#0F172A]">{cameraSupported}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs font-medium text-[#64748B]">Active Test Mode</p>
            <p className="mt-1 text-sm font-semibold text-[#065F46] uppercase">{activeTab}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs font-medium text-[#64748B]">HID Input Readiness</p>
            <p className="mt-1 text-sm font-semibold text-[#0F172A]">
              {diagnostic
                ? `Verified via input at ${new Date(diagnostic.timestamp).toLocaleTimeString()}`
                : "Listening — scan a barcode to confirm"}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Interactive Scanner &amp; ISBN Lookup Diagnostics</CardTitle>
          <CardDescription>
            Test real phone cameras, USB HID scanners, Bluetooth HID scanners, or manual ISBNs
            without modifying library records.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs
            value={activeTab}
            onValueChange={(v) =>
              setActiveTab(v as "camera" | "usb" | "bluetooth" | "manual")
            }
          >
            <TabsList className="grid w-full grid-cols-2 sm:grid-cols-4 h-auto gap-1">
              <TabsTrigger value="usb">
                <Usb className="h-4 w-4" />
                <span>USB Scanner</span>
              </TabsTrigger>
              <TabsTrigger value="bluetooth">
                <Bluetooth className="h-4 w-4" />
                <span>Bluetooth Scanner</span>
              </TabsTrigger>
              <TabsTrigger value="camera">
                <Camera className="h-4 w-4" />
                <span>Phone Camera</span>
              </TabsTrigger>
              <TabsTrigger value="manual">
                <Keyboard className="h-4 w-4" />
                <span>Manual Entry</span>
              </TabsTrigger>
            </TabsList>

            <TabsContent value="usb">
              <HardwareScanner
                autoFocus={activeTab === "usb"}
                suffix={settings.hardware_scanner_suffix}
                soundEnabled={settings.scanner_sound_enabled}
                vibrationEnabled={settings.scanner_vibration_enabled}
                onDetected={(ev) => void runDiagnostic(ev.rawBarcode, ev.detectedFormat)}
              />
            </TabsContent>

            <TabsContent value="bluetooth">
              <div className="mb-3 rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900">
                Pair your Bluetooth barcode scanner with your phone, tablet, or computer in{" "}
                <strong>HID Keyboard Mode</strong>. Readiness is confirmed when the scanner sends
                keystrokes into the input below.
              </div>
              <HardwareScanner
                autoFocus={activeTab === "bluetooth"}
                suffix={settings.hardware_scanner_suffix}
                soundEnabled={settings.scanner_sound_enabled}
                vibrationEnabled={settings.scanner_vibration_enabled}
                onDetected={(ev) => void runDiagnostic(ev.rawBarcode, ev.detectedFormat)}
              />
            </TabsContent>

            <TabsContent value="camera">
              <CameraScanner
                soundEnabled={settings.scanner_sound_enabled}
                vibrationEnabled={settings.scanner_vibration_enabled}
                onDetected={(res) => void runDiagnostic(res.rawBarcode, res.detectedFormat)}
              />
            </TabsContent>

            <TabsContent value="manual">
              <ManualScanner
                loading={testingLookup}
                onSubmitBarcode={(code) => void runDiagnostic(code)}
              />
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      {/* Diagnostic Output */}
      {diagnostic && (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Diagnostic Result</CardTitle>
              <Badge variant={diagnostic.isValid ? "success" : "error"}>
                {diagnostic.isValid ? "Valid Barcode" : "Invalid Barcode"}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
              <div className="rounded-xl bg-slate-50 p-3 border border-slate-200">
                <p className="text-[#64748B]">Last Received Barcode</p>
                <p className="mt-1 font-mono text-sm font-bold">{diagnostic.rawBarcode}</p>
              </div>
              <div className="rounded-xl bg-slate-50 p-3 border border-slate-200">
                <p className="text-[#64748B]">Detected Format</p>
                <p className="mt-1 text-sm font-bold">{diagnostic.detectedFormat}</p>
              </div>
              <div className="rounded-xl bg-slate-50 p-3 border border-slate-200">
                <p className="text-[#64748B]">ISBN Validation</p>
                <p className="mt-1 font-mono text-sm font-bold">
                  {diagnostic.isIsbn
                    ? `Valid (${diagnostic.isbn13})`
                    : "Not an ISBN"}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 p-3 border border-slate-200">
                <p className="text-[#64748B]">Timestamp</p>
                <p className="mt-1 text-sm font-semibold">
                  {new Date(diagnostic.timestamp).toLocaleString()}
                </p>
              </div>
            </div>

            {diagnostic.reason && (
              <p className="text-xs text-[#64748B]">{diagnostic.reason}</p>
            )}

            {testingLookup && (
              <div className="flex items-center gap-2 text-sm text-[#065F46]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Testing real bibliographic lookup...</span>
              </div>
            )}

            {diagnostic.lookupError && (
              <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-[#DC2626]">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{diagnostic.lookupError}</span>
              </div>
            )}

            {diagnostic.lookupResult && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 text-sm">
                {diagnostic.lookupResult.found && diagnostic.lookupResult.metadata ? (
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-[#16A34A] font-semibold">
                      <CheckCircle2 className="h-4 w-4" />
                      <span>
                        Book Found via {diagnostic.lookupResult.source}
                      </span>
                    </div>
                    <p className="font-bold text-[#0F172A]">
                      {diagnostic.lookupResult.metadata.title}
                    </p>
                    <p className="text-xs text-[#64748B]">
                      {diagnostic.lookupResult.metadata.authors.join(", ") || "No authors"} ·{" "}
                      {diagnostic.lookupResult.metadata.publisher_name || "No publisher"} (
                      {diagnostic.lookupResult.metadata.publisher_year || "—"})
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-[#D97706] font-medium">
                    Lookup completed: no book match found for this barcode.
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
