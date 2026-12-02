"use client";

import * as React from "react";
import {
  Camera,
  Upload,
  RotateCw,
  Crop,
  RefreshCw,
  Trash2,
  Sparkles,
  ScanText,
  Search,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  ExternalLink,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { preprocessBookImage, type CropRegionPct } from "@/lib/ocr/imagePreprocess";
import {
  extractStructuredOcrSummary,
  formatOcrLayoutHint,
  type OcrPageInput,
} from "@/services/ocrService";
import { inspectScannedBarcode } from "@/services/isbnValidator";
import { normalizeIsbn } from "@/services/isbnNormalizer";
import { photoTitleConflictsWithCredit, resolvePhotoBookTitle, sameBookIdentityText } from "@/lib/metadata/fieldGuards";
import { parseEditedBookOcr } from "@/services/bookOcrParser";
import type {
  FieldVerificationLabel,
  OcrExtractionResult,
  OcrLineBlock,
  OcrPageType,
  ProviderStatus,
  SecondarySearchCandidate,
  TwoPassVerificationReport,
} from "@/types";

export interface PhotoSlotItem {
  id: string;
  file: File;
  pageType: OcrPageType;
  rotation: 0 | 90 | 180 | 270;
  crop?: CropRegionPct;
  previewDataUrl: string;
  ocrBlob: Blob;
  base64Jpeg: string;
  imageWidth?: number;
  imageHeight?: number;
  sharpnessScore: number;
  isBlurry: boolean;
  isLowResolution: boolean;
  qualityWarnings: string[];
  compressedKb: number;
}

type PhotoStepState = "waiting" | "active" | "done" | "skipped" | "error";

interface PhotoStepStatus {
  key: string;
  label: string;
  state: PhotoStepState;
  detail?: string;
}

async function decodeBarcodeFromBackCoverUrl(
  imageUrl: string
): Promise<{ rawBarcode: string; isbn13: string | null; isbn10: string | null } | null> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const { BrowserMultiFormatReader } = await import("@zxing/browser");
    const reader = new BrowserMultiFormatReader();
    const res = await Promise.race([
      reader.decodeFromImageUrl(imageUrl),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 2000);
      }),
    ]);
    const raw = res?.getText()?.trim();
    if (!raw) return null;
    const inspected = inspectScannedBarcode(raw);
    return {
      rawBarcode: inspected.rawBarcode,
      isbn13: inspected.isbn13,
      isbn10: inspected.isbn10,
    };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface RawTesseractLine {
  text?: string;
  bbox?: { x0: number; y0: number; x1: number; y1: number };
  confidence?: number;
}

interface RawTesseractData {
  blocks?: Array<{
    paragraphs?: Array<{
      lines?: RawTesseractLine[];
    }>;
  }> | null;
  lines?: RawTesseractLine[];
}

function extractOcrLinesFromTesseractData(
  data: unknown,
  pageType: OcrPageType
): OcrLineBlock[] | undefined {
  const typed = data as RawTesseractData | null | undefined;
  if (!typed) return undefined;

  const collected: OcrLineBlock[] = [];
  const pushLine = (line: RawTesseractLine) => {
    const clean = (line.text ?? "").trim();
    if (!clean) return;
    const bbox =
      line.bbox &&
      Number.isFinite(line.bbox.x0) &&
      Number.isFinite(line.bbox.y0) &&
      Number.isFinite(line.bbox.x1) &&
      Number.isFinite(line.bbox.y1)
        ? line.bbox
        : undefined;
    collected.push({
      text: clean,
      bbox,
      height: bbox ? Math.max(1, bbox.y1 - bbox.y0) : undefined,
      confidence: typeof line.confidence === "number" ? line.confidence : undefined,
      pageType,
    });
  };

  if (Array.isArray(typed.blocks)) {
    for (const block of typed.blocks) {
      if (!Array.isArray(block?.paragraphs)) continue;
      for (const para of block.paragraphs) {
        if (!Array.isArray(para?.lines)) continue;
        for (const line of para.lines) {
          pushLine(line);
        }
      }
    }
  } else if (Array.isArray(typed.lines)) {
    for (const line of typed.lines) {
      pushLine(line);
    }
  }

  return collected.length > 0 ? collected : undefined;
}

interface CoreCardMeta {
  pageType: OcrPageType;
  title: string;
  requirementLabel: string;
  requirementVariant: "info" | "warning" | "secondary";
}

const CORE_CAPTURE_CARDS: CoreCardMeta[] = [
  {
    pageType: "front_cover",
    title: "Front Cover",
    requirementLabel: "Required for photo lookup",
    requirementVariant: "info",
  },
  {
    pageType: "back_cover",
    title: "Back Cover",
    requirementLabel: "Requested",
    requirementVariant: "warning",
  },
  {
    pageType: "title_page",
    title: "Title Page",
    requirementLabel: "Optional",
    requirementVariant: "secondary",
  },
  {
    pageType: "copyright_page",
    title: "Copyright Page",
    requirementLabel: "Optional",
    requirementVariant: "secondary",
  },
];

const EXTRA_PAGE_OPTIONS: Array<{ value: OcrPageType; label: string }> = [
  { value: "table_of_contents", label: "Table of Contents" },
  { value: "last_page", label: "Last Numbered Page" },
  { value: "purchase_invoice", label: "Purchase Invoice" },
];

const OCR_LANGUAGE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "eng", label: "English" },
  { value: "eng+tam", label: "Tamil + English" },
  { value: "eng+hin", label: "Hindi + English" },
  { value: "eng+tam+hin", label: "English + Tamil + Hindi" },
];

const VERDICT_BADGE: Record<
  SecondarySearchCandidate["verdict"],
  { label: string; variant: "success" | "warning" | "error" | "secondary" }
> = {
  exact_edition_match: { label: "Exact Edition Match", variant: "success" },
  partial_match: { label: "Partial Match", variant: "warning" },
  unverified: { label: "Unverified Title Match", variant: "secondary" },
  edition_mismatch: { label: "Different Edition", variant: "error" },
};

