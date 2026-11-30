"use client";

import * as React from "react";
import { Loader2, WifiOff } from "lucide-react";
import {
  AccessionNumberInput,
  type AccessionStatus,
} from "@/components/scanner/AccessionNumberInput";
import { ScannerModeSelector } from "@/components/scanner/ScannerModeSelector";
import { CameraScanner } from "@/components/scanner/CameraScanner";
import { HardwareScanner } from "@/components/scanner/HardwareScanner";
import { ManualScanner } from "@/components/scanner/ManualScanner";
import { BookPreviewCard } from "@/components/books/BookPreviewCard";
import { BookDetailsForm } from "@/components/books/BookDetailsForm";
import { BookNotFoundPanel } from "@/components/books/BookNotFoundPanel";
import { useToast } from "@/components/ui/toast";
import { useOnlineStatus } from "@/hooks/useOnlineStatus";
import { incrementAccessionNumber } from "@/lib/barcode/accession";
import { createEmptyExcelBookEntry } from "@/lib/excel/constants";
import { bookEntryFormSchema } from "@/lib/validation/bookSchema";
import { validateBarcode } from "@/services/barcodeValidator";
import {
  cacheMetadataOffline,
  getOfflineCachedMetadata,
  saveOfflineDraft,
} from "@/services/offlineSyncService";
import { mergeMultipleMetadata } from "@/lib/metadata/normalize";
import { ocrExtractionToNormalizedMetadata } from "@/services/bookOcrParser";
import type {
  BarcodeFormat,
  BookLookupResponse,
  ExcelBookEntry,
  LibrarySettings,
  LookupStatus,
  MetadataConflict,
  MetadataSource,
  NormalizedBookMetadata,
  OcrExtractionResult,
  ProviderStatus,
  ScannerMode,
  SessionDefaultsConfig,
  VerificationStatus,
} from "@/types";

export interface ScanSessionStats {
  totalScanned: number;
  savedCount: number;
  pendingCount: number;
  failedLookups: number;
}

function applySessionDefaults(
  entry: ExcelBookEntry,
  settings: LibrarySettings,
  sessionDefaults?: SessionDefaultsConfig
): ExcelBookEntry {
  const next = { ...entry };
  if (sessionDefaults) {
    if (sessionDefaults.department.enabled && sessionDefaults.department.value) {
      next.department = sessionDefaults.department.value;
    }
    if (sessionDefaults.location.enabled && sessionDefaults.location.value) {
      next.location = sessionDefaults.location.value;
    }
    if (sessionDefaults.bookType.enabled && sessionDefaults.bookType.value) {
      next.bookType = sessionDefaults.bookType.value;
    }
    if (sessionDefaults.billNumber.enabled && sessionDefaults.billNumber.value) {
      next.billNumber = sessionDefaults.billNumber.value;
    }
    if (sessionDefaults.billDate.enabled && sessionDefaults.billDate.value) {
      next.billDate = sessionDefaults.billDate.value;
    }
    if (sessionDefaults.state.enabled && sessionDefaults.state.value) {
      next.state = sessionDefaults.state.value;
    }
    if (sessionDefaults.dateOfEntry.enabled && sessionDefaults.dateOfEntry.value) {
      next.dateOfEntry = sessionDefaults.dateOfEntry.value;
    }
  } else {
    if (!next.bookType) next.bookType = settings.default_book_type;
    if (!next.state) next.state = settings.default_state;
  }
  return next;
}

