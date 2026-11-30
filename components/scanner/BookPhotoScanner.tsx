"use client";

import * as React from "react";
import {
  Camera,
  Upload,
  RotateCw,
  Trash2,
  Sparkles,
  ScanText,
  Search,
  CheckCircle2,
  AlertTriangle,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { preprocessBookImage } from "@/lib/ocr/imagePreprocess";
import { parseOcrBookPages, type OcrPageInput } from "@/services/bookOcrParser";
import type { OcrExtractionResult, OcrPageType } from "@/types";

interface PhotoItem {
  id: string;
  file: File;
  pageType: OcrPageType;
  rotation: 0 | 90 | 180 | 270;
  previewDataUrl: string;
  ocrBlob: Blob;
  base64Jpeg: string;
}

const PAGE_TYPE_OPTIONS: Array<{ value: OcrPageType; label: string }> = [
  { value: "title_page", label: "Title Page" },
  { value: "copyright_page", label: "Copyright Page" },
  { value: "front_cover", label: "Front Cover" },
  { value: "back_cover", label: "Back Cover" },
  { value: "last_page", label: "Last Numbered Page" },
  { value: "purchase_invoice", label: "Purchase Invoice" },
];

export function BookPhotoScanner({
  initialCaptureMode,
  onApplyExtraction,
  onSearchWithExtracted,
}: {
  initialCaptureMode?: "camera" | "upload";
  onApplyExtraction: (result: OcrExtractionResult) => void;
  onSearchWithExtracted: (query: string, type: "title" | "author" | "isbn") => void;
}) {
  const uploadInputRef = React.useRef<HTMLInputElement | null>(null);
  const cameraInputRef = React.useRef<HTMLInputElement | null>(null);

  const [photos, setPhotos] = React.useState<PhotoItem[]>([]);
  const [defaultPageType, setDefaultPageType] = React.useState<OcrPageType>("title_page");
  const [processingOcr, setProcessingOcr] = React.useState(false);
  const [ocrProgress, setOcrProgress] = React.useState(0);
  const [ocrStatusLabel, setOcrStatusLabel] = React.useState("");
  const [extraction, setExtraction] = React.useState<OcrExtractionResult | null>(null);
  const [editableText, setEditableText] = React.useState("");
  const [visionLoading, setVisionLoading] = React.useState(false);
  const [visionNotice, setVisionNotice] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const addFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(null);

    const added: PhotoItem[] = [];
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      if (!file.type.startsWith("image/")) continue;
      try {
        const pre = await preprocessBookImage(file, 0);
        added.push({
          id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          file,
          pageType: defaultPageType,
          rotation: 0,
          previewDataUrl: pre.previewDataUrl,
          ocrBlob: pre.ocrBlob,
          base64Jpeg: pre.base64Jpeg,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to preprocess uploaded image.");
      }
    }

    if (added.length > 0) {
      setPhotos((prev) => [...prev, ...added]);
    }
  };

  const rotatePhoto = async (id: string) => {
    const target = photos.find((p) => p.id === id);
    if (!target) return;
    const nextRot = ((target.rotation + 90) % 360) as 0 | 90 | 180 | 270;
    try {
      const pre = await preprocessBookImage(target.file, nextRot);
      setPhotos((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                rotation: nextRot,
                previewDataUrl: pre.previewDataUrl,
                ocrBlob: pre.ocrBlob,
                base64Jpeg: pre.base64Jpeg,
              }
            : p
        )
      );
    } catch {
      setError("Could not rotate image.");
    }
  };

  const removePhoto = (id: string) => {
    setPhotos((prev) => prev.filter((p) => p.id !== id));
  };

  const runFreeOcr = async () => {
    if (photos.length === 0) return;
    setError(null);
    setVisionNotice(null);
    setProcessingOcr(true);
    setOcrProgress(0);
    setOcrStatusLabel("Initializing free Tesseract OCR engine...");

    let worker: Awaited<ReturnType<(typeof import("tesseract.js"))["createWorker"]>> | null =
      null;

    try {
      const { createWorker } = await import("tesseract.js");
      worker = await createWorker("eng", 1, {
        logger: (m) => {
          if (typeof m.progress === "number") {
            setOcrProgress(Math.round(m.progress * 100));
          }
          if (m.status) {
            setOcrStatusLabel(m.status);
          }
        },
      });

      const pageInputs: OcrPageInput[] = [];
      for (let i = 0; i < photos.length; i++) {
        const photo = photos[i];
        setOcrStatusLabel(
          `Reading image ${i + 1} of ${photos.length} (${photo.pageType.replace("_", " ")})...`
        );
        const result = await worker.recognize(photo.ocrBlob);
        pageInputs.push({
          pageType: photo.pageType,
          text: result.data.text ?? "",
          confidence: result.data.confidence ?? 0,
          rotationApplied: photo.rotation,
        });
      }

      const parsed = parseOcrBookPages(pageInputs);
      setExtraction(parsed);
      setEditableText(parsed.combinedText);
    } catch (err) {
      setError(
        err instanceof Error
          ? `OCR failed: ${err.message}`
          : "OCR extraction failed. Ensure images are clear and legible."
      );
    } finally {
      if (worker) {
        await worker.terminate().catch(() => {});
      }
      setProcessingOcr(false);
    }
  };

  const handleReparseEditedText = () => {
    const fallbackPage: OcrPageInput = {
      pageType: photos[0]?.pageType ?? "title_page",
      text: editableText,
      confidence: 80,
      rotationApplied: 0,
    };
    const parsed = parseOcrBookPages([fallbackPage]);
    setExtraction(parsed);
  };

  const enhanceWithGeminiVision = async () => {
    if (photos.length === 0) return;
    setVisionLoading(true);
    setVisionNotice(null);
    setError(null);

    try {
      const res = await fetch("/api/ocr/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          images: photos.slice(0, 6).map((p) => ({
            pageType: p.pageType,
            base64Jpeg: p.base64Jpeg,
          })),
          ocrTextHint: editableText || undefined,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        configured?: boolean;
        error?: string;
        extracted?: {
          title?: string | null;
          subtitle?: string | null;
          authors?: string[];
          isbn13?: string | null;
          isbn10?: string | null;
          publisherName?: string | null;
          publisherYear?: string | null;
          publisherPlace?: string | null;
          edition?: string | null;
          volume?: string | null;
          pageCount?: string | null;
          callNumber?: string | null;
          subjectName?: string | null;
          keywords?: string[];
          detectedMrp?: string | null;
          invoicePrice?: string | null;
          billNumber?: string | null;
          billDate?: string | null;
          sourcePage?: OcrPageType;
        };
      };

      if (!res.ok || !body.extracted) {
        setVisionNotice(
          body.error ?? "Gemini Vision unavailable — free Tesseract OCR remains active."
        );
        return;
      }

      const ext = body.extracted;
      const srcPage = ext.sourcePage ?? photos[0]?.pageType ?? "title_page";

      const base: OcrExtractionResult = extraction ?? {
        rawTextByPage: [],
        combinedText: editableText,
        authors: [],
        keywords: [],
        lowConfidenceFields: [],
        engine: "gemini_vision",
        suggestedTitleQuery: "",
        suggestedAuthorQuery: "",
      };

      const merged: OcrExtractionResult = {
        ...base,
        engine: extraction ? "tesseract+gemini" : "gemini_vision",
        title: ext.title
          ? { value: ext.title, confidence: "high", sourcePage: srcPage }
          : base.title,
        subtitle: ext.subtitle
          ? { value: ext.subtitle, confidence: "high", sourcePage: srcPage }
          : base.subtitle,
        authors: ext.authors?.length ? ext.authors : base.authors,
        authorsConfidence: ext.authors?.length ? "high" : base.authorsConfidence,
        isbn13: ext.isbn13
          ? { value: ext.isbn13, confidence: "high", sourcePage: srcPage }
          : base.isbn13,
        isbn10: ext.isbn10
          ? { value: ext.isbn10, confidence: "high", sourcePage: srcPage }
          : base.isbn10,
        publisherName: ext.publisherName
          ? { value: ext.publisherName, confidence: "high", sourcePage: srcPage }
          : base.publisherName,
        publisherYear: ext.publisherYear
          ? { value: ext.publisherYear, confidence: "high", sourcePage: srcPage }
          : base.publisherYear,
        publisherPlace: ext.publisherPlace
          ? { value: ext.publisherPlace, confidence: "high", sourcePage: srcPage }
          : base.publisherPlace,
        edition: ext.edition
          ? { value: ext.edition, confidence: "high", sourcePage: srcPage }
          : base.edition,
        volume: ext.volume
          ? { value: ext.volume, confidence: "high", sourcePage: srcPage }
          : base.volume,
        pageCount: ext.pageCount
          ? { value: ext.pageCount, confidence: "high", sourcePage: srcPage }
          : base.pageCount,
        callNumber: ext.callNumber
          ? { value: ext.callNumber, confidence: "medium", sourcePage: srcPage }
          : base.callNumber,
        subjectName: ext.subjectName
          ? { value: ext.subjectName, confidence: "medium", sourcePage: srcPage }
          : base.subjectName,
        keywords: ext.keywords?.length ? ext.keywords : base.keywords,
        detectedMrp: ext.detectedMrp ?? base.detectedMrp,
        invoicePrice: ext.invoicePrice
          ? { value: ext.invoicePrice, confidence: "medium", sourcePage: "purchase_invoice" }
          : base.invoicePrice,
        billNumber: ext.billNumber
          ? { value: ext.billNumber, confidence: "medium", sourcePage: "purchase_invoice" }
          : base.billNumber,
        billDate: ext.billDate
          ? { value: ext.billDate, confidence: "medium", sourcePage: "purchase_invoice" }
          : base.billDate,
        suggestedTitleQuery: ext.title ?? base.suggestedTitleQuery,
        suggestedAuthorQuery: ext.authors?.[0] ?? base.suggestedAuthorQuery,
      };

      setExtraction(merged);
      setVisionNotice("Enhanced extraction completed via server-side Gemini Vision.");
    } catch {
      setVisionNotice("Could not reach Gemini Vision endpoint; free OCR results retained.");
    } finally {
      setVisionLoading(false);
    }
  };

  return (
    <div className="rounded-xl border border-emerald-200 bg-white p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-[#0F172A] flex items-center gap-2">
            <ScanText className="h-4 w-4 text-[#065F46]" />
            <span>AI Book Photo Scanner (Free Tesseract OCR + Optional Gemini Vision)</span>
          </h4>
          <p className="text-xs text-[#64748B]">
            Capture or upload front cover, back cover, title page, copyright page, last page, or
            purchase invoice.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Default photo page type"
            value={defaultPageType}
            onChange={(e) => setDefaultPageType(e.target.value as OcrPageType)}
            className="h-9 text-xs w-44"
          >
            {PAGE_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                Next Photo: {opt.label}
              </option>
            ))}
          </Select>

          <Button
            type="button"
            size="sm"
            variant={initialCaptureMode === "camera" ? "default" : "outline"}
            onClick={() => cameraInputRef.current?.click()}
          >
            <Camera className="h-3.5 w-3.5" />
            <span>Take Photo</span>
          </Button>
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => {
              void addFiles(e.target.files);
              e.target.value = "";
            }}
            className="hidden"
          />

          <Button
            type="button"
            size="sm"
            variant={initialCaptureMode === "upload" ? "default" : "outline"}
            onClick={() => uploadInputRef.current?.click()}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Upload Images</span>
          </Button>
          <input
            ref={uploadInputRef}
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => {
              void addFiles(e.target.files);
              e.target.value = "";
            }}
            className="hidden"
          />
        </div>
      </div>

      {/* Uploaded Photo Previews */}
      {photos.length > 0 && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {photos.map((photo) => (
              <div
                key={photo.id}
                className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 space-y-2"
              >
                <div className="relative aspect-[4/3] overflow-hidden rounded-lg bg-slate-900">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={photo.previewDataUrl}
                    alt={photo.pageType}
                    className="h-full w-full object-contain"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <Select
                    aria-label="Photo page type"
                    value={photo.pageType}
                    onChange={(e) =>
                      setPhotos((prev) =>
                        prev.map((p) =>
                          p.id === photo.id
                            ? { ...p, pageType: e.target.value as OcrPageType }
                            : p
                        )
                      )
                    }
                    className="h-8 text-xs flex-1"
                  >
                    {PAGE_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </Select>
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="h-8 w-8"
                    onClick={() => void rotatePhoto(photo.id)}
                    title="Rotate 90 degrees"
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-8 w-8 text-[#DC2626]"
                    onClick={() => removePhoto(photo.id)}
                    title="Remove photo"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              type="button"
              onClick={() => void runFreeOcr()}
              disabled={processingOcr}
            >
              {processingOcr ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ScanText className="h-4 w-4" />
              )}
              <span>Extract Book Details (Free OCR)</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={() => void enhanceWithGeminiVision()}
              disabled={visionLoading}
            >
              {visionLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4 text-[#065F46]" />
              )}
              <span>Enhance with Gemini Vision (Optional)</span>
            </Button>
          </div>
        </div>
      )}

      {/* OCR Progress Bar */}
      {processingOcr && (
        <div className="space-y-1.5 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
          <div className="flex items-center justify-between text-xs font-medium text-[#065F46]">
            <span>{ocrStatusLabel}</span>
            <span className="font-mono">{ocrProgress}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-emerald-100">
            <div
              className="h-full bg-[#065F46] transition-all duration-150"
              style={{ width: `${ocrProgress}%` }}
            />
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-[#DC2626]">
          {error}
        </div>
      )}

      {visionNotice && (
        <div className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">
          {visionNotice}
        </div>
      )}

      {/* Extracted Results & Raw OCR Text */}
      {extraction && (
        <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-[#16A34A]" />
              <span className="text-sm font-semibold text-[#0F172A]">
                Extracted Book Information ({extraction.engine})
              </span>
            </div>

            {extraction.lowConfidenceFields.length > 0 && (
              <Badge variant="warning">
                <AlertTriangle className="h-3 w-3" />
                Low confidence: {extraction.lowConfidenceFields.join(", ")}
              </Badge>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <span className="text-[#64748B]">Title:</span>{" "}
              <strong className="text-[#0F172A]">{extraction.title?.value || "—"}</strong>
            </div>
            <div>
              <span className="text-[#64748B]">Authors:</span>{" "}
              <strong className="text-[#0F172A]">
                {extraction.authors.join(", ") || "—"}
              </strong>
            </div>
            <div>
              <span className="text-[#64748B]">ISBN-13:</span>{" "}
              <strong className="font-mono text-[#0F172A]">
                {extraction.isbn13?.value || "—"}
              </strong>
            </div>
            <div>
              <span className="text-[#64748B]">Publisher:</span>{" "}
              <strong className="text-[#0F172A]">
                {extraction.publisherName?.value || "—"}
              </strong>
            </div>
            <div>
              <span className="text-[#64748B]">Year / Place:</span>{" "}
              <strong className="text-[#0F172A]">
                {extraction.publisherYear?.value || "—"} /{" "}
                {extraction.publisherPlace?.value || "—"}
              </strong>
            </div>
            <div>
              <span className="text-[#64748B]">Edition / Pages:</span>{" "}
              <strong className="text-[#0F172A]">
                {extraction.edition?.value || "—"} / {extraction.pageCount?.value || "—"}
              </strong>
            </div>
          </div>

          {extraction.detectedMrp && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <strong>Printed Cover MRP Detected:</strong> {extraction.detectedMrp} — kept out of
              Purchase Price automatically. Only Purchase Invoice prices populate Excel Column 9.
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label
                htmlFor="ocr-raw-text"
                className="text-xs font-semibold text-[#64748B]"
              >
                Extracted OCR Text (Editable)
              </label>
              <button
                type="button"
                onClick={handleReparseEditedText}
                className="text-xs font-medium text-[#065F46] hover:underline cursor-pointer"
              >
                Re-parse Edited Text
              </button>
            </div>
            <textarea
              id="ocr-raw-text"
              rows={4}
              value={editableText}
              onChange={(e) => setEditableText(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white p-2.5 font-mono text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#065F46]/30"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              onClick={() => onApplyExtraction(extraction)}
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>Apply Extracted Fields to 24-Field Form</span>
            </Button>

            {extraction.suggestedTitleQuery && (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  onSearchWithExtracted(extraction.suggestedTitleQuery, "title")
                }
              >
                <Search className="h-4 w-4" />
                <span>Search by Extracted Title</span>
              </Button>
            )}

            {extraction.suggestedAuthorQuery && (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  onSearchWithExtracted(extraction.suggestedAuthorQuery, "author")
                }
              >
                <Search className="h-4 w-4" />
                <span>Search by Extracted Author</span>
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