export function BookPhotoScanner({
  initialCaptureMode,
  showFallbackNotice = true,
  requestedSlot,
  photos: controlledPhotos,
  onPhotosChange,
  autoAnalyzeOnCovers = true,
  reanalyzeTrigger,
  scannedIsbn13,
  onBarcodeDetectedOnBackCover,
  onApplyExtraction,
  onUseExtractedTitle,
  onSearchWithExtracted,
  onSelectOnlineCandidate,
}: {
  initialCaptureMode?: "camera" | "upload";
  showFallbackNotice?: boolean;
  requestedSlot?: OcrPageType | null;
  photos?: PhotoSlotItem[];
  onPhotosChange?: React.Dispatch<React.SetStateAction<PhotoSlotItem[]>>;
  autoAnalyzeOnCovers?: boolean;
  reanalyzeTrigger?: number;
  scannedIsbn13?: string | null;
  onBarcodeDetectedOnBackCover?: (rawBarcode: string) => void;
  onApplyExtraction: (result: OcrExtractionResult) => void;
  onUseExtractedTitle?: (title: string) => void;
  onSearchWithExtracted: (query: string, type: "title" | "author" | "isbn") => void;
  onSelectOnlineCandidate?: (
    candidate: SecondarySearchCandidate,
    extraction: OcrExtractionResult | null
  ) => void;
}) {
  const [internalPhotos, setInternalPhotos] = React.useState<PhotoSlotItem[]>([]);
  const photos = controlledPhotos ?? internalPhotos;
  const setPhotos = onPhotosChange ?? setInternalPhotos;
  const [extraPageType, setExtraPageType] = React.useState<OcrPageType>("last_page");
  const [ocrLanguage, setOcrLanguage] = React.useState<string>("eng");
  const [croppingId, setCroppingId] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (
      requestedSlot === "last_page" ||
      requestedSlot === "purchase_invoice" ||
      requestedSlot === "table_of_contents"
    ) {
      setExtraPageType(requestedSlot);
    }
  }, [requestedSlot]);

  // Live Camera Modal State (smartphone rear + laptop webcam)
  const [cameraModalPageType, setCameraModalPageType] = React.useState<OcrPageType | null>(null);
  const [videoDevices, setVideoDevices] = React.useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = React.useState<string>("");
  const [cameraError, setCameraError] = React.useState<string | null>(null);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const fileInputsRef = React.useRef<Record<string, HTMLInputElement | null>>({});
  const analysisAbortRef = React.useRef<AbortController | null>(null);
  const lastAutoSignatureRef = React.useRef<string | null>(null);
  const resultHandlers = React.useRef({ onApplyExtraction, onSelectOnlineCandidate });
  React.useEffect(() => {
    resultHandlers.current = { onApplyExtraction, onSelectOnlineCandidate };
  }, [onApplyExtraction, onSelectOnlineCandidate]);

  // OCR & Secondary Search State
  const [processingOcr, setProcessingOcr] = React.useState(false);
  const [ocrProgress, setOcrProgress] = React.useState(0);
  const [ocrStatusLabel, setOcrStatusLabel] = React.useState("");
  const [analyzingAndSearching, setAnalyzingAndSearching] = React.useState(false);
  const [extraction, setExtraction] = React.useState<OcrExtractionResult | null>(null);
  const [detectedBackBarcode, setDetectedBackBarcode] = React.useState<string | null>(null);
  const [uncertainFields, setUncertainFields] = React.useState<string[]>([]);
  const [editableText, setEditableText] = React.useState("");
  const [visionLoading, setVisionLoading] = React.useState(false);
  const [visionNotice, setVisionNotice] = React.useState<string | null>(null);
  const [secondaryQueries, setSecondaryQueries] = React.useState<string[]>([]);
  const [onlineMatches, setOnlineMatches] = React.useState<SecondarySearchCandidate[]>([]);
  const [secondaryLoading, setSecondaryLoading] = React.useState(false);
  const [secondaryError, setSecondaryError] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [runtimeSteps, setRuntimeSteps] = React.useState<{
    ocr: PhotoStepState;
    vision: PhotoStepState;
    google: PhotoStepState;
    gemini: PhotoStepState;
    openai: PhotoStepState;
    missingInfo: PhotoStepState;
    editionVerify: PhotoStepState;
    autoFill: PhotoStepState;
    ready: PhotoStepState;
    editionDetail?: string;
    visionDetail?: string;
    geminiQuotaLimited?: boolean;
  }>({
    ocr: "waiting",
    vision: "waiting",
    google: "waiting",
    gemini: "waiting",
    openai: "waiting",
    missingInfo: "waiting",
    editionVerify: "waiting",
    autoFill: "waiting",
    ready: "waiting",
  });

  const stopCameraStream = React.useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current && videoRef.current.srcObject) {
      const s = videoRef.current.srcObject as MediaStream;
      s.getTracks().forEach((t) => t.stop());
      videoRef.current.srcObject = null;
    }
  }, []);

  React.useEffect(() => {
    return () => {
      stopCameraStream();
      analysisAbortRef.current?.abort();
    };
  }, [stopCameraStream]);

  const startLiveCamera = async (pageType: OcrPageType, deviceId?: string) => {
    setCameraModalPageType(pageType);
    setCameraError(null);
    stopCameraStream();

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraError("Live webcam unavailable in this browser. Use Upload / Mobile Capture.");
      return;
    }

    try {
      const constraints: MediaStreamConstraints = {
        video: deviceId
          ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
          : { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      setVideoDevices(devices.filter((d) => d.kind === "videoinput"));
    } catch {
      setCameraError(
        "Camera permission blocked or no camera detected. You can capture or upload an image file below."
      );
    }
  };

  const captureFromLiveCamera = async () => {
    if (!videoRef.current || !cameraModalPageType) return;
    const video = videoRef.current;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.92)
    );
    if (!blob) return;

    const capturedFile = new File([blob], `${cameraModalPageType}-${Date.now()}.jpg`, {
      type: "image/jpeg",
    });
    const targetType = cameraModalPageType;
    stopCameraStream();
    setCameraModalPageType(null);
    await addFilesForPageType([capturedFile], targetType, true);
  };

  const addFilesForPageType = async (
    files: File[] | FileList | null,
    pageType: OcrPageType,
    replaceExistingForCore = false
  ) => {
    if (!files || files.length === 0) return;
    setError(null);

    const added: PhotoSlotItem[] = [];
    const len = files.length;
    for (let i = 0; i < len; i++) {
      const file = files[i];
      if (!file.type.startsWith("image/")) continue;
      try {
        const pre = await preprocessBookImage(file, 0);
        added.push({
          id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          file,
          pageType,
          rotation: 0,
          previewDataUrl: pre.previewDataUrl,
          ocrBlob: pre.ocrBlob,
          base64Jpeg: pre.base64Jpeg,
          imageWidth: pre.width,
          imageHeight: pre.height,
          sharpnessScore: pre.sharpnessScore,
          isBlurry: pre.isBlurry,
          isLowResolution: pre.isLowResolution,
          qualityWarnings: pre.qualityWarnings,
          compressedKb: Math.max(1, Math.round(pre.compressedBytes / 1024)),
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to preprocess uploaded image.");
      }
    }

    if (added.length > 0) {
      setPhotos((prev) => {
        if (replaceExistingForCore) {
          const filtered = prev.filter((p) => p.pageType !== pageType);
          return [...filtered, ...added];
        }
        return [...prev, ...added];
      });
    }
  };

  const reprocessPhoto = async (
    id: string,
    nextRot: 0 | 90 | 180 | 270,
    nextCrop?: CropRegionPct
  ) => {
    const target = photos.find((p) => p.id === id);
    if (!target) return;
    try {
      const pre = await preprocessBookImage(target.file, nextRot, nextCrop);
      setPhotos((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                rotation: nextRot,
                crop: nextCrop,
                previewDataUrl: pre.previewDataUrl,
                ocrBlob: pre.ocrBlob,
                base64Jpeg: pre.base64Jpeg,
                imageWidth: pre.width,
                imageHeight: pre.height,
                sharpnessScore: pre.sharpnessScore,
                isBlurry: pre.isBlurry,
                isLowResolution: pre.isLowResolution,
                qualityWarnings: pre.qualityWarnings,
                compressedKb: Math.max(1, Math.round(pre.compressedBytes / 1024)),
              }
            : p
        )
      );
    } catch {
      setError("Could not transform image.");
    }
  };

  const removePhoto = (id: string) => {
    setPhotos((prev) => prev.filter((p) => p.id !== id));
    if (croppingId === id) setCroppingId(null);
  };

  const runSecondaryOnlineSearch = async (
    ext: OcrExtractionResult,
    signal?: AbortSignal
  ): Promise<SecondarySearchCandidate[]> => {
    const hasQueryableData = Boolean(
      ext.title?.value || ext.isbn13?.value || ext.authors.length > 0
    );
    if (!hasQueryableData) {
      setRuntimeSteps((s) => ({
        ...s,
        google: "skipped",
        gemini: "skipped",
        openai: "skipped",
        missingInfo: "skipped",
        editionVerify: "skipped",
      }));
      return [];
    }

    setSecondaryLoading(true);
    setSecondaryError(null);
    setRuntimeSteps((s) => ({
      ...s,
      google: "active",
      gemini: "active",
      openai: "active",
      missingInfo: "active",
      editionVerify: "active",
    }));

    try {
      const res = await fetch("/api/books/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
        body: JSON.stringify({
          mode: "secondary_photo",
          captured: {
            title: ext.title?.value ?? null,
            authors: ext.authors ?? [],
            publisher: ext.publisherName?.value ?? null,
            edition: ext.edition?.value ?? null,
            year: ext.publisherYear?.value ?? null,
            isbn13: ext.isbn13?.value ?? null,
          },
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        queriesExecuted?: string[];
        candidates?: SecondarySearchCandidate[];
        providerStatuses?: ProviderStatus[];
        error?: string;
      };
      if (signal?.aborted) return [];
      if (!res.ok) {
        setSecondaryError(body.error ?? `Secondary search failed (HTTP ${res.status}).`);
        setRuntimeSteps((s) => ({
          ...s,
          google: "error",
          gemini: "error",
          openai: "error",
          missingInfo: "error",
          editionVerify: "error",
        }));
        return [];
      }

      const cands = body.candidates ?? [];
      setSecondaryQueries(body.queriesExecuted ?? []);
      setOnlineMatches(cands);

      const pMap = new Map((body.providerStatuses ?? []).map((p) => [p.provider, p.status]));
      const mapState = (p: ProviderStatus["status"] | undefined): PhotoStepState =>
        p === "found"
          ? "done"
          : p === "auth_error" || p === "quota_exceeded" || p === "network_error" || p === "server_error"
            ? "error"
            : p === "not_found"
              ? "done"
              : "skipped";

      const top = cands[0];
      setRuntimeSteps((s) => ({
        ...s,
        google:
          mapState(pMap.get("google_books")) === "skipped"
            ? mapState(pMap.get("google_search"))
            : mapState(pMap.get("google_books")),
        gemini: pMap.get("gemini_research") === "quota_exceeded" ? "skipped" : mapState(pMap.get("gemini_research")),
        geminiQuotaLimited: pMap.get("gemini_research") === "quota_exceeded",
        openai: mapState(pMap.get("openai_research")),
        missingInfo: cands.length > 0 ? "done" : "skipped",
        editionVerify: top ? "done" : "skipped",
        editionDetail: top ? top.verdict.replace(/_/g, " ") : "No online edition match",
      }));

      return cands;
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return [];
      setSecondaryError("Network error running automatic secondary online search.");
      setRuntimeSteps((s) => ({
        ...s,
        google: "error",
        gemini: "error",
        openai: "error",
        missingInfo: "error",
        editionVerify: "error",
      }));
      return [];
    } finally {
      if (!signal?.aborted) setSecondaryLoading(false);
    }
  };

  const runFullPhotoAnalysisAndSearch = React.useCallback(async () => {
    if (photos.length === 0) return;
    analysisAbortRef.current?.abort();
    const ctrl = new AbortController();
    analysisAbortRef.current = ctrl;

    setError(null);
    setVisionNotice(null);
    setExtraction(null);
    setVisionLoading(false);
    setSecondaryLoading(false);
    setSecondaryError(null);
    setOnlineMatches([]);
    setDetectedBackBarcode(null);
    setAnalyzingAndSearching(true);
    setProcessingOcr(true);
    setOcrProgress(0);
    setOcrStatusLabel("Initializing free Tesseract OCR & back-cover barcode scanner...");
    setRuntimeSteps({
      ocr: "active",
      vision: "waiting",
      google: "waiting",
      gemini: "waiting",
      openai: "waiting",
      missingInfo: "waiting",
      editionVerify: "waiting",
      autoFill: "waiting",
      ready: "waiting",
    });

    let worker: Awaited<ReturnType<(typeof import("tesseract.js"))["createWorker"]>> | null =
      null;

    try {
      // Check Back Cover photos for readable barcodes first
      const backCoverPhoto = photos.find((p) => p.pageType === "back_cover");
      const decodedBarcode = backCoverPhoto
        ? await decodeBarcodeFromBackCoverUrl(backCoverPhoto.previewDataUrl)
        : null;
      if (ctrl.signal.aborted) return;

      if (decodedBarcode?.rawBarcode) {
        setDetectedBackBarcode(decodedBarcode.rawBarcode);
        onBarcodeDetectedOnBackCover?.(decodedBarcode.rawBarcode);
      }

      const pageInputs: OcrPageInput[] = [];
      const orientedVisionImages = new Map<string, string>();
      try {
        const { createWorker } = await import("tesseract.js");
        worker = await createWorker(ocrLanguage, 1, {
          logger: (m) => {
            if (ctrl.signal.aborted) return;
            if (typeof m.progress === "number") {
              setOcrProgress(Math.round(m.progress * 100));
            }
            if (m.status) {
              setOcrStatusLabel(m.status);
            }
          },
        });

        for (let i = 0; i < photos.length; i++) {
          if (ctrl.signal.aborted) return;
          const photo = photos[i];
          setOcrStatusLabel(
            `Extracting text ${i + 1} of ${photos.length} (${photo.pageType.replace(/_/g, " ")})...`
          );
          let result = await worker.recognize(photo.ocrBlob, {}, { blocks: true });
          let imageHeight = photo.imageHeight;
          let imageWidth = photo.imageWidth;
          let rotation = photo.rotation;
          const interior = photo.pageType === "title_page" || photo.pageType === "copyright_page";
          if (interior && photo.rotation === 0 && !photo.crop && imageWidth && imageHeight && imageWidth > imageHeight) {
            const markers = photo.pageType === "copyright_page"
              ? /\b(?:ISBN|edition|published\s+by|all\s+rights\s+reserved|copyright)\b/gi
              : /\b(?:dr\.|professor|published\s+by|publishers|written\s+by|department\s+of)\b/gi;
            const score = ({ data }: typeof result) => {
              const words = data.text.match(/\p{L}{3,}/gu)?.length ?? 0;
              return Math.min(30, words) * data.confidence / 100 + (data.text.match(markers)?.length ?? 0) * 20;
            };
            for (const angle of [90, 270] as const) {
              if (ctrl.signal.aborted || score(result) >= 63) break;
              const upright = await preprocessBookImage(photo.file, angle);
              const rectangle = photo.pageType === "title_page" ? {
                left: Math.round(upright.width * 0.23),
                top: Math.round(upright.height * 0.16),
                width: Math.round(upright.width * 0.63),
                height: Math.round(upright.height * 0.45),
              } : undefined;
              const candidate = await worker.recognize(upright.ocrBlob, rectangle ? { rectangle } : {}, { blocks: true });
              if (score(candidate) > score(result)) {
                result = candidate;
                imageHeight = upright.height;
                imageWidth = upright.width;
                rotation = angle;
                orientedVisionImages.set(photo.id, upright.base64Jpeg);
              }
            }
          }
          const lines = extractOcrLinesFromTesseractData(result.data, photo.pageType);
          pageInputs.push({
            pageType: photo.pageType,
            text: result.data.text ?? "",
            confidence: result.data.confidence ?? 0,
            rotationApplied: rotation,
            imageHeight,
            imageWidth,
            lines,
          });
        }
      } catch {
        if (ctrl.signal.aborted) return;
        setError("Text recognition could not read all photos. Trying image analysis with the available pages.");
      }
      if (ctrl.signal.aborted) return;

      const summary = extractStructuredOcrSummary(pageInputs);
      let finalExtraction = summary.structuredFields;
      if (!finalExtraction.isbn13?.value && decodedBarcode?.isbn13) {
        finalExtraction = {
          ...finalExtraction,
          isbn13: { value: decodedBarcode.isbn13, confidence: "high", sourcePage: "back_cover" },
          isbn10: decodedBarcode.isbn10
            ? { value: decodedBarcode.isbn10, confidence: "high", sourcePage: "back_cover" }
            : finalExtraction.isbn10,
        };
      }

      setUncertainFields(summary.uncertainFields);
      setExtraction(finalExtraction);
      setEditableText(finalExtraction.combinedText);
      setProcessingOcr(false);
      setRuntimeSteps((s) => ({ ...s, ocr: pageInputs.length === photos.length ? "done" : "error", vision: "active" }));

      // Optional server-side multimodal vision enhancement (Gemini Vision / OpenAI Vision + Pass 2 Verifier)
      try {
        setVisionLoading(true);
        const layoutHint = formatOcrLayoutHint(pageInputs) || finalExtraction.combinedText;
        const visionRes = await fetch("/api/books/analyze-images", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(20_000)]),
          body: JSON.stringify({
            images: [...photos].sort((a, b) =>
              Number(CORE_CAPTURE_CARDS.some((card) => card.pageType === b.pageType)) -
              Number(CORE_CAPTURE_CARDS.some((card) => card.pageType === a.pageType))
            ).slice(0, 6).map((p) => ({
              pageType: p.pageType,
              base64Jpeg: orientedVisionImages.get(p.id) ?? p.base64Jpeg,
            })),
            ocrTextHint: layoutHint.slice(0, 20_000) || undefined,
          }),
        });
        const vBody = (await visionRes.json().catch(() => ({}))) as {
          configured?: boolean;
          coverMismatchDetected?: boolean;
          coverMismatchReason?: string | null;
          conflictingFields?: string[];
          missingFields?: string[];
          verificationReport?: TwoPassVerificationReport;
          fieldEvidence?: Record<
            string,
            { originalText?: string | null; sourcePage?: string | null; evidence?: string | null }
          >;
          extracted?: {
            title?: string | null;
            subtitle?: string | null;
            authors?: string[];
            editors?: string[];
            translators?: string[];
            isbn13?: string | null;
            isbn10?: string | null;
            publisherName?: string | null;
            publisherYear?: string | null;
            reprintYear?: string | null;
            publisherPlace?: string | null;
            edition?: string | null;
            volume?: string | null;
            seriesName?: string | null;
            pageCount?: string | null;
            callNumber?: string | null;
            language?: string | null;
            detectedMrp?: string | null;
            invoicePrice?: string | null;
            billNumber?: string | null;
            billDate?: string | null;
            frontBackSameBook?: boolean;
            coverMismatchReason?: string | null;
            sourcePage?: OcrPageType;
            engine?: "gemini_vision" | "openai_vision";
          } | null;
          warnings?: string[];
        };

        if (ctrl.signal.aborted) return;
        if (visionRes.ok && vBody.configured && vBody.extracted) {
          const ext = vBody.extracted;
          const srcPage = ext.sourcePage ?? photos[0]?.pageType ?? "front_cover";
          const nextEvidence: NonNullable<OcrExtractionResult["fieldEvidence"]> = {
            ...(finalExtraction.fieldEvidence ?? {}),
          };
          if (vBody.fieldEvidence) {
            for (const [k, ev] of Object.entries(vBody.fieldEvidence)) {
              if (!ev) continue;
              const status: FieldVerificationLabel = vBody.verificationReport?.verified
                ? "Verified"
                : "Extracted from image";
              nextEvidence[k] = {
                originalOcrText:
                  ev.originalText ?? nextEvidence[k]?.originalOcrText ?? undefined,
                sourcePage: (ev.sourcePage as OcrPageType | undefined) ?? srcPage,
                evidence: ev.evidence ?? nextEvidence[k]?.evidence ?? undefined,
                status,
              };
            }
          }

          const mismatchFlag = Boolean(
            vBody.coverMismatchDetected || ext.frontBackSameBook === false
          );
          const mismatchText =
            vBody.coverMismatchReason ?? ext.coverMismatchReason ?? null;

          const visionConflicts = vBody.conflictingFields ?? [];
          const visionTitle = visionConflicts.includes("title") ? null : ext.title;
          const ocrTitle = finalExtraction.title;
          const titleEvidence = vBody.fieldEvidence?.title;
          const titleSource = photos.find((photo) => photo.pageType === titleEvidence?.sourcePage)?.pageType ?? srcPage;
          const visionField = visionTitle ? {
            value: visionTitle,
            confidence: "medium" as const,
            sourcePage: titleSource,
            originalOcrText: titleEvidence?.originalText ?? undefined,
          } : undefined;
          const resolvedTitle = resolvePhotoBookTitle(ocrTitle, visionField, [
            ...finalExtraction.authors, ...(ext.editors ?? []), ...(ext.translators ?? []),
          ]);
          const visionAuthors = visionConflicts.includes("authors") ? [] : (ext.authors ?? []).filter(
            (name) => !resolvedTitle.title || !sameBookIdentityText(name, resolvedTitle.title.value)
          );
          const ocrAuthors = finalExtraction.authors;
          const authorConflict = ocrAuthors.length > 0 && visionAuthors.length > 0 && !
            ocrAuthors.some((author) => visionAuthors.some((name) => sameBookIdentityText(author, name)));
          const useVisionAuthors = visionAuthors.length > 0 && !(authorConflict && finalExtraction.authorsConfidence === "high");
          const useVisionTitle = resolvedTitle.title === visionField && Boolean(visionField);
          const shareTitle = Boolean(ocrTitle && visionField && sameBookIdentityText(ocrTitle.value, visionField.value));
          if (resolvedTitle.title === ocrTitle && ocrTitle) {
            if (finalExtraction.fieldEvidence?.title) nextEvidence.title = finalExtraction.fieldEvidence.title;
            else delete nextEvidence.title;
          }
          if (!useVisionAuthors && finalExtraction.fieldEvidence?.authors) {
            nextEvidence.authors = finalExtraction.fieldEvidence.authors;
          }
          finalExtraction = {
            ...finalExtraction,
            engine:
              ext.engine === "openai_vision" ? "tesseract+openai" : "tesseract+gemini",
            title: resolvedTitle.title,
            subtitle: resolvedTitle.title && ext.subtitle && (useVisionTitle || (shareTitle && !finalExtraction.subtitle))
              ? { value: ext.subtitle, confidence: "medium", sourcePage: titleSource }
              : !resolvedTitle.title || useVisionTitle ? undefined : finalExtraction.subtitle,
            authors: useVisionAuthors ? visionAuthors : ocrAuthors,
            authorsConfidence: useVisionAuthors ? "medium" : finalExtraction.authorsConfidence,
            editors: ext.editors?.length ? ext.editors : finalExtraction.editors,
            translators: ext.translators?.length ? ext.translators : finalExtraction.translators,
            isbn13: finalExtraction.isbn13 ?? (ext.isbn13
              ? { value: ext.isbn13, confidence: "high", sourcePage: srcPage }
              : undefined),
            isbn10: ext.isbn10
              ? { value: ext.isbn10, confidence: "high", sourcePage: srcPage }
              : finalExtraction.isbn10,
            publisherName: ext.publisherName
              ? { value: ext.publisherName, confidence: "high", sourcePage: srcPage }
              : finalExtraction.publisherName,
            publisherYear: ext.publisherYear
              ? { value: ext.publisherYear, confidence: "high", sourcePage: srcPage }
              : finalExtraction.publisherYear,
            reprintYear: ext.reprintYear
              ? { value: ext.reprintYear, confidence: "medium", sourcePage: srcPage }
              : finalExtraction.reprintYear,
            publisherPlace: ext.publisherPlace
              ? { value: ext.publisherPlace, confidence: "high", sourcePage: srcPage }
              : finalExtraction.publisherPlace,
            edition: ext.edition
              ? { value: ext.edition, confidence: "high", sourcePage: srcPage }
              : finalExtraction.edition,
            volume: ext.volume
              ? { value: ext.volume, confidence: "high", sourcePage: srcPage }
              : finalExtraction.volume,
            seriesName: ext.seriesName
              ? { value: ext.seriesName, confidence: "medium", sourcePage: srcPage }
              : finalExtraction.seriesName,
            pageCount: ext.pageCount
              ? { value: ext.pageCount, confidence: "high", sourcePage: srcPage }
              : finalExtraction.pageCount,
            callNumber: ext.callNumber
              ? { value: ext.callNumber, confidence: "medium", sourcePage: srcPage }
              : finalExtraction.callNumber,
            language: ext.language ?? finalExtraction.language,
            detectedMrp: ext.detectedMrp ?? finalExtraction.detectedMrp,
            invoicePrice: ext.invoicePrice
              ? { value: ext.invoicePrice, confidence: "medium", sourcePage: "purchase_invoice" }
              : finalExtraction.invoicePrice,
            billNumber: ext.billNumber
              ? { value: ext.billNumber, confidence: "medium", sourcePage: "purchase_invoice" }
              : finalExtraction.billNumber,
            billDate: ext.billDate
              ? { value: ext.billDate, confidence: "medium", sourcePage: "purchase_invoice" }
              : finalExtraction.billDate,
            fieldEvidence: nextEvidence,
            conflictingFields: [...new Set([
              ...visionConflicts,
              ...(resolvedTitle.conflict ? ["title"] : []),
              ...(authorConflict ? ["authors"] : []),
            ])],
            missingFields: vBody.missingFields ?? finalExtraction.missingFields,
            coverMismatchDetected: mismatchFlag,
            coverMismatchReason: mismatchText,
            verificationReport: vBody.verificationReport,
            suggestedTitleQuery: resolvedTitle.title?.value ?? "",
            suggestedAuthorQuery: useVisionAuthors ? visionAuthors[0] : finalExtraction.suggestedAuthorQuery,
          };
          setExtraction(finalExtraction);
          const engLabel = ext.engine === "openai_vision" ? "OpenAI Vision" : "Gemini Vision";
          setVisionNotice(
            vBody.verificationReport
              ? `Enhanced with ${engLabel} + Pass 2 Verification (${vBody.verificationReport.verifierProvider}).`
              : `Enhanced with ${engLabel}.`
          );
          setRuntimeSteps((s) => ({ ...s, vision: "done", visionDetail: engLabel }));
        } else {
          if (vBody.warnings?.length) setVisionNotice(vBody.warnings[0]);
          setRuntimeSteps((s) => ({
            ...s,
            vision: "skipped",
            visionDetail: vBody.warnings?.[0] ?? "Free Tesseract OCR used",
          }));
        }
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        setVisionNotice("Cloud Vision unavailable; free Tesseract OCR results retained.");
        setRuntimeSteps((s) => ({ ...s, vision: "skipped", visionDetail: "Cloud vision skipped" }));
      } finally {
        if (!ctrl.signal.aborted) setVisionLoading(false);
      }

      if (ctrl.signal.aborted) return;

      const photoIsbns = new Set([
        scannedIsbn13, decodedBarcode?.isbn13, finalExtraction.isbn13?.value,
      ].map((value) => value ? normalizeIsbn(value).isbn13 : null).filter(Boolean));
      const credits = [
        ...finalExtraction.authors,
        ...summary.structuredFields.authors,
        ...(finalExtraction.editors ?? []),
        ...(finalExtraction.translators ?? []),
      ];
      const invalidTitle = finalExtraction.title &&
        photoTitleConflictsWithCredit(finalExtraction.title.value, credits);
      if (invalidTitle || finalExtraction.title?.confidence === "low") {
        const ocr = summary.structuredFields;
        const reliableOcrTitle = ocr.title && ocr.title.confidence !== "low" &&
          !photoTitleConflictsWithCredit(ocr.title.value, credits);
        finalExtraction = {
          ...finalExtraction,
          title: reliableOcrTitle ? ocr.title : undefined,
          subtitle: reliableOcrTitle ? ocr.subtitle : undefined,
          suggestedTitleQuery: reliableOcrTitle ? ocr.suggestedTitleQuery : "",
        };
      }
      if (finalExtraction.authorsConfidence === "low") {
        finalExtraction = { ...finalExtraction, authors: [], suggestedAuthorQuery: "" };
      }
      if (photoIsbns.size > 1) {
        finalExtraction = {
          ...finalExtraction,
          coverMismatchDetected: true,
          coverMismatchReason: "The scanned barcode and/or book photos show different ISBNs. Check the book and replace the mismatched photos.",
        };
      }
      setUncertainFields([...new Set([
        ...summary.uncertainFields,
        ...(finalExtraction.conflictingFields ?? []),
        ...(!finalExtraction.title ? ["title"] : []),
        ...(!finalExtraction.authors.length ? ["authors"] : []),
      ])]);
      setExtraction(finalExtraction);
      if (finalExtraction.coverMismatchDetected) {
        setRuntimeSteps((s) => ({ ...s, autoFill: "skipped", ready: "error" }));
        return;
      }

      // Apply readable photo fields even while the optional catalogue search is pending.
      const hasPhotoFields = Boolean(
        finalExtraction.title?.value ||
        finalExtraction.authors.length > 0 ||
        finalExtraction.isbn13?.value ||
        finalExtraction.publisherName?.value ||
        finalExtraction.publisherYear?.value ||
        finalExtraction.publisherPlace?.value ||
        finalExtraction.edition?.value ||
        finalExtraction.volume?.value ||
        finalExtraction.pageCount?.value ||
        finalExtraction.subjectName?.value ||
        finalExtraction.keywords.length > 0 ||
        finalExtraction.invoicePrice?.value ||
        finalExtraction.billNumber?.value ||
        finalExtraction.billDate?.value ||
        finalExtraction.callNumber?.value
      );
      if (hasPhotoFields) {
        resultHandlers.current.onApplyExtraction(finalExtraction);
        setRuntimeSteps((s) => ({ ...s, autoFill: "done", ready: "done" }));
      }

      const cands = await runSecondaryOnlineSearch(finalExtraction, ctrl.signal);
      if (ctrl.signal.aborted) return;
      const bestMatch = cands.find((c) =>
        c.mismatchReasons.length === 0 &&
        (c.verdict === "exact_edition_match" || c.matchReasons.some((reason) => reason.startsWith("Exact ISBN match")))
      );
      const { onSelectOnlineCandidate } = resultHandlers.current;
      if (bestMatch && onSelectOnlineCandidate) {
        onSelectOnlineCandidate(bestMatch, finalExtraction);
        setRuntimeSteps((s) => ({ ...s, autoFill: "done", ready: "done" }));
      } else if (!hasPhotoFields) {
        setError("No book details could be read. Upload a clear title page and copyright page, or enter the details manually.");
        setRuntimeSteps((s) => ({ ...s, autoFill: "skipped", ready: "error" }));
      }
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return;
      setError(
        err instanceof Error
          ? `OCR failed: ${err.message}`
          : "OCR extraction failed. Ensure images are clear and legible."
      );
      setRuntimeSteps((s) => ({ ...s, ocr: "error" }));
    } finally {
      if (worker) {
        await worker.terminate().catch(() => {});
      }
      if (analysisAbortRef.current === ctrl) {
        setProcessingOcr(false);
        setAnalyzingAndSearching(false);
      }
    }
  }, [ocrLanguage, onBarcodeDetectedOnBackCover, photos, scannedIsbn13]);

  // Refresh the extraction when any page is added or adjusted.
  const hasTitlePage = photos.some((p) => p.pageType === "title_page");
  const hasFrontAndSupportingPage = photos.some((p) => p.pageType === "front_cover") &&
    photos.some((p) => p.pageType === "back_cover" || p.pageType === "copyright_page");
  const canAutoAnalyze = autoAnalyzeOnCovers && (hasTitlePage || hasFrontAndSupportingPage);
  React.useEffect(() => {
    const sig = JSON.stringify([ocrLanguage, ...photos.map(({ id, rotation, crop }) => [id, rotation, crop])]);
    if (lastAutoSignatureRef.current === sig) return;
    if (!canAutoAnalyze) {
      if (lastAutoSignatureRef.current) {
        analysisAbortRef.current?.abort();
        lastAutoSignatureRef.current = null;
        setExtraction(null);
        setVisionLoading(false);
        setSecondaryLoading(false);
      }
      return;
    }
    lastAutoSignatureRef.current = sig;
    void runFullPhotoAnalysisAndSearch();
  }, [canAutoAnalyze, ocrLanguage, photos, runFullPhotoAnalysisAndSearch]);

  const lastReanalyzeTriggerRef = React.useRef<number | undefined>(reanalyzeTrigger);
  React.useEffect(() => {
    if (
      reanalyzeTrigger !== undefined &&
      reanalyzeTrigger !== lastReanalyzeTriggerRef.current &&
      reanalyzeTrigger > 0 &&
      photos.length > 0
    ) {
      lastReanalyzeTriggerRef.current = reanalyzeTrigger;
      void runFullPhotoAnalysisAndSearch();
    }
  }, [reanalyzeTrigger, photos.length, runFullPhotoAnalysisAndSearch]);

  const handleReparseAndResearch = async () => {
    const parsed = parseEditedBookOcr(editableText, photos[0]?.pageType ?? "front_cover");
    if (scannedIsbn13 && parsed.isbn13?.value && parsed.isbn13.value !== scannedIsbn13) {
      setError("The edited ISBN does not match the scanned barcode. Check the ISBN and try again.");
      return;
    }
    setError(null);
    setExtraction(parsed);
    setUncertainFields(parsed.lowConfidenceFields ?? []);
    if (parsed.title && parsed.title.confidence !== "low") onApplyExtraction(parsed);
    await runSecondaryOnlineSearch(parsed);
  };

  const hasFrontCover = photos.some((p) => p.pageType === "front_cover");
  const photoForSlot = (pageType: OcrPageType) =>
    photos.find((p) => p.pageType === pageType);

  const renderPhotoControls = (photo: PhotoSlotItem, coreMode = false) => {
    const isCropping = croppingId === photo.id;
    const crop = photo.crop ?? { xPct: 0, yPct: 0, wPct: 100, hPct: 100 };

    return (
      <div className="space-y-2">
        <div className="relative overflow-hidden rounded-lg border border-slate-200 bg-slate-100 aspect-[4/3]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={photo.previewDataUrl}
            alt={photo.pageType}
            className="h-full w-full object-contain"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-[#64748B]">
          <span>Compressed: {photo.compressedKb} KB</span>
          <span>Sharpness: {photo.sharpnessScore}</span>
        </div>

        {photo.qualityWarnings.length > 0 && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
            {photo.qualityWarnings.map((w, idx) => (
              <p key={idx}>• {w}</p>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-[11px]"
            onClick={() =>
              void reprocessPhoto(
                photo.id,
                ((photo.rotation + 90) % 360) as 0 | 90 | 180 | 270,
                photo.crop
              )
            }
            title="Rotate 90 degrees"
          >
            <RotateCw className="h-3 w-3" />
            <span>Rotate</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant={isCropping ? "default" : "outline"}
            className="h-7 px-2 text-[11px]"
            onClick={() => setCroppingId(isCropping ? null : photo.id)}
          >
            <Crop className="h-3 w-3" />
            <span>Crop</span>
          </Button>
          {coreMode && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-[11px]"
              onClick={() => void startLiveCamera(photo.pageType)}
            >
              <RefreshCw className="h-3 w-3" />
              <span>Retake</span>
            </Button>
          )}
          <button
            type="button"
            onClick={() => removePhoto(photo.id)}
            className="ml-auto p-1 text-slate-400 hover:text-[#DC2626] cursor-pointer"
            aria-label="Remove image"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>

        {isCropping && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-2 space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between font-medium text-[#065F46]">
              <span>Crop Region (%)</span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  className="underline cursor-pointer"
                  onClick={() =>
                    void reprocessPhoto(photo.id, photo.rotation, {
                      xPct: 8,
                      yPct: 8,
                      wPct: 84,
                      hPct: 84,
                    })
                  }
                >
                  Trim Margins
                </button>
                <button
                  type="button"
                  className="underline cursor-pointer"
                  onClick={() => void reprocessPhoto(photo.id, photo.rotation, undefined)}
                >
                  Reset
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="flex flex-col">
                Left ({crop.xPct}%)
                <input
                  type="range"
                  min={0}
                  max={45}
                  value={crop.xPct}
                  onChange={(e) => {
                    const x = Number(e.target.value);
                    void reprocessPhoto(photo.id, photo.rotation, {
                      ...crop,
                      xPct: x,
                      wPct: Math.max(20, Math.min(100 - x, crop.wPct)),
                    });
                  }}
                />
              </label>
              <label className="flex flex-col">
                Top ({crop.yPct}%)
                <input
                  type="range"
                  min={0}
                  max={45}
                  value={crop.yPct}
                  onChange={(e) => {
                    const y = Number(e.target.value);
                    void reprocessPhoto(photo.id, photo.rotation, {
                      ...crop,
                      yPct: y,
                      hPct: Math.max(20, Math.min(100 - y, crop.hPct)),
                    });
                  }}
                />
              </label>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="rounded-xl border border-emerald-200 bg-white p-5 space-y-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
      {showFallbackNotice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-sm font-medium text-[#065F46]">
          We could not identify this book using its barcode. Capture the book covers to continue AI
          research.
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
            <ScanText className="h-4 w-4 text-[#065F46]" />
            <span>AI Book Photo Scanner (Free Tesseract OCR + Automatic Web Research)</span>
          </h4>
          <p className="text-xs text-[#64748B]">
            Capture using smartphone rear camera or laptop webcam, or upload book images. Printed
            MRP is never copied into Purchase Price.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="OCR Book Language"
            value={ocrLanguage}
            onChange={(e) => setOcrLanguage(e.target.value)}
            className="h-9 text-xs w-44"
          >
            {OCR_LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                Script: {opt.label}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Additional page type"
            value={extraPageType}
            onChange={(e) => setExtraPageType(e.target.value as OcrPageType)}
            className="h-9 text-xs w-44"
          >
            {EXTRA_PAGE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                Extra: {opt.label}
              </option>
            ))}
          </Select>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => fileInputsRef.current[`extra-${extraPageType}`]?.click()}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Add Extra Page</span>
          </Button>
          <input
            ref={(el) => {
              fileInputsRef.current[`extra-${extraPageType}`] = el;
            }}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              void addFilesForPageType(e.target.files, extraPageType, false);
              e.target.value = "";
            }}
          />
        </div>
      </div>

      {/* 4 Core Responsive Capture Cards: Front Cover, Back Cover, Title Page, Copyright Page */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {CORE_CAPTURE_CARDS.map((card) => {
          const item = photoForSlot(card.pageType);
          const isRequested = requestedSlot === card.pageType;
          return (
            <div
              key={card.pageType}
              className={`rounded-xl border p-3 flex flex-col justify-between gap-3 ${
                isRequested
                  ? "border-emerald-500 ring-2 ring-emerald-200 bg-emerald-50/40"
                  : "border-slate-200 bg-slate-50/60"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#0F172A]">{card.title}</span>
                <Badge variant={card.requirementVariant} className="text-[10px]">
                  {card.requirementLabel}
                </Badge>
              </div>

              {item ? (
                renderPhotoControls(item, true)
              ) : (
                <div className="rounded-lg border border-dashed border-slate-300 bg-white p-4 text-center space-y-2.5">
                  <p className="text-[11px] text-[#64748B]">
                    No {card.title.toLowerCase()} captured yet
                  </p>
                  <div className="flex flex-wrap justify-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant={initialCaptureMode === "camera" ? "default" : "outline"}
                      className="h-8 px-2.5 text-xs"
                      onClick={() => void startLiveCamera(card.pageType)}
                    >
                      <Camera className="h-3.5 w-3.5" />
                      <span>
                        {card.pageType === "front_cover"
                          ? "Capture Front Cover"
                          : card.pageType === "back_cover"
                            ? "Capture Back Cover"
                            : "Camera"}
                      </span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 px-2.5 text-xs"
                      onClick={() => fileInputsRef.current[card.pageType]?.click()}
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>
                        {card.pageType === "front_cover"
                          ? "Upload Front Cover"
                          : card.pageType === "back_cover"
                            ? "Upload Back Cover"
                            : "Upload"}
                      </span>
                    </Button>
                  </div>
                </div>
              )}

              <input
                ref={(el) => {
                  fileInputsRef.current[card.pageType] = el;
                }}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  void addFilesForPageType(e.target.files, card.pageType, true);
                  e.target.value = "";
                }}
              />
            </div>
          );
        })}
      </div>

      {/* Extra Added Images (Table of Contents, Last Numbered Page, Purchase Invoice) */}
      {photos.filter(
        (p) =>
          p.pageType === "table_of_contents" ||
          p.pageType === "last_page" ||
          p.pageType === "purchase_invoice"
      ).length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {photos
            .filter(
              (p) =>
                p.pageType === "table_of_contents" ||
                p.pageType === "last_page" ||
                p.pageType === "purchase_invoice"
            )
            .map((p) => (
              <div key={p.id} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <Badge variant="info" className="text-[10px]">
                    {p.pageType === "purchase_invoice"
                      ? "Purchase Invoice"
                      : p.pageType === "table_of_contents"
                        ? "Table of Contents"
                        : "Last Page"}
                  </Badge>
                </div>
                {renderPhotoControls(p, false)}
              </div>
            ))}
        </div>
      )}

      {/* Live Camera Capture Viewfinder (Smartphone rear / Laptop webcam) */}
      {cameraModalPageType && (
        <div className="rounded-xl border-2 border-[#065F46] bg-slate-950 p-4 text-white space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold">
              Live Camera Capture — {cameraModalPageType.replace("_", " ").toUpperCase()}
            </span>
            <div className="flex items-center gap-2">
              {videoDevices.length > 1 && (
                <Select
                  value={selectedDeviceId}
                  onChange={(e) => {
                    setSelectedDeviceId(e.target.value);
                    void startLiveCamera(cameraModalPageType, e.target.value);
                  }}
                  className="h-8 bg-slate-900 text-white text-xs border-slate-700"
                >
                  {videoDevices.map((d, idx) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Camera ${idx + 1}`}
                    </option>
                  ))}
                </Select>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  stopCameraStream();
                  setCameraModalPageType(null);
                }}
              >
                <X className="h-3.5 w-3.5" />
                <span>Close</span>
              </Button>
            </div>
          </div>

          {cameraError ? (
            <div className="rounded-lg bg-amber-950/80 border border-amber-700 p-3 text-xs space-y-2">
              <p>{cameraError}</p>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => {
                  const type = cameraModalPageType;
                  stopCameraStream();
                  setCameraModalPageType(null);
                  void addFilesForPageType(e.target.files, type, true);
                }}
              />
            </div>
          ) : (
            <div className="space-y-3">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full max-h-80 rounded-lg bg-black object-contain"
              />
              <div className="flex justify-center gap-3">
                <Button type="button" onClick={() => void captureFromLiveCamera()}>
                  <Camera className="h-4 w-4" />
                  <span>Capture Photo</span>
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Primary Action Bar */}
      {photos.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="button"
            disabled={processingOcr || analyzingAndSearching}
            onClick={() => void runFullPhotoAnalysisAndSearch()}
          >
            {processingOcr || analyzingAndSearching ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            <span>
              {analyzingAndSearching
                ? "Analyzing & Searching Online..."
                : `Analyze Photos & Find Book Details (${photos.length})`}
            </span>
          </Button>
          {!hasFrontCover && (
            <span className="text-xs text-[#D97706]">
              Tip: Add the Front Cover photo for strongest edition identification.
            </span>
          )}
          {detectedBackBarcode && (
            <Badge variant="info" className="font-mono text-[11px]">
              Back Cover Barcode: {detectedBackBarcode}
            </Badge>
          )}
        </div>
      )}

      {/* Real-Time AI Photo Processing Status Checklist (Section 9) */}
      {(photos.length > 0 || analyzingAndSearching || extraction) && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
          <p className="text-xs font-semibold text-[#0F172A]">
            Real-Time AI Book Identification Status
          </p>
          {runtimeSteps.geminiQuotaLimited && (
            <p className="text-xs text-amber-900">Gemini web search reached its quota. Photo text recognition and catalogue matches are still available.</p>
          )}
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3 text-[11px]">
            {(
              [
                {
                  key: "front",
                  label: "Front Cover Captured",
                  state: photos.some((p) => p.pageType === "front_cover") ? "done" : "waiting",
                },
                {
                  key: "back",
                  label: "Back Cover Captured",
                  state: photos.some((p) => p.pageType === "back_cover") ? "done" : "waiting",
                },
                { key: "ocr", label: "Extracting Book Text", state: runtimeSteps.ocr },
                {
                  key: "vision",
                  label: "Analyzing Book Images",
                  state: runtimeSteps.vision,
                  detail: runtimeSteps.visionDetail,
                },
                { key: "google", label: "Searching Google", state: runtimeSteps.google },
                { key: "gemini", label: "Searching Gemini", state: runtimeSteps.gemini },
                { key: "openai", label: "Searching OpenAI", state: runtimeSteps.openai },
                {
                  key: "missing",
                  label: "Finding Missing Information",
                  state: runtimeSteps.missingInfo,
                },
                {
                  key: "verify",
                  label: "Verifying Book Edition",
                  state: runtimeSteps.editionVerify,
                  detail: runtimeSteps.editionDetail,
                },
                { key: "fill", label: "Auto-filling Book Details", state: runtimeSteps.autoFill },
                { key: "ready", label: "Ready for Verification", state: runtimeSteps.ready },
              ] satisfies PhotoStepStatus[]
            ).map((step) => (
              <div
                key={step.key}
                className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5"
              >
                <span className="font-medium text-[#0F172A] truncate" title={step.detail}>
                  {step.label}
                </span>
                <Badge
                  variant={
                    step.state === "done"
                      ? "success"
                      : step.state === "active"
                        ? "info"
                        : step.state === "error"
                          ? "error"
                          : "secondary"
                  }
                  className="text-[10px] px-1.5 py-0 shrink-0"
                >
                  {step.state === "done"
                    ? "Done"
                    : step.state === "active"
                      ? "Running"
                      : step.state === "error"
                        ? "Error"
                        : step.state === "skipped"
                          ? "Skipped"
                          : "Waiting"}
                </Badge>
              </div>
            ))}
          </div>
        </div>
      )}

      {(processingOcr || analyzingAndSearching) && (
        <div className="space-y-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3">
          <p className="text-xs font-semibold text-[#065F46]">
            Analyzing book images and searching online for matching information.
          </p>
          <div className="flex justify-between text-[11px] font-medium text-[#065F46]">
            <span>{ocrStatusLabel || "Running OCR..."}</span>
            <span>{ocrProgress}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-emerald-100">
            <div
              className="h-full bg-[#065F46] transition-all duration-200"
              style={{ width: `${ocrProgress}%` }}
            />
          </div>
          {visionLoading && (
            <p className="text-[11px] text-[#065F46]">
              Running optional server-side Vision enhancement...
            </p>
          )}
        </div>
      )}

      {visionNotice && (
        <p className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">
          {visionNotice}
        </p>
      )}
      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-[#DC2626]">
          {error}
        </p>
      )}

      {/* Side-by-Side Results: Extracted Book Image Info vs Matching Online Search Results */}
      {extraction && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 border-t border-slate-200 pt-4">
          {/* LEFT: Extracted Book Information */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-[#065F46]">
                1. Extracted from Book Images
              </span>
              <Badge variant="info">{extraction.engine}</Badge>
            </div>

            {extraction.coverMismatchDetected && (
              <div className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-2.5 text-xs text-red-900">
                <AlertTriangle className="h-4 w-4 shrink-0 text-[#DC2626] mt-0.5" />
                <span>
                  <strong>Front / Back Cover Mismatch Warning:</strong>{" "}
                  {extraction.coverMismatchReason ||
                    "Front cover and back cover photos appear to belong to different books. Verify title and ISBN before saving."}
                </span>
              </div>
            )}

            {extraction.detectedMrp && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-950">
                <AlertTriangle className="h-4 w-4 shrink-0 text-[#D97706] mt-0.5" />
                <span>
                  Detected printed cover <strong>{extraction.detectedMrp}</strong>. This is NOT
                  copied into Purchase Price (#9).
                </span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
              <div>
                <strong>Title:</strong> {extraction.title?.value || "—"}
              </div>
              {extraction.subtitle?.value && (
                <div>
                  <strong>Sub-Title:</strong> {extraction.subtitle.value}
                </div>
              )}
              <div>
                <strong>Authors:</strong> {extraction.authors.join(", ") || "—"}
              </div>
              {extraction.editors && extraction.editors.length > 0 && (
                <div>
                  <strong>Editors:</strong> {extraction.editors.join(", ")}
                </div>
              )}
              {extraction.translators && extraction.translators.length > 0 && (
                <div>
                  <strong>Translators:</strong> {extraction.translators.join(", ")}
                </div>
              )}
              <div>
                <strong>ISBN-13:</strong> {extraction.isbn13?.value || "—"}
              </div>
              <div>
                <strong>Publisher:</strong> {extraction.publisherName?.value || "—"}
              </div>
              <div>
                <strong>Year / Place:</strong> {extraction.publisherYear?.value || "—"} /{" "}
                {extraction.publisherPlace?.value || "—"}
                {extraction.reprintYear?.value
                  ? ` (Reprint: ${extraction.reprintYear.value})`
                  : ""}
              </div>
              <div>
                <strong>Edition / Pages:</strong> {extraction.edition?.value || "—"} /{" "}
                {extraction.pageCount?.value || "—"}
              </div>
            </div>

            {uncertainFields.length > 0 && (
              <p className="text-[11px] text-[#D97706]">
                Needs librarian review: <strong>{uncertainFields.join(", ")}</strong>
              </p>
            )}

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-medium text-[#64748B]">
                  Observed Raw OCR Text (editable)
                </label>
                <button
                  type="button"
                  disabled={analyzingAndSearching || extraction.coverMismatchDetected}
                  onClick={() => void handleReparseAndResearch()}
                  className="text-[11px] font-medium text-[#065F46] hover:underline cursor-pointer"
                >
                  Re-Parse &amp; Re-Search
                </button>
              </div>
              <textarea
                rows={4}
                value={editableText}
                onChange={(e) => setEditableText(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white p-2 text-xs font-mono text-[#0F172A]"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={analyzingAndSearching || extraction.coverMismatchDetected}
                onClick={() => onApplyExtraction(extraction)}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Populate Form From Photos Only</span>
              </Button>
              {onUseExtractedTitle && extraction.title && extraction.title.confidence !== "low" && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={analyzingAndSearching || extraction.coverMismatchDetected}
                  onClick={() => onUseExtractedTitle(extraction.title!.value)}
                >
                  Use Extracted Title
                </Button>
              )}
              {extraction.suggestedTitleQuery && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    onSearchWithExtracted(extraction.suggestedTitleQuery, "title")
                  }
                >
                  <Search className="h-3.5 w-3.5" />
                  <span>Manual Title Search</span>
                </Button>
              )}
            </div>
          </div>

          {/* RIGHT: Automatic Secondary Web Search Matching Results */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-[#065F46]">
                2. Matching Online Search Results
              </span>
              {secondaryLoading && (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#065F46]" />
              )}
            </div>

            {secondaryQueries.length > 0 && (
              <p className="text-[11px] text-[#64748B]">
                Queries: {secondaryQueries.slice(0, 3).join(" · ")}
              </p>
            )}

            {secondaryError && (
              <p className="text-xs text-[#DC2626]">{secondaryError}</p>
            )}

            {!secondaryLoading && onlineMatches.length === 0 && (
              <p className="text-xs text-[#64748B]">
                No matching online edition found yet. You can refine the extracted OCR text and
                click &ldquo;Re-Parse &amp; Re-Search&rdquo;, or use &ldquo;Populate Form From
                Photos Only&rdquo;.
              </p>
            )}

            <div className="space-y-2 max-h-80 overflow-y-auto">
              {onlineMatches.map((cand, idx) => {
                const vBadge = VERDICT_BADGE[cand.verdict] ?? VERDICT_BADGE.unverified;
                return (
                  <div
                    key={`${cand.metadata.isbn_13 ?? cand.metadata.title}-${idx}`}
                    className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-1.5 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-[#0F172A] truncate">
                          {cand.metadata.title}
                        </p>
                        <p className="text-[11px] text-[#64748B] truncate">
                          {cand.metadata.authors.join(", ") || "Unknown"} ·{" "}
                          {cand.metadata.publisher_name || "—"} (
                          {cand.metadata.publisher_year || "—"}) ·{" "}
                          {cand.metadata.edition || "No edition"} ·{" "}
                          {cand.metadata.isbn_13 || "No ISBN"}
                        </p>
                      </div>
                      <Badge variant={vBadge.variant} className="text-[10px]">
                        {vBadge.label}
                      </Badge>
                    </div>

                    {(cand.matchReasons.length > 0 || cand.mismatchReasons.length > 0) && (
                      <p className="text-[11px] text-[#64748B]">
                        {cand.matchReasons.join(" · ")}
                        {cand.mismatchReasons.length > 0
                          ? ` | Mismatch: ${cand.mismatchReasons.join("; ")}`
                          : ""}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="text-[10px] font-mono text-[#64748B]">
                        Source: {cand.metadata.metadata_source}
                      </span>
                      <div className="flex items-center gap-2">
                        {cand.sourceUrl && (
                          <a
                            href={cand.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-[#065F46] hover:underline"
                          >
                            <span>Source</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          className="h-7 px-2.5 text-[11px]"
                          disabled={analyzingAndSearching || extraction.coverMismatchDetected || cand.verdict === "edition_mismatch"}
                          onClick={() => {
                            if (onSelectOnlineCandidate) {
                              onSelectOnlineCandidate(cand, extraction);
                            } else {
                              onApplyExtraction(extraction);
                            }
                          }}
                        >
                          Use &amp; Merge Edition
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