export function ScanBookWorkspace({
  settings,
  isBulkMode = false,
  sessionDefaults,
  fastVerifiedSave = false,
  onStatsUpdate,
}: {
  settings: LibrarySettings;
  isBulkMode?: boolean;
  sessionDefaults?: SessionDefaultsConfig;
  fastVerifiedSave?: boolean;
  onStatsUpdate?: (updater: (prev: ScanSessionStats) => ScanSessionStats) => void;
}) {
  const { toast } = useToast();
  const { isOnline, refreshPendingCount } = useOnlineStatus();
  const accessionInputRef = React.useRef<HTMLInputElement | null>(null);

  const [accessionNumber, setAccessionNumber] = React.useState("");
  const [autoIncrement, setAutoIncrement] = React.useState(settings.accession_auto_increment);
  const [accessionStatus, setAccessionStatus] = React.useState<AccessionStatus>({
    valid: false,
    available: false,
    checkedValue: "",
    checking: false,
    error: null,
    existingCopy: null,
    confirmOverwrite: false,
  });

  const [scannerMode, setScannerMode] = React.useState<ScannerMode>(
    settings.preferred_scanner_mode
  );
  const [scannerReadyPulse, setScannerReadyPulse] = React.useState(0);

  const [lookupLoading, setLookupLoading] = React.useState(false);
  const [rawScannedBarcode, setRawScannedBarcode] = React.useState<string | null>(null);
  const [detectedFormat, setDetectedFormat] = React.useState<BarcodeFormat | null>(null);
  const [linkBarcodeMapping, setLinkBarcodeMapping] = React.useState(false);

  const [entry, setEntry] = React.useState<ExcelBookEntry>(() =>
    applySessionDefaults(
      createEmptyExcelBookEntry("", settings.default_timezone),
      settings,
      sessionDefaults
    )
  );
  const [isbn10, setIsbn10] = React.useState<string | null>(null);
  const [extraAuthors, setExtraAuthors] = React.useState<string[]>([]);
  const [description, setDescription] = React.useState<string | null>(null);
  const [language, setLanguage] = React.useState<string | null>(null);
  const [coverUrl, setCoverUrl] = React.useState<string | null>(null);
  const [metadataSource, setMetadataSource] = React.useState<MetadataSource | "none">("none");
  const [fieldSources, setFieldSources] = React.useState<
    Record<string, MetadataSource | "manual">
  >({});
  const [conflicts, setConflicts] = React.useState<MetadataConflict[]>([]);
  const [lowConfidenceFields, setLowConfidenceFields] = React.useState<string[]>([]);
  const [lastMetadata, setLastMetadata] = React.useState<NormalizedBookMetadata | null>(null);
  const [existingCopiesCount, setExistingCopiesCount] = React.useState(0);
  const [verificationStatus, setVerificationStatus] =
    React.useState<VerificationStatus>("pending_verification");

  const [showForm, setShowForm] = React.useState(false);
  const [notFoundState, setNotFoundState] = React.useState<{
    rawBarcode: string;
    detectedFormat: BarcodeFormat;
    isIsbn: boolean;
    lookupStatus?: LookupStatus;
    providerStatuses?: ProviderStatus[];
    warnings: string[];
  } | null>(null);
  const [formErrors, setFormErrors] = React.useState<
    Partial<Record<keyof ExcelBookEntry, string>>
  >({});
  const [saving, setSaving] = React.useState(false);

  const isScannerUnlocked =
    accessionStatus.valid &&
    !accessionStatus.checking &&
    (accessionStatus.available || accessionStatus.confirmOverwrite) &&
    accessionStatus.checkedValue === accessionNumber.trim();

  React.useEffect(() => {
    setEntry((prev) => ({
      ...prev,
      accessionNumber: accessionNumber.trim(),
    }));
  }, [accessionNumber]);

  React.useEffect(() => {
    if (!showForm) {
      setEntry((prev) => applySessionDefaults(prev, settings, sessionDefaults));
    }
  }, [sessionDefaults, settings, showForm]);

  const populateFromMetadata = React.useCallback(
    (
      meta: NormalizedBookMetadata,
      options: {
        scannedBarcode: string;
        format: BarcodeFormat;
        linkMapping?: boolean;
        existingCopies?: number;
      }
    ) => {
      const base = applySessionDefaults(
        createEmptyExcelBookEntry(accessionNumber.trim(), settings.default_timezone),
        settings,
        sessionDefaults
      );

      base.title = meta.title ?? "";
      base.subTitle = meta.subtitle ?? "";
      base.author1 = meta.authors?.[0] ?? "";
      base.auth2 = meta.authors?.[1] ?? "";
      base.auth3 = meta.authors?.[2] ?? "";
      base.page = meta.page_count ? String(meta.page_count) : "";
      base.edition = meta.edition ?? "";
      base.volume = meta.volume ?? "";
      base.isbn13 =
        meta.isbn_13 ??
        (notFoundState?.lookupStatus === "invalid_checksum" ? options.scannedBarcode : "");
      base.publisherName = meta.publisher_name ?? "";
      base.publisherYear = meta.publisher_year ?? "";
      base.publisherPlace = meta.publisher_place ?? "";
      base.subjectName = meta.subjects?.[0] ?? "";
      base.keyword = (meta.keywords?.length ? meta.keywords : meta.subjects ?? []).join(", ");

      setEntry(base);
      setIsbn10(meta.isbn_10 ?? null);
      setExtraAuthors(meta.authors?.slice(3) ?? []);
      setDescription(meta.description ?? null);
      setLanguage(meta.language ?? null);
      setCoverUrl(meta.cover_url ?? null);
      setLastMetadata(meta);
      setMetadataSource(meta.metadata_source);
      setFieldSources(meta.field_sources ?? {});
      setConflicts(meta.conflicts ?? []);
      setLowConfidenceFields(meta.lowConfidenceFields ?? []);
      setExistingCopiesCount(options.existingCopies ?? 0);
      setLinkBarcodeMapping(Boolean(options.linkMapping));
      setRawScannedBarcode(options.scannedBarcode);
      setDetectedFormat(options.format);
      setVerificationStatus(
        meta.conflicts.length === 0 &&
          (!meta.lowConfidenceFields || meta.lowConfidenceFields.length === 0) &&
          meta.title &&
          meta.authors.length > 0
          ? "verified"
          : "pending_verification"
      );
      setNotFoundState(null);
      setFormErrors({});
      setShowForm(true);
    },
    [accessionNumber, notFoundState?.lookupStatus, sessionDefaults, settings]
  );

  const handleApplyOcrExtraction = React.useCallback(
    (extraction: OcrExtractionResult) => {
      const ocrMeta = ocrExtractionToNormalizedMetadata(extraction);
      const existingMeta = lastMetadata;
      const merged = mergeMultipleMetadata([existingMeta, ocrMeta]) ?? ocrMeta;
      const ocrTag: MetadataSource =
        extraction.engine === "gemini_vision"
          ? "gemini_vision"
          : extraction.engine === "tesseract+gemini"
            ? "ocr_merged"
            : "ocr";

      const nextSources: Record<string, MetadataSource | "manual"> = {
        ...fieldSources,
        ...merged.field_sources,
      };
      const nextConflicts: MetadataConflict[] = [...merged.conflicts];

      // Preserve the scanned barcode verbatim when its ISBN checksum was invalid
      let resolvedIsbn13 = entry.isbn13;
      if (!resolvedIsbn13 && merged.isbn_13) {
        resolvedIsbn13 = merged.isbn_13;
        nextSources.isbn_13 = ocrTag;
      } else if (resolvedIsbn13 && merged.isbn_13 && resolvedIsbn13 !== merged.isbn_13) {
        if (notFoundState?.lookupStatus === "invalid_checksum") {
          nextConflicts.push({
            field: "isbn_13",
            label: "ISBN 13",
            values: [
              { source: "manual", value: resolvedIsbn13 },
              { source: ocrTag, value: merged.isbn_13 },
            ],
          });
        } else {
          resolvedIsbn13 = merged.isbn_13;
          nextSources.isbn_13 = ocrTag;
        }
      }

      if (extraction.callNumber?.value) nextSources.call_number = ocrTag;
      if (extraction.invoicePrice?.value) nextSources.price = ocrTag;
      if (extraction.billNumber?.value) nextSources.bill_number = ocrTag;
      if (extraction.billDate?.value) nextSources.bill_date = ocrTag;

      setEntry((prev) => ({
        ...prev,
        accessionNumber: prev.accessionNumber || accessionNumber.trim(),
        title: merged.title || prev.title,
        subTitle: merged.subtitle || prev.subTitle,
        author1: merged.authors?.[0] || prev.author1,
        auth2: merged.authors?.[1] || prev.auth2,
        auth3: merged.authors?.[2] || prev.auth3,
        callNumber: extraction.callNumber?.value || prev.callNumber,
        page: merged.page_count ? String(merged.page_count) : prev.page,
        // Never treat printed cover MRP as purchase price; only accept Purchase Invoice price
        price: extraction.invoicePrice?.value || prev.price,
        edition: merged.edition || prev.edition,
        volume: merged.volume || prev.volume,
        isbn13: resolvedIsbn13,
        publisherName: merged.publisher_name || prev.publisherName,
        publisherYear: merged.publisher_year || prev.publisherYear,
        publisherPlace: merged.publisher_place || prev.publisherPlace,
        subjectName: merged.subjects?.[0] || prev.subjectName,
        keyword: merged.keywords?.length ? merged.keywords.join(", ") : prev.keyword,
        billNumber: extraction.billNumber?.value || prev.billNumber,
        billDate: extraction.billDate?.value || prev.billDate,
      }));

      if (merged.isbn_10 && !isbn10) {
        setIsbn10(merged.isbn_10);
      }
      if (merged.authors && merged.authors.length > 3) {
        setExtraAuthors(merged.authors.slice(3));
      }

      setLastMetadata(merged);
      setMetadataSource(existingMeta ? "merged" : ocrTag);
      setFieldSources(nextSources);
      setConflicts(nextConflicts);
      setLowConfidenceFields(extraction.lowConfidenceFields ?? merged.lowConfidenceFields ?? []);
      setLinkBarcodeMapping(true);
      setVerificationStatus("pending_verification");
      setShowForm(true);

      if (extraction.detectedMrp && !extraction.invoicePrice?.value) {
        toast({
          title: "OCR Applied (MRP Kept Separate)",
          description: `Cover MRP (${extraction.detectedMrp}) was not copied into Price (#9). Enter library purchase price manually or scan a Purchase Invoice.`,
          variant: "info",
        });
      } else {
        toast({
          title: "Book Photo OCR Applied",
          description: "Review extracted fields and confidence warnings below before saving.",
          variant: "success",
        });
      }
    },
    [accessionNumber, entry.isbn13, fieldSources, isbn10, lastMetadata, notFoundState?.lookupStatus, toast]
  );

  const logScanEvent = React.useCallback(
    async (payload: {
      rawBarcode: string;
      detectedFormat: string;
      normalizedIsbn13?: string | null;
      normalizedIsbn10?: string | null;
      bookId?: string | null;
      bookTitle?: string | null;
      metadataSource?: string | null;
      scanResult:
        | "matched"
        | "not_found"
        | "invalid_barcode"
        | "duplicate_accession"
        | "unmapped_barcode"
        | "api_error";
      errorMessage?: string | null;
    }) => {
      if (!isOnline) return;
      try {
        await fetch("/api/scans", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            accessionNumber: accessionNumber.trim() || null,
            rawBarcode: payload.rawBarcode,
            detectedFormat: payload.detectedFormat,
            normalizedIsbn13: payload.normalizedIsbn13 ?? null,
            normalizedIsbn10: payload.normalizedIsbn10 ?? null,
            bookId: payload.bookId ?? null,
            bookTitle: payload.bookTitle ?? null,
            scannerMode: isBulkMode ? "bulk" : scannerMode,
            metadataSource: payload.metadataSource ?? null,
            scanResult: payload.scanResult,
            errorMessage: payload.errorMessage ?? null,
          }),
        });
      } catch {
        // Ignore non-blocking scan audit failures
      }
    },
    [accessionNumber, isBulkMode, isOnline, scannerMode]
  );

  const handleBarcodeCaptured = React.useCallback(
    async (rawBarcode: string, hintedFormat?: BarcodeFormat) => {
      if (!isScannerUnlocked) {
        toast({
          title: "Accession Number Required",
          description: "Enter and confirm a unique Accession Number before scanning.",
          variant: "warning",
        });
        return;
      }

      const localValidation = validateBarcode(rawBarcode, hintedFormat);
      onStatsUpdate?.((s) => ({ ...s, totalScanned: s.totalScanned + 1 }));

      if (!localValidation.isValid && !localValidation.checksumFailed) {
        onStatsUpdate?.((s) => ({ ...s, failedLookups: s.failedLookups + 1 }));
        toast({
          title: "Invalid Barcode",
          description: localValidation.reason ?? "The scanned barcode could not be validated.",
          variant: "error",
        });
        void logScanEvent({
          rawBarcode,
          detectedFormat: localValidation.format,
          scanResult: "invalid_barcode",
          errorMessage: localValidation.reason ?? "Invalid barcode",
        });
        return;
      }

      setLookupLoading(true);
      setRawScannedBarcode(localValidation.rawBarcode);
      setDetectedFormat(localValidation.format);

      // Offline handling: retrieve from IndexedDB cache or open manual entry
      if (!isOnline) {
        if (localValidation.isIsbn && localValidation.isbn13) {
          const cached = await getOfflineCachedMetadata(localValidation.isbn13);
          if (cached) {
            setLookupLoading(false);
            populateFromMetadata(cached, {
              scannedBarcode: localValidation.rawBarcode,
              format: localValidation.format,
            });
            toast({
              title: "Loaded from Offline ISBN Cache",
              description: "Record will be queued locally until internet returns.",
              variant: "info",
            });
            return;
          }
        }

        setLookupLoading(false);
        const blank = applySessionDefaults(
          createEmptyExcelBookEntry(accessionNumber.trim(), settings.default_timezone),
          settings,
          sessionDefaults
        );
        blank.isbn13 = localValidation.isbn13 ?? "";
        setEntry(blank);
        setMetadataSource("manual");
        setVerificationStatus("pending_verification");
        setNotFoundState({
          rawBarcode: localValidation.rawBarcode,
          detectedFormat: localValidation.format,
          isIsbn: localValidation.isIsbn,
          warnings: [
            "You are currently offline. Live Google Books and Open Library lookups require internet access. Enter book details manually or search offline drafts.",
          ],
        });
        setShowForm(true);
        return;
      }

      try {
        const res = await fetch(
          `/api/books/lookup?barcode=${encodeURIComponent(
            localValidation.rawBarcode
          )}&format=${encodeURIComponent(localValidation.format)}`,
          { cache: "no-store" }
        );
        const data = (await res.json()) as BookLookupResponse;

        if (!res.ok || (data.error && !data.lookupStatus)) {
          onStatsUpdate?.((s) => ({ ...s, failedLookups: s.failedLookups + 1 }));
          toast({
            title: "Barcode Lookup Issue",
            description: data.error ?? `Server returned HTTP ${res.status}`,
            variant: "error",
          });
          void logScanEvent({
            rawBarcode: localValidation.rawBarcode,
            detectedFormat: localValidation.format,
            scanResult: "api_error",
            errorMessage: data.error ?? `HTTP ${res.status}`,
          });
          return;
        }

        if (data.found && data.metadata) {
          if (data.isbn13) {
            void cacheMetadataOffline(data.isbn13, data.metadata);
          }

          populateFromMetadata(data.metadata, {
            scannedBarcode: localValidation.rawBarcode,
            format: data.detectedFormat,
            existingCopies: data.existingCopiesCount,
          });

          void logScanEvent({
            rawBarcode: localValidation.rawBarcode,
            detectedFormat: data.detectedFormat,
            normalizedIsbn13: data.isbn13,
            normalizedIsbn10: data.isbn10,
            bookId: data.matchedBookId,
            bookTitle: data.metadata.title,
            metadataSource: data.source,
            scanResult: "matched",
          });

          // Only auto-save in bulk fast-entry mode when explicitly opted in AND record came from verified local catalogue with zero conflicts
          if (
            isBulkMode &&
            fastVerifiedSave &&
            (data.source === "local_db" || data.source === "excel_import") &&
            data.metadata.conflicts.length === 0
          ) {
            toast({
              title: "Verified Local Record Loaded",
              description: "Fast-entry saving verified copy...",
              variant: "info",
            });
            // Trigger immediate save-and-next on next tick
            setTimeout(() => {
              void submitSave(true, "verified", {
                customEntry: {
                  ...applySessionDefaults(
                    createEmptyExcelBookEntry(accessionNumber.trim(), settings.default_timezone),
                    settings,
                    sessionDefaults
                  ),
                  title: data.metadata!.title,
                  subTitle: data.metadata!.subtitle ?? "",
                  author1: data.metadata!.authors?.[0] ?? "",
                  auth2: data.metadata!.authors?.[1] ?? "",
                  auth3: data.metadata!.authors?.[2] ?? "",
                  page: data.metadata!.page_count ? String(data.metadata!.page_count) : "",
                  edition: data.metadata!.edition ?? "",
                  volume: data.metadata!.volume ?? "",
                  isbn13: data.metadata!.isbn_13 ?? "",
                  publisherName: data.metadata!.publisher_name ?? "",
                  publisherYear: data.metadata!.publisher_year ?? "",
                  publisherPlace: data.metadata!.publisher_place ?? "",
                  subjectName: data.metadata!.subjects?.[0] ?? "",
                  keyword: (
                    data.metadata!.keywords?.length
                      ? data.metadata!.keywords
                      : data.metadata!.subjects ?? []
                  ).join(", "),
                },
                customMetaSource: data.metadata!.metadata_source,
                customCover: data.metadata!.cover_url,
                customBarcode: localValidation.rawBarcode,
                customFormat: data.detectedFormat,
              });
            }, 80);
          }
        } else {
          onStatsUpdate?.((s) => ({ ...s, failedLookups: s.failedLookups + 1 }));
          const partial = data.metadata ?? null;
          const blank = applySessionDefaults(
            createEmptyExcelBookEntry(accessionNumber.trim(), settings.default_timezone),
            settings,
            sessionDefaults
          );
          if (partial) {
            blank.title = partial.title ?? "";
            blank.subTitle = partial.subtitle ?? "";
            blank.author1 = partial.authors?.[0] ?? "";
            blank.auth2 = partial.authors?.[1] ?? "";
            blank.auth3 = partial.authors?.[2] ?? "";
            blank.page = partial.page_count ? String(partial.page_count) : "";
            blank.edition = partial.edition ?? "";
            blank.volume = partial.volume ?? "";
            blank.isbn13 =
              partial.isbn_13 ??
              data.isbn13 ??
              (data.lookupStatus === "invalid_checksum" ? localValidation.rawBarcode : "");
            blank.publisherName = partial.publisher_name ?? "";
            blank.publisherYear = partial.publisher_year ?? "";
            blank.publisherPlace = partial.publisher_place ?? "";
            blank.subjectName = partial.subjects?.[0] ?? "";
            blank.keyword = (partial.keywords?.length ? partial.keywords : partial.subjects ?? []).join(
              ", "
            );
          } else {
            blank.isbn13 =
              data.isbn13 ??
              (data.lookupStatus === "invalid_checksum" ? localValidation.rawBarcode : "");
          }

          setEntry(blank);
          setIsbn10(partial?.isbn_10 ?? data.isbn10 ?? null);
          setExtraAuthors(partial?.authors?.slice(3) ?? []);
          setCoverUrl(partial?.cover_url ?? null);
          setLastMetadata(partial);
          setMetadataSource(partial?.metadata_source ?? "none");
          setFieldSources(partial?.field_sources ?? {});
          setConflicts(partial?.conflicts ?? []);
          setLowConfidenceFields(partial?.lowConfidenceFields ?? []);
          setRawScannedBarcode(localValidation.rawBarcode);
          setDetectedFormat(data.detectedFormat);
          setLinkBarcodeMapping(true);
          setVerificationStatus("pending_verification");
          setNotFoundState({
            rawBarcode: localValidation.rawBarcode,
            detectedFormat: data.detectedFormat,
            isIsbn: data.isIsbn,
            lookupStatus: data.lookupStatus ?? "not_found",
            providerStatuses: data.providerStatuses ?? [],
            warnings: data.warnings ?? [],
          });
          setShowForm(true);

          void logScanEvent({
            rawBarcode: localValidation.rawBarcode,
            detectedFormat: data.detectedFormat,
            normalizedIsbn13: data.isbn13,
            normalizedIsbn10: data.isbn10,
            scanResult: data.isIsbn ? "not_found" : "unmapped_barcode",
            errorMessage: data.warnings?.[0] ?? "Book not found",
          });
        }
      } catch {
        onStatsUpdate?.((s) => ({ ...s, failedLookups: s.failedLookups + 1 }));
        const blank = applySessionDefaults(
          createEmptyExcelBookEntry(accessionNumber.trim(), settings.default_timezone),
          settings,
          sessionDefaults
        );
        blank.isbn13 = localValidation.isbn13 ?? (localValidation.checksumFailed ? localValidation.rawBarcode : "");
        setEntry(blank);
        setIsbn10(localValidation.isbn10 ?? null);
        setExtraAuthors([]);
        setCoverUrl(null);
        setLastMetadata(null);
        setMetadataSource("none");
        setFieldSources({});
        setConflicts([]);
        setLowConfidenceFields([]);
        setRawScannedBarcode(localValidation.rawBarcode);
        setDetectedFormat(localValidation.format);
        setLinkBarcodeMapping(true);
        setVerificationStatus("pending_verification");
        setNotFoundState({
          rawBarcode: localValidation.rawBarcode,
          detectedFormat: localValidation.format,
          isIsbn: Boolean(localValidation.isbn13 || localValidation.checksumFailed),
          lookupStatus: "network_error",
          providerStatuses: [],
          warnings: [
            "Network request to book lookup API failed. Retry search, scan book photos, or enter details manually.",
          ],
        });
        setShowForm(true);
        toast({
          title: "Lookup Network Error",
          description: "Unable to contact lookup service. Use Retry Search or Scan Book Photos below.",
          variant: "error",
        });
      } finally {
        setLookupLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      accessionNumber,
      fastVerifiedSave,
      isBulkMode,
      isOnline,
      isScannerUnlocked,
      logScanEvent,
      onStatsUpdate,
      populateFromMetadata,
      sessionDefaults,
      settings,
      toast,
    ]
  );

  const resetForNextBook = React.useCallback(
    (advanceAccession: boolean) => {
      const nextAcc =
        advanceAccession && autoIncrement
          ? incrementAccessionNumber(accessionNumber, settings.accession_prefix)
          : "";
      setAccessionNumber(nextAcc);
      setShowForm(false);
      setNotFoundState(null);
      setRawScannedBarcode(null);
      setDetectedFormat(null);
      setLinkBarcodeMapping(false);
      setConflicts([]);
      setLowConfidenceFields([]);
      setLastMetadata(null);
      setFormErrors({});
      setCoverUrl(null);
      setMetadataSource("none");
      setFieldSources({});
      setEntry(
        applySessionDefaults(
          createEmptyExcelBookEntry(nextAcc, settings.default_timezone),
          settings,
          sessionDefaults
        )
      );

      setTimeout(() => {
        if (advanceAccession && autoIncrement && scannerMode === "hardware") {
          setScannerReadyPulse((p) => p + 1);
        } else {
          accessionInputRef.current?.focus();
        }
      }, 120);
    },
    [accessionNumber, autoIncrement, scannerMode, sessionDefaults, settings]
  );

  const submitSave = React.useCallback(
    async (
      scanNext: boolean,
      statusOverride?: VerificationStatus,
      overridePayload?: {
        customEntry: ExcelBookEntry;
        customMetaSource: MetadataSource;
        customCover: string | null;
        customBarcode: string;
        customFormat: BarcodeFormat;
      }
    ) => {
      const targetEntry = overridePayload?.customEntry ?? entry;
      const effectiveStatus = statusOverride ?? verificationStatus;

      const parsed = bookEntryFormSchema.safeParse(targetEntry);
      if (!parsed.success) {
        const errs: Partial<Record<keyof ExcelBookEntry, string>> = {};
        for (const issue of parsed.error.issues) {
          const key = issue.path[0] as keyof ExcelBookEntry | undefined;
          if (key && !errs[key]) errs[key] = issue.message;
        }
        setFormErrors(errs);
        toast({
          title: "Check Form Fields",
          description: "Please fix the highlighted validation errors before saving.",
          variant: "error",
        });
        return;
      }

      setFormErrors({});
      setSaving(true);

      const finalMetaSource: MetadataSource =
        overridePayload?.customMetaSource ??
        (metadataSource === "none" ? "manual" : metadataSource);

      // Offline save to IndexedDB
      if (!isOnline) {
        try {
          await saveOfflineDraft({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            accessionNumber: targetEntry.accessionNumber.trim(),
            rawScannedBarcode: overridePayload?.customBarcode ?? rawScannedBarcode,
            detectedFormat: overridePayload?.customFormat ?? detectedFormat,
            scannerMode,
            entry: targetEntry,
            extraAuthors,
            coverUrl: overridePayload?.customCover ?? coverUrl,
            metadataSource: finalMetaSource,
            fieldSources,
            verificationStatus: effectiveStatus,
            createdAt: new Date().toISOString(),
            syncStatus: "pending",
          });
          await refreshPendingCount();
          onStatsUpdate?.((s) => ({
            ...s,
            savedCount: s.savedCount + 1,
            pendingCount:
              effectiveStatus === "pending_verification"
                ? s.pendingCount + 1
                : s.pendingCount,
          }));
          toast({
            title: "Saved Offline Draft",
            description: `Accession #${targetEntry.accessionNumber} stored in IndexedDB for sync when online.`,
            variant: "info",
          });
          resetForNextBook(scanNext);
        } catch (err) {
          toast({
            title: "Offline Save Error",
            description: err instanceof Error ? err.message : "Could not save draft.",
            variant: "error",
          });
        } finally {
          setSaving(false);
        }
        return;
      }

      try {
        const res = await fetch("/api/books", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            entry: parsed.data,
            isbn10,
            extraAuthors,
            description,
            language,
            coverUrl: overridePayload?.customCover ?? coverUrl,
            metadataSource: finalMetaSource,
            fieldSources,
            rawScannedBarcode: overridePayload?.customBarcode ?? rawScannedBarcode,
            detectedFormat: overridePayload?.customFormat ?? detectedFormat,
            scannerMode: isBulkMode ? "bulk" : scannerMode,
            verificationStatus: effectiveStatus,
            linkBarcodeMapping,
            overwriteExisting: accessionStatus.confirmOverwrite,
          }),
        });

        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
        };

        if (!res.ok) {
          toast({
            title:
              data.code === "DUPLICATE_ACCESSION"
                ? "Duplicate Accession Number"
                : "Save Failed",
            description: data.error ?? `HTTP ${res.status}`,
            variant: "error",
          });
          return;
        }

        onStatsUpdate?.((s) => ({
          ...s,
          savedCount: s.savedCount + 1,
          pendingCount:
            effectiveStatus === "pending_verification"
              ? s.pendingCount + 1
              : s.pendingCount,
        }));

        toast({
          title: "Book Saved Permanently",
          description: `Accession #${parsed.data.accessionNumber} — ${parsed.data.title}`,
          variant: "success",
        });

        if (scanNext) {
          resetForNextBook(true);
        } else {
          setShowForm(false);
          setAccessionStatus((prev) => ({
            ...prev,
            available: false,
            error: "Saved! Enter a new Accession Number to continue.",
          }));
        }
      } catch {
        toast({
          title: "Network Error",
          description: "Could not reach the server. Check connection or save offline.",
          variant: "error",
        });
      } finally {
        setSaving(false);
      }
    },
    [
      accessionStatus.confirmOverwrite,
      coverUrl,
      description,
      detectedFormat,
      entry,
      extraAuthors,
      fieldSources,
      isBulkMode,
      isOnline,
      isbn10,
      language,
      linkBarcodeMapping,
      metadataSource,
      onStatsUpdate,
      rawScannedBarcode,
      refreshPendingCount,
      resetForNextBook,
      scannerMode,
      toast,
      verificationStatus,
    ]
  );

  // Keyboard shortcuts (Ctrl+S, Ctrl+Enter, Escape) without interfering with text editing
  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        if (showForm && !saving) {
          e.preventDefault();
          void submitSave(false);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        if (showForm && !saving) {
          e.preventDefault();
          void submitSave(true);
        }
      } else if (e.key === "Escape") {
        if (showForm && !saving) {
          e.preventDefault();
          setShowForm(false);
          setNotFoundState(null);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [saving, showForm, submitSave]);

  return (
    <div className="space-y-5">
      {!isOnline && (
        <div className="flex items-center gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <WifiOff className="h-4 w-4 shrink-0 text-[#D97706]" />
          <span>
            <strong>Offline Mode Active:</strong> Barcode validation, cached ISBN lookup, and
            manual entry will save drafts locally to IndexedDB for syncing once internet
            connectivity returns.
          </span>
        </div>
      )}

      {/* Step 1: Mandatory Accession Number */}
      <AccessionNumberInput
        value={accessionNumber}
        onChange={setAccessionNumber}
        onValidContinue={() => setScannerReadyPulse((p) => p + 1)}
        autoIncrement={autoIncrement}
        onAutoIncrementChange={setAutoIncrement}
        accessionPrefix={settings.accession_prefix}
        status={accessionStatus}
        onStatusChange={setAccessionStatus}
        inputRef={accessionInputRef}
        isOnline={isOnline}
      />

      {/* Step 2: Dual Barcode Scanning + Manual Entry */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#065F46] text-xs font-bold text-white">
              2
            </span>
            <h2 className="text-base font-semibold text-[#0F172A]">
              Scan Book Barcode (or Enter ISBN)
            </h2>
          </div>

          <button
            type="button"
            disabled={!isScannerUnlocked}
            onClick={() => {
              setNotFoundState(null);
              setMetadataSource("manual");
              setVerificationStatus("pending_verification");
              setEntry(
                applySessionDefaults(
                  createEmptyExcelBookEntry(accessionNumber.trim(), settings.default_timezone),
                  settings,
                  sessionDefaults
                )
              );
              setShowForm(true);
            }}
            className="text-xs font-medium text-[#065F46] hover:underline disabled:opacity-40 cursor-pointer"
          >
            Book has no ISBN? Enter manually →
          </button>
        </div>

        <ScannerModeSelector
          mode={scannerMode}
          onChange={setScannerMode}
          disabled={false}
        />

        {scannerMode === "hardware" && (
          <HardwareScanner
            disabled={!isScannerUnlocked || lookupLoading}
            autoFocus={isScannerUnlocked}
            key={`hw-${scannerReadyPulse}`}
            suffix={settings.hardware_scanner_suffix}
            soundEnabled={settings.scanner_sound_enabled}
            vibrationEnabled={settings.scanner_vibration_enabled}
            onDetected={(ev) => void handleBarcodeCaptured(ev.rawBarcode, ev.detectedFormat)}
          />
        )}

        {scannerMode === "camera" && (
          <CameraScanner
            disabled={!isScannerUnlocked || lookupLoading}
            soundEnabled={settings.scanner_sound_enabled}
            vibrationEnabled={settings.scanner_vibration_enabled}
            onDetected={(res) => void handleBarcodeCaptured(res.rawBarcode, res.detectedFormat)}
          />
        )}

        {scannerMode === "manual" && (
          <ManualScanner
            disabled={!isScannerUnlocked}
            loading={lookupLoading}
            onSubmitBarcode={(code) => void handleBarcodeCaptured(code)}
          />
        )}

        {lookupLoading && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-[#065F46]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>
              Looking up ISBN in local catalogue, ISBN cache, Google Books &amp; Open Library...
            </span>
          </div>
        )}
      </div>

      {/* Step 3: Book Not Found Panel (if applicable) */}
      {notFoundState && (
        <BookNotFoundPanel
          accessionNumber={accessionNumber.trim()}
          rawBarcode={notFoundState.rawBarcode}
          detectedFormat={notFoundState.detectedFormat}
          isIsbn={notFoundState.isIsbn}
          lookupStatus={notFoundState.lookupStatus}
          providerStatuses={notFoundState.providerStatuses}
          warnings={notFoundState.warnings}
          onRetrySearch={() =>
            void handleBarcodeCaptured(notFoundState.rawBarcode, notFoundState.detectedFormat)
          }
          onApplyOcrExtraction={handleApplyOcrExtraction}
          onSelectResult={(meta, shouldLink) =>
            populateFromMetadata(meta, {
              scannedBarcode: notFoundState.rawBarcode,
              format: notFoundState.detectedFormat,
              linkMapping: shouldLink,
            })
          }
          onManualEntry={() => {
            setNotFoundState(null);
            setShowForm(true);
          }}
          onSavePending={() => {
            const title = entry.title.trim() || `Unmatched Barcode (${notFoundState.rawBarcode})`;
            void submitSave(isBulkMode, "pending_verification", {
              customEntry: { ...entry, title },
              customMetaSource: "manual",
              customCover: null,
              customBarcode: notFoundState.rawBarcode,
              customFormat: notFoundState.detectedFormat,
            });
          }}
        />
      )}

      {/* Step 4: Book Preview + Complete 24-Field Editable Form */}
      {showForm && (
        <div className="space-y-4">
          <BookPreviewCard
            entry={entry}
            coverUrl={coverUrl}
            metadataSource={metadataSource}
            verificationStatus={verificationStatus}
            existingCopiesCount={existingCopiesCount}
          />

          <BookDetailsForm
            entry={entry}
            onChange={(field, val) => {
              setEntry((prev) => ({ ...prev, [field]: val }));
              setFormErrors((prev) => ({ ...prev, [field]: undefined }));
            }}
            fieldSources={fieldSources}
            conflicts={conflicts}
            lowConfidenceFields={lowConfidenceFields}
            extraAuthors={extraAuthors}
            settings={settings}
            verificationStatus={verificationStatus}
            onVerificationStatusChange={setVerificationStatus}
            saving={saving}
            showScanNext={true}
            onSave={() => void submitSave(false)}
            onSaveAndNext={() => void submitSave(true)}
            onRescan={() => {
              setShowForm(false);
              setNotFoundState(null);
              setScannerReadyPulse((p) => p + 1);
            }}
            onCancel={() => {
              setShowForm(false);
              setNotFoundState(null);
            }}
            formErrors={formErrors}
          />
        </div>
      )}
    </div>
  );
}
