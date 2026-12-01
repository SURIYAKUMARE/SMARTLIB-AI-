"use client";

import * as React from "react";
import {
  Camera,
  CameraOff,
  Flashlight,
  RefreshCw,
  Upload,
  AlertCircle,
  CheckCircle2,
  SwitchCamera,
  Barcode,
  Sparkles,
  Lock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { triggerScanFeedback } from "@/lib/barcode/soundAndHaptics";
import { mapZxingFormatName } from "@/services/barcodeValidator";
import type { BarcodeFormat } from "@/types";
import type { IScannerControls } from "@zxing/browser";

export type CameraScanMode = "barcode" | "ai_book";

export interface CameraScanResult {
  rawBarcode: string;
  detectedFormat: BarcodeFormat;
  timestamp: string;
}

export function CameraScanner({
  disabled = false,
  autoStart = false,
  soundEnabled = true,
  vibrationEnabled = true,
  cameraScanMode = "barcode",
  onCameraScanModeChange,
  onModeSwitchCleanup,
  aiBookPanel,
  onDetected,
}: {
  disabled?: boolean;
  autoStart?: boolean;
  soundEnabled?: boolean;
  vibrationEnabled?: boolean;
  cameraScanMode?: CameraScanMode;
  onCameraScanModeChange?: (mode: CameraScanMode) => void;
  onModeSwitchCleanup?: (nextMode: CameraScanMode) => void;
  aiBookPanel?: React.ReactNode;
  onDetected: (result: CameraScanResult) => void;
}) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const controlsRef = React.useRef<IScannerControls | null>(null);
  const activeStreamRef = React.useRef<MediaStream | null>(null);
  const lastScanRef = React.useRef<{ value: string; time: number } | null>(null);
  const isMountedRef = React.useRef(true);

  const [isScanning, setIsScanning] = React.useState(false);
  const [devices, setDevices] = React.useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = React.useState<string>("");
  const [torchSupported, setTorchSupported] = React.useState(false);
  const [torchOn, setTorchOn] = React.useState(false);
  const [cameraError, setCameraError] = React.useState<string | null>(null);
  const [lastScanned, setLastScanned] = React.useState<CameraScanResult | null>(null);

  const stopCamera = React.useCallback(() => {
    try {
      controlsRef.current?.stop();
    } catch {
      // ignore stop errors
    }
    controlsRef.current = null;

    if (activeStreamRef.current) {
      activeStreamRef.current.getTracks().forEach((track) => track.stop());
      activeStreamRef.current = null;
    }

    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach((t) => t.stop());
      videoRef.current.srcObject = null;
    }

    import("@zxing/browser")
      .then(({ BrowserCodeReader }) => {
        BrowserCodeReader.releaseAllStreams();
      })
      .catch(() => {});

    if (isMountedRef.current) {
      setIsScanning(false);
      setTorchOn(false);
      setTorchSupported(false);
    }
  }, []);

  React.useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopCamera();
    };
  }, [stopCamera]);

  React.useEffect(() => {
    if ((disabled || cameraScanMode === "ai_book") && isScanning) {
      stopCamera();
    }
  }, [cameraScanMode, disabled, isScanning, stopCamera]);

  const handleScanModeToggle = (nextMode: CameraScanMode) => {
    if (nextMode === cameraScanMode) return;
    stopCamera();
    setCameraError(null);
    onModeSwitchCleanup?.(nextMode);
    onCameraScanModeChange?.(nextMode);
  };

  const startCamera = React.useCallback(
    async (explicitDeviceId?: string) => {
      if (disabled || cameraScanMode !== "barcode") return;
      setCameraError(null);

      if (typeof window !== "undefined" && !window.isSecureContext) {
        setCameraError(
          "Camera access requires HTTPS (or localhost). Open the deployed HTTPS URL to scan with your phone camera."
        );
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          "Camera API is unavailable in this browser. Try Safari/Chrome on HTTPS or upload a barcode image."
        );
        return;
      }

      stopCamera();

      try {
        const [{ BrowserMultiFormatReader }, { BarcodeFormat: ZXFormat, DecodeHintType }] =
          await Promise.all([import("@zxing/browser"), import("@zxing/library")]);

        const hints = new Map();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          ZXFormat.EAN_13,
          ZXFormat.EAN_8,
          ZXFormat.UPC_A,
          ZXFormat.CODE_128,
          ZXFormat.CODE_39,
          ZXFormat.QR_CODE,
        ]);
        hints.set(DecodeHintType.TRY_HARDER, true);

        const reader = new BrowserMultiFormatReader(hints, {
          delayBetweenScanAttempts: 180,
          delayBetweenScanSuccess: 1200,
        });

        const deviceIdToUse = explicitDeviceId || selectedDeviceId || undefined;
        const constraints: MediaStreamConstraints = {
          audio: false,
          video: deviceIdToUse
            ? {
                deviceId: { exact: deviceIdToUse },
                width: { ideal: 1280 },
                height: { ideal: 720 },
              }
            : {
                facingMode: { ideal: "environment" },
                width: { ideal: 1280 },
                height: { ideal: 720 },
              },
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        if (!isMountedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        activeStreamRef.current = stream;

        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack) {
          const capabilities =
            typeof videoTrack.getCapabilities === "function"
              ? (videoTrack.getCapabilities() as MediaTrackCapabilities & {
                  torch?: boolean;
                  focusMode?: string[];
                })
              : null;

          setTorchSupported(Boolean(capabilities?.torch));

          if (capabilities?.focusMode?.includes("continuous")) {
            videoTrack
              .applyConstraints({
                advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet],
              })
              .catch(() => {});
          }
        }

        // Refresh enumerated cameras now that permission is granted
        const enumerated = await BrowserMultiFormatReader.listVideoInputDevices().catch(() => []);
        if (isMountedRef.current && enumerated.length > 0) {
          setDevices(enumerated);
          if (!deviceIdToUse) {
            const activeLabel = videoTrack?.label;
            const matched = enumerated.find((d) => d.label === activeLabel);
            if (matched) setSelectedDeviceId(matched.deviceId);
          }
        }

        if (!videoRef.current) return;
        setIsScanning(true);

        const controls = await reader.decodeFromStream(stream, videoRef.current, (res) => {
          if (!res || !isMountedRef.current) return;
          const text = res.getText()?.trim();
          if (!text) return;

          const now = Date.now();
          if (
            lastScanRef.current &&
            lastScanRef.current.value === text &&
            now - lastScanRef.current.time < 2000
          ) {
            return;
          }
          lastScanRef.current = { value: text, time: now };

          const zxingName = ZXFormat[res.getBarcodeFormat()];
          const mappedFormat = mapZxingFormatName(zxingName) ?? "UNKNOWN";
          const detected: CameraScanResult = {
            rawBarcode: text,
            detectedFormat: mappedFormat,
            timestamp: new Date().toISOString(),
          };

          triggerScanFeedback({
            soundEnabled,
            vibrationEnabled,
            type: "success",
          });
          setLastScanned(detected);
          stopCamera();
          onDetected(detected);
        });

        controlsRef.current = controls;
      } catch (err) {
        stopCamera();
        const message = err instanceof Error ? err.message : String(err);
        const name = err instanceof Error ? err.name : "";
        if (name === "NotAllowedError" || /permission/i.test(message)) {
          setCameraError(
            "Camera permission denied. Allow camera access in browser site settings, or upload a photo of the barcode."
          );
        } else if (name === "NotFoundError" || /device not found/i.test(message)) {
          setCameraError(
            "No camera device detected on this machine. Connect a webcam or switch to Barcode Machine / Manual Entry."
          );
        } else if (name === "NotReadableError") {
          setCameraError(
            "Camera is currently in use by another application. Close other camera apps and try again."
          );
        } else {
          setCameraError(`Unable to start camera: ${message}`);
        }
      }
    },
    [
      cameraScanMode,
      disabled,
      onDetected,
      selectedDeviceId,
      soundEnabled,
      stopCamera,
      vibrationEnabled,
    ]
  );

  React.useEffect(() => {
    if (autoStart && cameraScanMode === "barcode" && !disabled && !isScanning && !lastScanned) {
      void startCamera();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, cameraScanMode, disabled]);

  const toggleTorch = async () => {
    const track = activeStreamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setCameraError("Flashlight/torch control is not supported by this camera.");
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setCameraError(null);

    const objectUrl = URL.createObjectURL(file);
    try {
      const [{ BrowserMultiFormatReader }, { BarcodeFormat: ZXFormat }] = await Promise.all([
        import("@zxing/browser"),
        import("@zxing/library"),
      ]);
      const reader = new BrowserMultiFormatReader();
      const result = await reader.decodeFromImageUrl(objectUrl);
      const text = result.getText()?.trim();
      if (!text) {
        setCameraError("No readable barcode found in the uploaded image.");
        return;
      }
      const zxingName = ZXFormat[result.getBarcodeFormat()];
      const detected: CameraScanResult = {
        rawBarcode: text,
        detectedFormat: mapZxingFormatName(zxingName) ?? "UNKNOWN",
        timestamp: new Date().toISOString(),
      };
      triggerScanFeedback({ soundEnabled, vibrationEnabled, type: "success" });
      setLastScanned(detected);
      onDetected(detected);
    } catch {
      triggerScanFeedback({ soundEnabled, vibrationEnabled, type: "error" });
      setCameraError(
        "Could not detect a valid barcode in that image. Ensure clear lighting and sharp focus."
      );
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };

  const handleSwitchCamera = (nextDeviceId: string) => {
    setSelectedDeviceId(nextDeviceId);
    if (isScanning) {
      void startCamera(nextDeviceId);
    }
  };

  return (
    <div className="space-y-4">
      {/* Controls Row with Right-Aligned Sliding Two-Position Dual Mode Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        {cameraScanMode === "barcode" ? (
          <div className="flex flex-wrap items-center gap-2">
            {!isScanning ? (
              <Button
                type="button"
                onClick={() => void startCamera()}
                disabled={disabled}
                className="h-11"
              >
                <Camera className="h-4 w-4" />
                <span>{lastScanned ? "Rescan with Camera" : "Start Camera"}</span>
              </Button>
            ) : (
              <Button
                type="button"
                variant="destructive"
                onClick={stopCamera}
                className="h-11"
              >
                <CameraOff className="h-4 w-4" />
                <span>Stop Camera</span>
              </Button>
            )}

            {torchSupported && isScanning && (
              <Button
                type="button"
                variant={torchOn ? "default" : "outline"}
                onClick={() => void toggleTorch()}
                className="h-11"
              >
                <Flashlight className="h-4 w-4" />
                <span>{torchOn ? "Flashlight On" : "Flashlight"}</span>
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => fileInputRef.current?.click()}
              className="h-11"
            >
              <Upload className="h-4 w-4" />
              <span>Upload Barcode Image</span>
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleImageUpload}
              className="hidden"
            />

            {devices.length > 1 && (
              <div className="flex items-center gap-2 min-w-[200px]">
                <SwitchCamera className="h-4 w-4 text-[#64748B] shrink-0" />
                <Select
                  aria-label="Select camera"
                  value={selectedDeviceId}
                  onChange={(e) => handleSwitchCamera(e.target.value)}
                >
                  {devices.map((dev, index) => (
                    <option key={dev.deviceId} value={dev.deviceId}>
                      {dev.label || `Camera ${index + 1}`}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="success" className="h-8 px-3 text-xs gap-1.5">
              <Sparkles className="h-3.5 w-3.5" />
              <span>AI Book Scan Active — Front &amp; Back Cover Capture</span>
            </Badge>
          </div>
        )}

        {/* Two-Position Horizontal Sliding Toggle Switch (Exact Top-Right Placement) */}
        <div
          role="radiogroup"
          aria-label="Camera scanning mode"
          className="relative ml-auto inline-grid grid-cols-2 rounded-full border border-slate-200 bg-slate-100 p-1 shadow-xs"
        >
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-full bg-[#065F46] shadow-xs transition-transform duration-200 ease-out ${
              cameraScanMode === "ai_book" ? "translate-x-full" : "translate-x-0"
            }`}
          />
          <button
            type="button"
            role="radio"
            aria-checked={cameraScanMode === "barcode"}
            onClick={() => handleScanModeToggle("barcode")}
            className={`relative z-10 inline-flex items-center justify-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              cameraScanMode === "barcode"
                ? "text-white"
                : "text-[#475569] hover:text-[#0F172A]"
            }`}
          >
            <Barcode className="h-3.5 w-3.5" />
            <span>Barcode Scan</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={cameraScanMode === "ai_book"}
            onClick={() => handleScanModeToggle("ai_book")}
            className={`relative z-10 inline-flex items-center justify-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              cameraScanMode === "ai_book"
                ? "text-white"
                : "text-[#475569] hover:text-[#0F172A]"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>AI Book Scan</span>
          </button>
        </div>
      </div>

      {cameraScanMode === "ai_book" ? (
        disabled ? (
          <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-slate-900 min-h-[260px] w-full flex flex-col items-center justify-center gap-2 p-6 text-center text-white">
            <Lock className="h-9 w-9 text-emerald-400" />
            <p className="text-sm font-semibold">
              Enter &amp; confirm Accession Number first to unlock AI Book Scan
            </p>
            <p className="max-w-md text-xs text-slate-300">
              AI Book Scan captures Front Cover, Back Cover, Title Page, and Copyright Page to
              identify books without needing a barcode.
            </p>
          </div>
        ) : (
          <div className="w-full">{aiBookPanel}</div>
        )
      ) : (
        <>
          {/* Live Video Preview (LEFT: Barcode Scan Mode) */}
          <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-slate-950 aspect-[16/10] sm:aspect-[16/9] max-h-[380px] w-full flex items-center justify-center">
            <video
              ref={videoRef}
              muted
              playsInline
              autoPlay
              className="h-full w-full object-cover"
            />

            {isScanning && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6">
                <div className="relative h-40 w-72 max-w-[85%] rounded-xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(15,23,42,0.38)]">
                  <div className="absolute inset-x-3 top-1/2 h-0.5 -translate-y-1/2 bg-emerald-400/80 animate-pulse" />
                </div>
                <span className="mt-4 rounded-full bg-slate-900/80 px-3 py-1 text-xs font-medium text-white">
                  Align ISBN / book barcode inside the frame
                </span>
              </div>
            )}

            {!isScanning && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-900/90 p-6 text-center text-white">
                <Camera className="h-10 w-10 text-emerald-400" />
                <p className="text-sm font-semibold">
                  {disabled
                    ? "Enter & confirm Accession Number first to unlock camera"
                    : "Camera preview stopped"}
                </p>
                <p className="max-w-md text-xs text-slate-300">
                  Supports ISBN-13, ISBN-10, EAN-13, EAN-8, UPC-A, Code 128, Code 39, and QR codes.
                  Camera stops automatically once a barcode is captured.
                </p>
                {lastScanned && !disabled && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => void startCamera()}
                    className="mt-2"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Rescan Another Barcode</span>
                  </Button>
                )}
              </div>
            )}
          </div>

          {lastScanned && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs">
              <div className="flex items-center gap-2 text-[#065F46]">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  Captured: <strong className="font-mono text-sm">{lastScanned.rawBarcode}</strong>
                </span>
                <Badge variant="default">{lastScanned.detectedFormat}</Badge>
              </div>
              <span className="text-[#64748B]">
                {new Date(lastScanned.timestamp).toLocaleTimeString()}
              </span>
            </div>
          )}

          {cameraError && (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-[#DC2626]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-1">
                <p className="font-semibold">Camera Notice</p>
                <p>{cameraError}</p>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
