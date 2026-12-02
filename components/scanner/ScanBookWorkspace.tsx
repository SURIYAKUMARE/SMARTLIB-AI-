"use client";

import * as React from "react";
import { Loader2, WifiOff, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  AccessionNumberInput,
  type AccessionStatus,
} from "@/components/scanner/AccessionNumberInput";
import { ScannerModeSelector } from "@/components/scanner/ScannerModeSelector";
import { CameraScanner, type CameraScanMode } from "@/components/scanner/CameraScanner";
import { BookPhotoScanner, type PhotoSlotItem } from "@/components/scanner/BookPhotoScanner";
import { HardwareScanner } from "@/components/scanner/HardwareScanner";
import { ManualScanner } from "@/components/scanner/ManualScanner";
import { BookPreviewCard } from "@/components/books/BookPreviewCard";
import { BookDetailsForm } from "@/components/books/BookDetailsForm";
import { BookNotFoundPanel } from "@/components/books/BookNotFoundPanel";
import { DataCompletionDashboard } from "@/components/books/DataCompletionDashboard";
import { DiscoveryProgressPanel } from "@/components/scanner/DiscoveryProgressPanel";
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
import { cleanCatalogueBookIdentity, photoTitleConflictsWithCredit, sameBookIdentityText } from "@/lib/metadata/fieldGuards";
import { ocrExtractionToNormalizedMetadata } from "@/services/bookOcrParser";
import type {
  BarcodeFormat,
  BookLookupResponse,
  BulkResearchQueueItem,
  DiscoverySessionSnapshot,
  DiscoveryStageStatus,
  ExcelBookEntry,
  FieldProvenance,
  FieldVerificationLabel,
  LibrarySettings,
  LookupStatus,
  MetadataConflict,
  MetadataSource,
  NormalizedBookMetadata,
  OcrExtractionResult,
  OcrPageType,
  ProviderStatus,
  ScannerMode,
  SecondarySearchCandidate,
  SessionDefaultsConfig,
  SourceReference,
  TwoPassVerificationReport,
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
  backgroundQueueMode = false,
  externalLoadItem = null,
  onExternalLoadConsumed,
  onQueueBackgroundItem,
  onSavedEntry,
  onStatsUpdate,
}: {
  settings: LibrarySettings;
  isBulkMode?: boolean;
  sessionDefaults?: SessionDefaultsConfig;
  fastVerifiedSave?: boolean;
  backgroundQueueMode?: boolean;
  externalLoadItem?: BulkResearchQueueItem | null;
  onExternalLoadConsumed?: () => void;
  onQueueBackgroundItem?: (payload: {
    accessionNumber: string;
    rawBarcode: string;
    detectedFormat: BarcodeFormat;
  }) => void;
  onSavedEntry?: (saved: ExcelBookEntry) => void;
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
  const [cameraScanMode, setCameraScanMode] = React.useState<CameraScanMode>("barcode");
  const [capturedPhotos, setCapturedPhotos] = React.useState<PhotoSlotItem[]>([]);
  const [photoCaptureHint, setPhotoCaptureHint] = React.useState<"camera" | "upload">("upload");
  const photoWorkspaceRef = React.useRef<HTMLDivElement | null>(null);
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
  const [editors, setEditors] = React.useState<string[]>([]);
  const [translators, setTranslators] = React.useState<string[]>([]);
  const [seriesName, setSeriesName] = React.useState<string | null>(null);
  const [reprintYear, setReprintYear] = React.useState<string | null>(null);
  const [description, setDescription] = React.useState<string | null>(null);
  const [language, setLanguage] = React.useState<string | null>(null);
  const [coverUrl, setCoverUrl] = React.useState<string | null>(null);
  const [metadataSource, setMetadataSource] = React.useState<MetadataSource | "none">("none");
  const [fieldSources, setFieldSources] = React.useState<
    Record<string, MetadataSource | "manual">
  >({});
  const [fieldProvenance, setFieldProvenance] = React.useState<
    Record<string, FieldProvenance>
  >({});
  const [fieldEvidence, setFieldEvidence] = React.useState<
    Record<
      string,
      {
        originalOcrText?: string;
        sourcePage?: OcrPageType;
        evidence?: string;
        status?: FieldVerificationLabel;
      }
    >
  >({});
  const [verificationReport, setVerificationReport] =
    React.useState<TwoPassVerificationReport | null>(null);
  const [manuallyEditedFields, setManuallyEditedFields] = React.useState<
    Set<keyof ExcelBookEntry>
  >(() => new Set());
  const [initialAiBaseline, setInitialAiBaseline] = React.useState<{
    title?: string | null;
    subtitle?: string | null;
    authors?: string[];
    publisherName?: string | null;
    publisherYear?: string | null;
    publisherPlace?: string | null;
    edition?: string | null;
    volume?: string | null;
    pageCount?: number | string | null;
    isbn13?: string | null;
    subjects?: string[];
    keywords?: string[];
    source?: string | null;
  } | null>(null);
  const [lastOcrTextHint, setLastOcrTextHint] = React.useState<string>("");
  const [reanalyzePhotoPulse, setReanalyzePhotoPulse] = React.useState(0);
  const [reanalyzingBook, setReanalyzingBook] = React.useState(false);
  const [verifyingTitleAuthors, setVerifyingTitleAuthors] = React.useState(false);
  const [pendingReanalyzePrompt, setPendingReanalyzePrompt] = React.useState(false);
  const preserveEditedNextRef = React.useRef(false);
  const [sourceReferences, setSourceReferences] = React.useState<SourceReference[]>([]);
  const [discoveryMethod, setDiscoveryMethod] = React.useState<string | null>(null);
  const [discoveryStages, setDiscoveryStages] = React.useState<DiscoveryStageStatus[]>([]);
  const [activeDiscoveryId, setActiveDiscoveryId] = React.useState<string | null>(null);
  const discoverAbortRef = React.useRef<AbortController | null>(null);
  const [conflicts, setConflicts] = React.useState<MetadataConflict[]>([]);
  const [lowConfidenceFields, setLowConfidenceFields] = React.useState<string[]>([]);
  const [notApplicableFields, setNotApplicableFields] = React.useState<string[]>([]);
  const [researchingMissing, setResearchingMissing] = React.useState(false);
  const [deepResearching, setDeepResearching] = React.useState(false);
  const [titleAuthorFocusPulse, setTitleAuthorFocusPulse] = React.useState(0);
  const [titleAuthorSearching, setTitleAuthorSearching] = React.useState(false);
  const [titleAuthorCandidates, setTitleAuthorCandidates] = React.useState<
    SecondarySearchCandidate[]
  >([]);
  const [requestedPhotoSlot, setRequestedPhotoSlot] = React.useState<OcrPageType | null>(null);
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
    autoOpenPhotoFallback?: boolean;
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
      incoming: NormalizedBookMetadata,
      options: {
        scannedBarcode: string;
        format: BarcodeFormat;
        linkMapping?: boolean;
        existingCopies?: number;
      }
    ) => {
      const meta = cleanCatalogueBookIdentity(incoming);
      const preserveManual = preserveEditedNextRef.current;
      preserveEditedNextRef.current = false;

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

      setEntry((prev) => {
        if (!preserveManual || manuallyEditedFields.size === 0) return base;
        const next = { ...base } as unknown as Record<string, unknown>;
        const prevRec = prev as unknown as Record<string, unknown>;
        for (const k of manuallyEditedFields) {
          if (String(prev[k] ?? "").trim()) {
            next[k] = prevRec[k];
          }
        }
        return next as unknown as ExcelBookEntry;
      });
      if (!preserveManual) {
        setManuallyEditedFields(new Set());
      }
      setInitialAiBaseline((prev) =>
        preserveManual && prev
          ? prev
          : {
              title: base.title || null,
              subtitle: base.subTitle || null,
              authors: meta.authors ?? [],
              publisherName: base.publisherName || null,
              publisherYear: base.publisherYear || null,
              publisherPlace: base.publisherPlace || null,
              edition: base.edition || null,
              volume: base.volume || null,
              pageCount: meta.page_count ?? null,
              isbn13: base.isbn13 || null,
              subjects: meta.subjects ?? [],
              keywords: meta.keywords ?? [],
              source: meta.metadata_source,
            }
      );

      setIsbn10(meta.isbn_10 ?? null);
      setExtraAuthors(meta.authors?.slice(3) ?? []);
      setEditors((prev) => (meta.editors?.length ? meta.editors : prev));
      setTranslators((prev) => (meta.translators?.length ? meta.translators : prev));
      setSeriesName((prev) => meta.series_name ?? prev);
      setReprintYear((prev) => meta.reprint_year ?? prev);
      setDescription(meta.description ?? null);
      setLanguage(meta.language ?? null);
      setCoverUrl(meta.cover_url ?? null);
      setLastMetadata(meta);
      setMetadataSource(meta.metadata_source);
      setFieldSources(meta.field_sources ?? {});
      setFieldProvenance(meta.fieldProvenance ?? {});
      if (meta.sourceUrls?.length) {
        setSourceReferences(meta.sourceUrls);
      }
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
    [accessionNumber, manuallyEditedFields, notFoundState?.lookupStatus, sessionDefaults, settings]
  );

  React.useEffect(() => {
    if (!externalLoadItem) return;
    setAccessionNumber(externalLoadItem.accessionNumber);
    if (externalLoadItem.metadata) {
      populateFromMetadata(externalLoadItem.metadata, {
        scannedBarcode: externalLoadItem.rawBarcode,
        format: externalLoadItem.detectedFormat,
        linkMapping: true,
      });
    } else if (externalLoadItem.entrySnapshot) {
      setEntry(externalLoadItem.entrySnapshot);
      setRawScannedBarcode(externalLoadItem.rawBarcode);
      setDetectedFormat(externalLoadItem.detectedFormat);
      setNotFoundState({
        rawBarcode: externalLoadItem.rawBarcode,
        detectedFormat: externalLoadItem.detectedFormat,
        isIsbn: externalLoadItem.detectedFormat.startsWith("ISBN"),
        lookupStatus: externalLoadItem.lookupStatus ?? "not_found",
        providerStatuses: [],
        warnings: externalLoadItem.warnings ?? [],
        autoOpenPhotoFallback: true,
      });
      setShowForm(true);
    } else {
      setEntry(
        applySessionDefaults(
          createEmptyExcelBookEntry(
            externalLoadItem.accessionNumber,
            settings.default_timezone
          ),
          settings,
          sessionDefaults
        )
      );
      setNotFoundState({
        rawBarcode: externalLoadItem.rawBarcode,
        detectedFormat: externalLoadItem.detectedFormat,
        isIsbn: externalLoadItem.detectedFormat.startsWith("ISBN"),
        lookupStatus: externalLoadItem.lookupStatus ?? "not_found",
        providerStatuses: [],
        warnings: externalLoadItem.warnings ?? [],
        autoOpenPhotoFallback: true,
      });
      setShowForm(true);
    }
    onExternalLoadConsumed?.();
  }, [
    externalLoadItem,
    onExternalLoadConsumed,
    populateFromMetadata,
    sessionDefaults,
    settings,
  ]);

  const handleApplyOcrExtraction = React.useCallback(
    (extraction: OcrExtractionResult, candidate?: SecondarySearchCandidate) => {
      if (extraction.coverMismatchDetected) return;
      const preserveManual = manuallyEditedFields.size > 0;
      preserveEditedNextRef.current = false;

      const ocrMeta = ocrExtractionToNormalizedMetadata(extraction);
      const existingMeta = lastMetadata;
      const catalogueMeta = candidate ? cleanCatalogueBookIdentity(candidate.metadata) : undefined;
      const combined = mergeMultipleMetadata([catalogueMeta, ocrMeta, existingMeta]) ?? ocrMeta;
      const printedTitle = extraction.title;
      const titlesDiffer = printedTitle && printedTitle.confidence !== "low" && combined.title &&
        !sameBookIdentityText(printedTitle.value, combined.title);
      const merged = cleanCatalogueBookIdentity(titlesDiffer ? {
        ...combined,
        title: printedTitle.value,
        subtitle: ocrMeta.subtitle,
        field_sources: { ...combined.field_sources, title: ocrMeta.field_sources.title },
      } : combined);
      if (photoTitleConflictsWithCredit(merged.title, merged.authors)) {
        merged.title = "";
        merged.subtitle = null;
        merged.lowConfidenceFields = [...new Set([...(merged.lowConfidenceFields ?? []), "title"])];
      }
      if (candidate) {
        setDiscoveryMethod("photo_ocr_secondary_search");
        if (candidate.metadata.sourceUrls?.length) {
          setSourceReferences(candidate.metadata.sourceUrls);
        } else if (candidate.sourceUrl) {
          setSourceReferences([{
            provider: candidate.metadata.metadata_source,
            label: candidate.metadata.metadata_source,
            url: candidate.sourceUrl,
            title: candidate.metadata.title,
            retrievedAt: new Date().toISOString(),
          }]);
        }
        setCoverUrl(candidate.metadata.cover_url ?? null);
        setDescription(candidate.metadata.description ?? null);
        setLanguage(candidate.metadata.language ?? null);
      }
      const ocrTag = ocrMeta.metadata_source;

      if (extraction.combinedText) setLastOcrTextHint(extraction.combinedText);
      if (extraction.fieldEvidence) setFieldEvidence(extraction.fieldEvidence);
      if (extraction.verificationReport) setVerificationReport(extraction.verificationReport);
      if (extraction.editors?.length) setEditors(extraction.editors);
      if (extraction.translators?.length) setTranslators(extraction.translators);
      if (extraction.seriesName?.value) setSeriesName(extraction.seriesName.value);
      if (extraction.reprintYear?.value) setReprintYear(extraction.reprintYear.value);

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

      setEntry((prev) => {
        const nextEntry: ExcelBookEntry = {
          ...prev,
          accessionNumber: prev.accessionNumber || accessionNumber.trim(),
          title: merged.title,
          subTitle: merged.subtitle ?? "",
          author1: merged.authors?.[0] ?? "",
          auth2: merged.authors?.[1] ?? "",
          auth3: merged.authors?.[2] ?? "",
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
        };
        if (preserveManual && manuallyEditedFields.size > 0) {
          const nextRec = nextEntry as unknown as Record<string, unknown>;
          const prevRec = prev as unknown as Record<string, unknown>;
          for (const k of manuallyEditedFields) {
            nextRec[k] = prevRec[k];
          }
        }
        return nextEntry;
      });

      setInitialAiBaseline((prev) =>
        preserveManual && prev
          ? prev
          : {
              title: merged.title || null,
              subtitle: merged.subtitle || null,
              authors: merged.authors ?? [],
              publisherName: merged.publisher_name || null,
              publisherYear: merged.publisher_year || null,
              publisherPlace: merged.publisher_place || null,
              edition: merged.edition || null,
              volume: merged.volume || null,
              pageCount: merged.page_count ?? null,
              isbn13: resolvedIsbn13 || null,
              subjects: merged.subjects ?? [],
              keywords: merged.keywords ?? [],
              source: ocrTag,
            }
      );

      if (merged.isbn_10 && !isbn10) {
        setIsbn10(merged.isbn_10);
      }
      setExtraAuthors(merged.authors.slice(3));

      setLastMetadata(merged);
      setMetadataSource(merged.metadata_source);
      setFieldSources(nextSources);
      setConflicts(nextConflicts);
      setLowConfidenceFields([...new Set([
        ...(merged.lowConfidenceFields ?? []),
        ...(extraction.conflictingFields ?? []),
      ])]);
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
    [accessionNumber, entry.isbn13, fieldSources, isbn10, lastMetadata, manuallyEditedFields, notFoundState?.lookupStatus, toast]
  );

  const handleUseExtractedTitle = (title: string) => {
    if ([entry.author1, entry.auth2, entry.auth3].some((author) => sameBookIdentityText(author, title))) {
      toast({ title: "Check the title and author", description: "The extracted title matches an author field.", variant: "warning" });
      return;
    }
    setEntry((prev) => ({ ...prev, title }));
    setManuallyEditedFields((prev) => new Set([...prev, "title"]));
    setFormErrors((prev) => ({ ...prev, title: undefined }));
    setVerificationStatus("pending_verification");
    setShowForm(true);
  };

  const handleSelectOnlineCandidate = React.useCallback(
    (candidate: SecondarySearchCandidate, extraction: OcrExtractionResult | null) => {
      if (extraction && candidate.verdict !== "edition_mismatch") {
        handleApplyOcrExtraction(extraction, candidate);
      }
    },
    [handleApplyOcrExtraction]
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
    async (rawBarcode: string, hintedFormat?: BarcodeFormat, deepMode = false) => {
      if (!isScannerUnlocked) {
        toast({
          title: "Accession Number Required",
          description: "Enter and confirm a unique Accession Number before scanning.",
          variant: "warning",
        });
        return;
      }
      if (deepMode) setDeepResearching(true);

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

      if (isBulkMode && backgroundQueueMode && onQueueBackgroundItem) {
        onQueueBackgroundItem({
          accessionNumber: accessionNumber.trim(),
          rawBarcode: localValidation.rawBarcode,
          detectedFormat: localValidation.format,
        });
        toast({
          title: "Queued in Background",
          description: `Accession #${accessionNumber.trim()} (${localValidation.rawBarcode}) added to background research queue.`,
          variant: "info",
        });
        resetForNextBook(true);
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
          autoOpenPhotoFallback: true,
        });
        setScannerMode("camera");
        setCameraScanMode("ai_book");
        setShowForm(true);
        return;
      }

      discoverAbortRef.current?.abort();
      const abortCtrl = new AbortController();
      discoverAbortRef.current = abortCtrl;
      const discId = `disc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      setActiveDiscoveryId(discId);
      setSourceReferences([]);
      setFieldProvenance({});
      setDiscoveryMethod(null);
      setDiscoveryStages([
        { key: "local_db", label: "Local Database", activeLabel: "Searching", state: "searching" },
        { key: "google_books", label: "Google Books", activeLabel: "Searching", state: "waiting" },
        { key: "open_library", label: "Open Library", activeLabel: "Searching", state: "waiting" },
        { key: "google_search", label: "Google Search", activeLabel: "Searching", state: "waiting" },
        {
          key: "additional_databases",
          label: "Additional Databases",
          activeLabel: "Searching",
          state: "waiting",
        },
        { key: "gemini_research", label: "Gemini AI", activeLabel: "Researching", state: "waiting" },
        { key: "openai_research", label: "OpenAI", activeLabel: "Researching", state: "waiting" },
        {
          key: "field_research",
          label: "Field-Level Research",
          activeLabel: "Finding missing fields",
          state: "waiting",
        },
        {
          key: "book_photo_scanner",
          label: "Book Photo Scanner",
          activeLabel: "Waiting for images",
          state: "waiting",
        },
        { key: "ocr", label: "OCR", activeLabel: "Extracting information", state: "waiting" },
        {
          key: "secondary_search",
          label: "Secondary Google Search",
          activeLabel: "Researching",
          state: "waiting",
        },
        {
          key: "metadata_verification",
          label: "Metadata Verification",
          activeLabel: "Processing",
          state: "waiting",
        },
        { key: "ready", label: "Book Details Ready", activeLabel: "Ready", state: "waiting" },
      ]);

      try {
        const res = await fetch("/api/books/discover?stream=1", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/x-ndjson",
          },
          body: JSON.stringify({
            action: "discover",
            discoveryId: discId,
            accessionNumber: accessionNumber.trim(),
            barcode: localValidation.rawBarcode,
            format: localValidation.format,
            deepMode,
          }),
          signal: abortCtrl.signal,
          cache: "no-store",
        });

        let data: BookLookupResponse | null = null;
        const ctype = res.headers.get("content-type") ?? "";

        if (ctype.includes("application/x-ndjson") && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              try {
                const ev = JSON.parse(trimmed) as {
                  type?: string;
                  snapshot?: DiscoverySessionSnapshot;
                  result?: BookLookupResponse;
                  error?: string;
                };
                if (ev.type === "progress" && ev.snapshot?.stages) {
                  setDiscoveryStages(ev.snapshot.stages);
                } else if (ev.type === "complete" && ev.result) {
                  data = ev.result;
                } else if (ev.type === "error" && ev.error) {
                  throw new Error(ev.error);
                }
              } catch (parseErr) {
                if (parseErr instanceof Error && parseErr.message && trimmed.includes('"error"')) {
                  throw parseErr;
                }
              }
            }
          }
        } else {
          data = (await res.json()) as BookLookupResponse;
        }

        if (abortCtrl.signal.aborted) return;
        if (!data || !res.ok || (data.error && !data.lookupStatus)) {
          throw new Error(data?.error ?? `Book lookup returned HTTP ${res.status}.`);
        }

        if (data.stages?.length) setDiscoveryStages(data.stages);
        if (data.sourceReferences?.length) setSourceReferences(data.sourceReferences);
        if (data.discoveryMethod) setDiscoveryMethod(data.discoveryMethod);

        if (data.metadata) data = { ...data, metadata: cleanCatalogueBookIdentity(data.metadata) };
        if (data.found && data.metadata) {
          const missingIdentity = !data.metadata.title || data.metadata.authors.length === 0;
          if (data.isbn13) {
            void cacheMetadataOffline(data.isbn13, data.metadata);
          }

          populateFromMetadata(data.metadata, {
            scannedBarcode: localValidation.rawBarcode,
            format: data.detectedFormat,
            existingCopies: data.existingCopiesCount,
          });
          if (data.verificationReport) setVerificationReport(data.verificationReport);
          if (data.requiresPhotoFallback || missingIdentity) {
            setNotFoundState({
              rawBarcode: localValidation.rawBarcode,
              detectedFormat: data.detectedFormat,
              isIsbn: data.isIsbn,
              lookupStatus: "incomplete_metadata",
              providerStatuses: data.providerStatuses ?? [],
              warnings: data.warnings ?? [],
              autoOpenPhotoFallback: false,
            });
          }
          if (missingIdentity) {
            setScannerMode("camera");
            setCameraScanMode("ai_book");
          }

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
            data.metadata.conflicts.length === 0 &&
            !missingIdentity &&
            !data.requiresPhotoFallback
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
            autoOpenPhotoFallback: Boolean(data.requiresPhotoFallback ?? true),
          });
          // Section 7: Automatic fallback switches Phone Camera toggle RIGHT -> AI Book Scan
          // while preserving raw barcode, Accession Number, and partial retrieved metadata
          setScannerMode("camera");
          setCameraScanMode("ai_book");
          setShowForm(true);
          toast({
            title: "Switched to AI Book Scan",
            description:
              "We could not identify this book using its barcode. Capture the Front & Back covers to continue AI research.",
            variant: "info",
          });

          void logScanEvent({
            rawBarcode: localValidation.rawBarcode,
            detectedFormat: data.detectedFormat,
            normalizedIsbn13: data.isbn13,
            normalizedIsbn10: data.isbn10,
            scanResult: data.isIsbn ? "not_found" : "unmapped_barcode",
            errorMessage: data.warnings?.[0] ?? "Book not found",
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          toast({
            title: "Discovery Stopped",
            description: "Search stopped. You can retry failed sources, scan book photos, or enter details manually.",
            variant: "info",
          });
          return;
        }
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
            err instanceof Error ? err.message : "Book discovery failed. Retry search or upload book photos.",
          ],
          autoOpenPhotoFallback: true,
        });
        setScannerMode("camera");
        setCameraScanMode("ai_book");
        setShowForm(true);
        toast({
          title: "Barcode Lookup Unavailable",
          description: "Unable to contact discovery service. Use Retry Search or Scan Book Photos below.",
          variant: "error",
        });
      } finally {
        setLookupLoading(false);
        setDeepResearching(false);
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

  const handleStopDiscovery = React.useCallback(() => {
    discoverAbortRef.current?.abort();
    if (activeDiscoveryId) {
      void fetch("/api/books/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", discoveryId: activeDiscoveryId }),
      }).catch(() => {});
    }
    setLookupLoading(false);
    setDeepResearching(false);
    setDiscoveryStages((prev) =>
      prev.map((st) => (st.state === "searching" ? { ...st, state: "skipped", message: "Stopped" } : st))
    );
  }, [activeDiscoveryId]);

  const handleToggleNotApplicable = React.useCallback((fieldKey: keyof ExcelBookEntry) => {
    setNotApplicableFields((prev) =>
      prev.includes(fieldKey) ? prev.filter((k) => k !== fieldKey) : [...prev, fieldKey]
    );
  }, []);

  const handleFindMissingDetails = React.useCallback(
    async (missingLabels: string[], deepMode = false) => {
      if (!isOnline) {
        toast({
          title: "Offline Mode",
          description: "Online field research requires an active internet connection.",
          variant: "warning",
        });
        return;
      }

      if (!entry.title.trim() && !entry.author1.trim() && !entry.isbn13.trim()) {
        toast({
          title: "Title, Author, or ISBN Needed",
          description:
            "Enter Title, Author, or ISBN (or scan cover photos) first so AI research knows what book to verify.",
          variant: "warning",
        });
        return;
      }

      if (deepMode) setDeepResearching(true);
      else setResearchingMissing(true);

      try {
        const res = await fetch("/api/books/research-fields", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            isbn13: entry.isbn13.trim() || null,
            isbn10: isbn10 || null,
            title: entry.title.trim() || null,
            subtitle: entry.subTitle.trim() || null,
            authors: [entry.author1, entry.auth2, entry.auth3, ...extraAuthors]
              .map((a) => a.trim())
              .filter(Boolean),
            publisherName: entry.publisherName.trim() || null,
            publisherYear: entry.publisherYear.trim() || null,
            publisherPlace: entry.publisherPlace.trim() || null,
            edition: entry.edition.trim() || null,
            volume: entry.volume.trim() || null,
            pageCount: entry.page.trim() ? Number(entry.page.trim()) || null : null,
            subjectName: entry.subjectName.trim() || null,
            missingFields: missingLabels.length > 0 ? missingLabels : ["Page", "Publisher Year", "Publisher Place", "Edition", "Subject Name"],
            deepMode,
            existingMetadata: lastMetadata,
          }),
        });

        const data = (await res.json()) as {
          foundNewFields?: boolean;
          mergedMetadata?: NormalizedBookMetadata | null;
          fieldProvenance?: Record<string, FieldProvenance>;
          sourceReferences?: SourceReference[];
          rejectedMismatches?: Array<{ source: MetadataSource; reason: string }>;
          error?: string;
        };

        if (!res.ok) {
          toast({
            title: "Field Research Failed",
            description: data.error ?? `HTTP ${res.status}`,
            variant: "error",
          });
          return;
        }

        const m = data.mergedMetadata;
        if (m) {
          if (m.isbn_10) {
            setIsbn10((prev) => prev || m.isbn_10 || null);
          }
          setEntry((prev) => ({
            ...prev,
            title: prev.title.trim() || m.title || prev.title,
            subTitle: prev.subTitle.trim() || m.subtitle || prev.subTitle,
            author1: prev.author1.trim() || m.authors?.[0] || prev.author1,
            auth2: prev.auth2.trim() || m.authors?.[1] || prev.auth2,
            auth3: prev.auth3.trim() || m.authors?.[2] || prev.auth3,
            isbn13: prev.isbn13.trim() || m.isbn_13 || prev.isbn13,
            page: prev.page.trim() || (m.page_count ? String(m.page_count) : prev.page),
            edition: prev.edition.trim() || m.edition || prev.edition,
            volume: prev.volume.trim() || m.volume || prev.volume,
            publisherName: prev.publisherName.trim() || m.publisher_name || prev.publisherName,
            publisherYear: prev.publisherYear.trim() || m.publisher_year || prev.publisherYear,
            publisherPlace: prev.publisherPlace.trim() || m.publisher_place || prev.publisherPlace,
            subjectName: prev.subjectName.trim() || m.subjects?.[0] || prev.subjectName,
            keyword:
              prev.keyword.trim() ||
              (m.keywords?.length ? m.keywords.join(", ") : prev.keyword),
          }));
          setFieldSources((prev) => ({ ...m.field_sources, ...prev }));
          if (data.fieldProvenance) {
            setFieldProvenance((prev) => ({ ...data.fieldProvenance, ...prev }));
          }
          if (data.sourceReferences?.length) {
            setSourceReferences((prev) => [...prev, ...data.sourceReferences!]);
          }
          if (m.conflicts?.length) {
            setConflicts(m.conflicts);
          }
          setLastMetadata(m);
        }

        toast({
          title: data.foundNewFields
            ? "Missing Fields Updated"
            : "No Additional Verified Fields Found",
          description: data.foundNewFields
            ? "Verified same-edition bibliographic details have been filled in blank columns."
            : data.rejectedMismatches?.length
              ? "Skipped mismatched edition candidates to protect accuracy. Try capturing the targeted photo suggested below."
              : "Capture the targeted book page recommended in the Missing Field Assistant below.",
          variant: data.foundNewFields ? "success" : "info",
        });
      } catch {
        toast({
          title: "Network Error",
          description: "Could not complete field-level research.",
          variant: "error",
        });
      } finally {
        setResearchingMissing(false);
        setDeepResearching(false);
      }
    },
    [entry, extraAuthors, isOnline, isbn10, lastMetadata, toast]
  );

  const handleTitleAuthorAiSearch = React.useCallback(
    async (input?: {
      title?: string;
      author?: string;
      editionOrPublisher?: string;
      edition?: string;
      publisher?: string;
    }) => {
      const cleanTitle = (input?.title ?? entry.title).trim();
      const cleanAuthor = (input?.author ?? entry.author1).trim();
      const extraHint = input?.editionOrPublisher?.trim() ?? "";
      const looksLikeEdition = /\d+(?:st|nd|rd|th)|\bed\b|edition|rev|reprint/i.test(extraHint);
      const cleanEdition =
        (input?.edition ?? entry.edition).trim() || (looksLikeEdition ? extraHint : "");
      const cleanPublisher =
        (input?.publisher ?? entry.publisherName).trim() || (!looksLikeEdition ? extraHint : "");
      const currentIsbn = entry.isbn13.trim();

      if (!cleanTitle && !cleanAuthor && !currentIsbn) {
        toast({
          title: "Title or Author Required",
          description: "Enter the book Title and/or Author first to research and auto-fill details.",
          variant: "warning",
        });
        return;
      }

      if (!isOnline) {
        toast({
          title: "Offline Mode",
          description: "Online & AI research requires an active internet connection.",
          variant: "warning",
        });
        return;
      }

      discoverAbortRef.current?.abort();
      const ctrl = new AbortController();
      discoverAbortRef.current = ctrl;
      setTitleAuthorSearching(true);
      setDeepResearching(true);
      setTitleAuthorCandidates([]);

      try {
        const res = await fetch("/api/books/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            mode: "title_author_ai",
            deepEnrich: true,
            title: cleanTitle || null,
            author: cleanAuthor || null,
            publisher: cleanPublisher || null,
            edition: cleanEdition || null,
            isbn13: currentIsbn || null,
          }),
        });

        const data = (await res.json().catch(() => ({}))) as {
          candidates?: SecondarySearchCandidate[];
          mergedMetadata?: NormalizedBookMetadata | null;
          fieldProvenance?: Record<string, FieldProvenance>;
          sourceReferences?: SourceReference[];
          providerStatuses?: ProviderStatus[];
          warnings?: string[];
          error?: string;
        };

        if (!res.ok) {
          toast({
            title: "Title & Author Search Failed",
            description: data.error ?? `HTTP ${res.status}`,
            variant: "error",
          });
          return;
        }

        const usableCandidates = (data.candidates ?? []).filter((c) => c.verdict !== "edition_mismatch");
        setTitleAuthorCandidates(usableCandidates.slice(0, 6));

        const topCandidate = usableCandidates.find((c) => c.mismatchReasons.length === 0 &&
          (c.verdict === "exact_edition_match" || c.verdict === "partial_match"));
        let finalMeta = data.mergedMetadata ?? topCandidate?.metadata ?? null;

        if (!finalMeta) {
          setEntry((prev) => ({
            ...applySessionDefaults(prev, settings, sessionDefaults),
            accessionNumber: prev.accessionNumber || accessionNumber.trim(),
            title: prev.title || cleanTitle,
            author1: prev.author1 || cleanAuthor,
            edition: prev.edition || cleanEdition,
            publisherName: prev.publisherName || cleanPublisher,
          }));
          setMetadataSource("manual");
          setShowForm(true);
          toast({
            title: "No Exact Match Found Online",
            description:
              data.warnings?.[0] ??
              "Seeded your entered Title & Author into the form. Adjust spelling or try Scan Book Photos.",
            variant: "warning",
          });
          return;
        }

        // Preserve user-typed values if provider omitted them
        finalMeta = {
          ...finalMeta,
          title: finalMeta.title || cleanTitle,
          authors:
            finalMeta.authors?.length > 0
              ? finalMeta.authors
              : cleanAuthor
                ? [cleanAuthor]
                : [],
          edition: finalMeta.edition || cleanEdition || null,
          publisher_name: finalMeta.publisher_name || cleanPublisher || null,
          isbn_13: finalMeta.isbn_13 || currentIsbn || null,
          fieldProvenance: data.fieldProvenance ?? finalMeta.fieldProvenance,
          sourceUrls: data.sourceReferences?.length
            ? data.sourceReferences
            : finalMeta.sourceUrls,
        };

        setDiscoveryMethod("title_author_ai_research");
        populateFromMetadata(finalMeta, {
          scannedBarcode: finalMeta.isbn_13 ?? rawScannedBarcode ?? "",
          format: finalMeta.isbn_13 ? "ISBN-13" : detectedFormat ?? "UNKNOWN",
          linkMapping: false,
        });

        // If core Excel bibliographic fields are still blank, automatically run targeted field research
        const missingLabels: string[] = [];
        if (!finalMeta.page_count) missingLabels.push("Page");
        if (!finalMeta.publisher_year) missingLabels.push("Publisher Year");
        if (!finalMeta.publisher_place) missingLabels.push("Publisher Place");
        if (!finalMeta.edition) missingLabels.push("Edition");
        if (!finalMeta.subjects?.length) missingLabels.push("Subject Name");

        if (missingLabels.length > 0 && !ctrl.signal.aborted) {
          const enrichRes = await fetch("/api/books/research-fields", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: ctrl.signal,
            body: JSON.stringify({
              isbn13: finalMeta.isbn_13,
              isbn10: finalMeta.isbn_10,
              title: finalMeta.title,
              subtitle: finalMeta.subtitle,
              authors: finalMeta.authors,
              publisherName: finalMeta.publisher_name,
              publisherYear: finalMeta.publisher_year,
              publisherPlace: finalMeta.publisher_place,
              edition: finalMeta.edition,
              volume: finalMeta.volume,
              pageCount: finalMeta.page_count,
              subjectName: finalMeta.subjects?.[0] ?? null,
              missingFields: missingLabels,
              deepMode: true,
              existingMetadata: finalMeta,
            }),
          }).catch(() => null);

          if (enrichRes?.ok) {
            const enrichData = (await enrichRes.json().catch(() => ({}))) as {
              mergedMetadata?: NormalizedBookMetadata | null;
              fieldProvenance?: Record<string, FieldProvenance>;
              sourceReferences?: SourceReference[];
            };
            const m = enrichData.mergedMetadata;
            if (m) {
              if (m.isbn_10) setIsbn10((prev) => prev || m.isbn_10 || null);
              setEntry((prev) => ({
                ...prev,
                subTitle: prev.subTitle.trim() || m.subtitle || prev.subTitle,
                author1: prev.author1.trim() || m.authors?.[0] || prev.author1,
                auth2: prev.auth2.trim() || m.authors?.[1] || prev.auth2,
                auth3: prev.auth3.trim() || m.authors?.[2] || prev.auth3,
                isbn13: prev.isbn13.trim() || m.isbn_13 || prev.isbn13,
                page: prev.page.trim() || (m.page_count ? String(m.page_count) : prev.page),
                edition: prev.edition.trim() || m.edition || prev.edition,
                volume: prev.volume.trim() || m.volume || prev.volume,
                publisherName:
                  prev.publisherName.trim() || m.publisher_name || prev.publisherName,
                publisherYear:
                  prev.publisherYear.trim() || m.publisher_year || prev.publisherYear,
                publisherPlace:
                  prev.publisherPlace.trim() || m.publisher_place || prev.publisherPlace,
                subjectName: prev.subjectName.trim() || m.subjects?.[0] || prev.subjectName,
                keyword:
                  prev.keyword.trim() ||
                  (m.keywords?.length ? m.keywords.join(", ") : prev.keyword),
              }));
              setFieldSources((prev) => ({ ...m.field_sources, ...prev }));
              if (enrichData.fieldProvenance) {
                setFieldProvenance((prev) => ({ ...enrichData.fieldProvenance, ...prev }));
              }
              if (enrichData.sourceReferences?.length) {
                setSourceReferences((prev) => [...prev, ...enrichData.sourceReferences!]);
              }
              setLastMetadata(m);
              finalMeta = m;
            }
          }
        }

        const activeHits = (data.providerStatuses ?? [])
          .filter((p) => p.status === "found")
          .map((p) => p.label)
          .join(", ");

        toast({
          title: "Book Details Filled Using AI",
          description: `Populated "${finalMeta.title}"${finalMeta.isbn_13 ? ` (ISBN ${finalMeta.isbn_13})` : ""}${activeHits ? ` from ${activeHits}` : ""}.`,
          variant: "success",
        });
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        toast({
          title: "Network Error",
          description: "Unable to reach AI & book search services.",
          variant: "error",
        });
      } finally {
        setTitleAuthorSearching(false);
        setDeepResearching(false);
      }
    },
    [
      accessionNumber,
      detectedFormat,
      entry.author1,
      entry.edition,
      entry.isbn13,
      entry.publisherName,
      entry.title,
      isOnline,
      populateFromMetadata,
      rawScannedBarcode,
      sessionDefaults,
      settings,
      toast,
    ]
  );

  const handleDeepResearch = React.useCallback(() => {
    if (rawScannedBarcode?.trim()) {
      void handleBarcodeCaptured(rawScannedBarcode, detectedFormat ?? undefined, true);
    } else if (entry.title.trim() || entry.author1.trim()) {
      void handleTitleAuthorAiSearch({
        title: entry.title,
        author: entry.author1,
        publisher: entry.publisherName,
        edition: entry.edition,
      });
    } else {
      void handleFindMissingDetails([], true);
    }
  }, [
    detectedFormat,
    entry.author1,
    entry.edition,
    entry.publisherName,
    entry.title,
    handleBarcodeCaptured,
    handleFindMissingDetails,
    handleTitleAuthorAiSearch,
    rawScannedBarcode,
  ]);

  const executeReanalyzeBook = React.useCallback(
    async (preserveManual: boolean) => {
      setPendingReanalyzePrompt(false);
      preserveEditedNextRef.current = preserveManual;
      setReanalyzingBook(true);
      try {
        if (capturedPhotos.length > 0) {
          setScannerMode("camera");
          setCameraScanMode("ai_book");
          setReanalyzePhotoPulse((p) => p + 1);
          toast({
            title: "Re-Analyzing Book Photos",
            description: preserveManual
              ? "Re-running Vision & online search while preserving manually edited fields."
              : "Re-running fresh Vision & online search across all fields.",
            variant: "info",
          });
        } else if (rawScannedBarcode?.trim()) {
          await handleBarcodeCaptured(rawScannedBarcode, detectedFormat ?? undefined, true);
        } else if (entry.title.trim() || entry.author1.trim() || entry.isbn13.trim()) {
          await handleTitleAuthorAiSearch({
            title: entry.title,
            author: entry.author1,
            publisher: entry.publisherName,
            edition: entry.edition,
          });
        } else {
          toast({
            title: "Nothing to Re-Analyze",
            description: "Scan a barcode, capture book photos, or enter Title/Author first.",
            variant: "warning",
          });
        }
      } finally {
        setReanalyzingBook(false);
      }
    },
    [
      capturedPhotos.length,
      detectedFormat,
      entry.author1,
      entry.edition,
      entry.isbn13,
      entry.publisherName,
      entry.title,
      handleBarcodeCaptured,
      handleTitleAuthorAiSearch,
      rawScannedBarcode,
      toast,
    ]
  );

  const handleReanalyzeBook = React.useCallback(() => {
    if (manuallyEditedFields.size > 0) {
      setPendingReanalyzePrompt(true);
      return;
    }
    void executeReanalyzeBook(false);
  }, [executeReanalyzeBook, manuallyEditedFields.size]);

  const handleVerifyTitleAndAuthors = React.useCallback(async () => {
    if (!entry.title.trim() && !entry.author1.trim()) {
      toast({
        title: "Title or Author Required",
        description: "Enter or extract Title / Author fields before verifying.",
        variant: "warning",
      });
      return;
    }
    if (!isOnline) {
      toast({
        title: "Offline Mode",
        description: "Verify Title and Authors requires an active internet connection.",
        variant: "warning",
      });
      return;
    }

    setVerifyingTitleAuthors(true);
    try {
      const res = await fetch("/api/books/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "two_pass_title_authors",
          title: entry.title,
          subtitle: entry.subTitle || null,
          authors: [entry.author1, entry.auth2, entry.auth3, ...extraAuthors].filter(Boolean),
          publisherName: entry.publisherName || null,
          publisherYear: entry.publisherYear || null,
          reprintYear,
          publisherPlace: entry.publisherPlace || null,
          edition: entry.edition || null,
          volume: entry.volume || null,
          isbn13: entry.isbn13 || null,
          ocrTextHint: lastOcrTextHint || undefined,
          hasPhysicalImages: capturedPhotos.length > 0,
          runOnlineResearch: true,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        verified?: boolean;
        metadata?: NormalizedBookMetadata;
        report?: TwoPassVerificationReport;
        fieldProvenance?: Record<string, FieldProvenance>;
        sourceReferences?: SourceReference[];
        error?: string;
      };
      if (!res.ok || !json.report) {
        toast({
          title: "Verification Failed",
          description: json.error ?? `Verification request failed (HTTP ${res.status}).`,
          variant: "error",
        });
        return;
      }

      setVerificationReport(json.report);
      if (json.fieldProvenance) {
        setFieldProvenance((prev) => ({ ...prev, ...json.fieldProvenance }));
      }
      if (json.sourceReferences?.length) {
        setSourceReferences((prev) => [...prev, ...json.sourceReferences!]);
      }

      if (json.metadata && json.report.autoCorrectedFields.length > 0) {
        const m = json.metadata;
        setEntry((prev) => ({
          ...prev,
          title: m.title || prev.title,
          subTitle: m.subtitle ?? prev.subTitle,
          author1: m.authors?.[0] ?? prev.author1,
          auth2: m.authors?.[1] ?? "",
          auth3: m.authors?.[2] ?? "",
          publisherName: m.publisher_name ?? prev.publisherName,
        }));
        setExtraAuthors(m.authors?.slice(3) ?? []);
      }

      if (json.report.issues.length > 0) {
        setLowConfidenceFields(
          Array.from(
            new Set([
              ...lowConfidenceFields,
              ...json.report.issues.map((i) =>
                i.field === "publisherYear" ? "publisher_year" : i.field
              ),
            ])
          )
        );
      }

      toast({
        title: json.verified
          ? "Title & Authors Verified"
          : "Title & Authors Flagged for Review",
        description:
          json.report.autoCorrectedFields.length > 0
            ? `Auto-corrected ${json.report.autoCorrectedFields.map((c) => c.field).join(", ")} using Pass 2 Verifier (${json.report.verifierProvider}).`
            : json.report.issues[0]?.message ??
              `Verified independently via ${json.report.verifierProvider}.`,
        variant: json.verified ? "success" : "warning",
      });
    } catch {
      toast({
        title: "Network Error",
        description: "Could not reach two-pass verification endpoint.",
        variant: "error",
      });
    } finally {
      setVerifyingTitleAuthors(false);
    }
  }, [
    capturedPhotos.length,
    entry.auth2,
    entry.auth3,
    entry.author1,
    entry.edition,
    entry.isbn13,
    entry.publisherName,
    entry.publisherPlace,
    entry.publisherYear,
    entry.subTitle,
    entry.title,
    entry.volume,
    extraAuthors,
    isOnline,
    lastOcrTextHint,
    lowConfidenceFields,
    reprintYear,
    toast,
  ]);

  const resetForNextBook = React.useCallback(
    (advanceAccession: boolean) => {
      discoverAbortRef.current?.abort();
      const nextAcc =
        advanceAccession && autoIncrement
          ? incrementAccessionNumber(accessionNumber, settings.accession_prefix)
          : "";
      setAccessionNumber(nextAcc);
      setShowForm(false);
      setNotFoundState(null);
      setRequestedPhotoSlot(null);
      setCapturedPhotos([]);
      setTitleAuthorCandidates([]);
      setCameraScanMode("barcode");
      setDiscoveryStages([]);
      setActiveDiscoveryId(null);
      setSourceReferences([]);
      setFieldProvenance({});
      setDiscoveryMethod(null);
      setRawScannedBarcode(null);
      setDetectedFormat(null);
      setLinkBarcodeMapping(false);
      setConflicts([]);
      setLowConfidenceFields([]);
      setNotApplicableFields([]);
      setEditors([]);
      setTranslators([]);
      setSeriesName(null);
      setReprintYear(null);
      setFieldEvidence({});
      setVerificationReport(null);
      setManuallyEditedFields(new Set());
      setInitialAiBaseline(null);
      setLastOcrTextHint("");
      setPendingReanalyzePrompt(false);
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
            fieldProvenance,
            sourceReferences,
            discoveryMethod,
            notApplicableFields,
            editors,
            translators,
            seriesName,
            reprintYear,
            initialAiBaseline,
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
        onSavedEntry?.(parsed.data);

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
      discoveryMethod,
      editors,
      entry,
      extraAuthors,
      fieldProvenance,
      fieldSources,
      initialAiBaseline,
      isBulkMode,
      isOnline,
      isbn10,
      language,
      linkBarcodeMapping,
      metadataSource,
      notApplicableFields,
      onSavedEntry,
      onStatsUpdate,
      rawScannedBarcode,
      refreshPendingCount,
      reprintYear,
      resetForNextBook,
      scannerMode,
      seriesName,
      sourceReferences,
      toast,
      translators,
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

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={!isScannerUnlocked}
              onClick={() => {
                setNotFoundState(null);
                setScannerMode("manual");
                setTitleAuthorFocusPulse((p) => p + 1);
              }}
              className="text-xs font-semibold text-[#065F46] hover:underline disabled:opacity-40 cursor-pointer"
            >
              Title &amp; Author AI Search →
            </button>
            <button
              type="button"
              disabled={!isScannerUnlocked}
              onClick={() => {
                setMetadataSource("none");
                setVerificationStatus("pending_verification");
                setScannerMode("camera");
                setCameraScanMode("ai_book");
                setEntry(
                  applySessionDefaults(
                    createEmptyExcelBookEntry(accessionNumber.trim(), settings.default_timezone),
                    settings,
                    sessionDefaults
                  )
                );
                setNotFoundState(null);
                setShowForm(true);
              }}
              className="text-xs font-semibold text-[#065F46] hover:underline disabled:opacity-40 cursor-pointer"
            >
              No Barcode? Scan Book Photos →
            </button>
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
              className="text-xs font-medium text-[#64748B] hover:text-[#065F46] hover:underline disabled:opacity-40 cursor-pointer"
            >
              Enter manually →
            </button>
            {(accessionNumber.trim() || showForm || capturedPhotos.length > 0 || notFoundState) && (
              <button
                type="button"
                onClick={() => resetForNextBook(false)}
                className="text-xs font-medium text-[#DC2626] hover:underline cursor-pointer"
              >
                Clear All
              </button>
            )}
          </div>
        </div>

        <ScannerModeSelector
          mode={scannerMode}
          onChange={(next) => {
            discoverAbortRef.current?.abort();
            setLookupLoading(false);
            setScannerMode(next);
          }}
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
          <div ref={photoWorkspaceRef}>
            <CameraScanner
              disabled={!isScannerUnlocked || lookupLoading}
              soundEnabled={settings.scanner_sound_enabled}
              vibrationEnabled={settings.scanner_vibration_enabled}
              cameraScanMode={cameraScanMode}
              onModeSwitchCleanup={() => {
                discoverAbortRef.current?.abort();
                setLookupLoading(false);
              }}
              onCameraScanModeChange={(nextMode) => setCameraScanMode(nextMode)}
              onDetected={(res) => void handleBarcodeCaptured(res.rawBarcode, res.detectedFormat)}
              aiBookPanel={
                <BookPhotoScanner
                  initialCaptureMode={photoCaptureHint}
                  showFallbackNotice={Boolean(notFoundState)}
                  requestedSlot={requestedPhotoSlot}
                  scannedIsbn13={rawScannedBarcode ? validateBarcode(rawScannedBarcode).isbn13 : null}
                  reanalyzeTrigger={reanalyzePhotoPulse}
                  photos={capturedPhotos}
                  onPhotosChange={setCapturedPhotos}
                  onBarcodeDetectedOnBackCover={(code) => {
                    if (!rawScannedBarcode) setRawScannedBarcode(code);
                  }}
                  onApplyExtraction={handleApplyOcrExtraction}
                  onUseExtractedTitle={handleUseExtractedTitle}
                  onSelectOnlineCandidate={handleSelectOnlineCandidate}
                  onSearchWithExtracted={(q, t) => {
                    if (t === "isbn") void handleBarcodeCaptured(q);
                    else {
                      preserveEditedNextRef.current = true;
                      void handleTitleAuthorAiSearch(t === "title" ? { title: q } : { author: q });
                    }
                  }}
                />
              }
            />
          </div>
        )}

        {scannerMode === "manual" && (
          <ManualScanner
            disabled={!isScannerUnlocked}
            loading={lookupLoading}
            searchingTitleAuthor={titleAuthorSearching}
            titleAuthorFocusPulse={titleAuthorFocusPulse}
            onSubmitBarcode={(code) => void handleBarcodeCaptured(code)}
            onSearchByTitleAuthor={(input) => void handleTitleAuthorAiSearch(input)}
          />
        )}

        {(lookupLoading || titleAuthorSearching) && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-[#065F46]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>
              {titleAuthorSearching
                ? "Searching by Title & Author across Local DB, Google Books, Open Library, LoC & AI Web Research..."
                : "Running Multi-Source Discovery Engine (Local DB, Google Books, Open Library, Google Search & AI Research)..."}
            </span>
          </div>
        )}
      </div>

      {/* Real-Time Provider Progress Tracker */}
      {discoveryStages.length > 0 && (
        <DiscoveryProgressPanel
          accessionNumber={accessionNumber.trim()}
          rawBarcode={rawScannedBarcode}
          isRunning={lookupLoading}
          stages={discoveryStages}
          sourceReferences={sourceReferences}
          operatingMode={settings.ai_mode ?? "free"}
          onStopSearch={handleStopDiscovery}
          onRetryFailedSources={() => {
            if (rawScannedBarcode) {
              void handleBarcodeCaptured(rawScannedBarcode, detectedFormat ?? undefined);
            }
          }}
          onScanBookPhotos={() => {
            setScannerMode("camera");
            setCameraScanMode("ai_book");
            setShowForm(true);
            photoWorkspaceRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          }}
          onManualEntry={() => {
            setNotFoundState(null);
            setShowForm(true);
          }}
        />
      )}

      {/* Step 3: Book Not Found & Automatic Photo Fallback Panel (if applicable) */}
      {notFoundState && (
        <BookNotFoundPanel
          scannedIsbn13={validateBarcode(notFoundState.rawBarcode).isbn13}
          accessionNumber={accessionNumber.trim()}
          rawBarcode={notFoundState.rawBarcode}
          detectedFormat={notFoundState.detectedFormat}
          isIsbn={notFoundState.isIsbn}
          lookupStatus={notFoundState.lookupStatus}
          providerStatuses={notFoundState.providerStatuses}
          warnings={notFoundState.warnings}
          autoOpenPhotoFallback={notFoundState.autoOpenPhotoFallback}
          requestedPhotoSlot={requestedPhotoSlot}
          hideInlinePhotoScanner={scannerMode === "camera" && cameraScanMode === "ai_book"}
          photos={capturedPhotos}
          onPhotosChange={setCapturedPhotos}
          onFocusPhotoScanner={(hint) => {
            setPhotoCaptureHint(hint);
            setScannerMode("camera");
            setCameraScanMode("ai_book");
            photoWorkspaceRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          }}
          onRetrySearch={() =>
            void handleBarcodeCaptured(notFoundState.rawBarcode, notFoundState.detectedFormat)
          }
          onApplyOcrExtraction={handleApplyOcrExtraction}
          onUseExtractedTitle={handleUseExtractedTitle}
          onSelectOnlineCandidate={handleSelectOnlineCandidate}
          onAiTitleAuthorSearch={(input) => void handleTitleAuthorAiSearch(input)}
          aiSearching={titleAuthorSearching}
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

      {/* Step 4: Book Preview + Data Completion Dashboard + 24-Field Editable Form */}
      {showForm && (
        <div className="space-y-4">
          {titleAuthorCandidates.length > 1 && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[#065F46] flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>
                    Other Matching Editions Found via Title &amp; Author Search (
                    {titleAuthorCandidates.length})
                  </span>
                </p>
                <span className="text-[11px] text-[#64748B]">
                  Top verified match auto-filled below — switch if needed
                </span>
              </div>
              <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-3">
                {titleAuthorCandidates.slice(0, 6).map((cand, idx) => (
                  <div
                    key={`${cand.metadata.isbn_13 ?? cand.metadata.title}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-white p-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-[#0F172A]">
                        {cand.metadata.title}
                      </p>
                      <p className="truncate text-[11px] text-[#64748B]">
                        {cand.metadata.authors.slice(0, 2).join(", ") || "Unknown Author"} ·{" "}
                        {cand.metadata.publisher_year || "Year?"} ·{" "}
                        {cand.metadata.isbn_13 || "No ISBN"}
                      </p>
                      <div className="mt-1 flex items-center gap-1">
                        <Badge variant="secondary" className="text-[10px]">
                          {cand.metadata.metadata_source.replace(/_/g, " ")}
                        </Badge>
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        populateFromMetadata(cand.metadata, {
                          scannedBarcode: cand.metadata.isbn_13 ?? rawScannedBarcode ?? "",
                          format: cand.metadata.isbn_13 ? "ISBN-13" : detectedFormat ?? "UNKNOWN",
                          linkMapping: false,
                        })
                      }
                      className="shrink-0 text-xs"
                    >
                      Use Edition
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <BookPreviewCard
            entry={entry}
            coverUrl={coverUrl}
            metadataSource={metadataSource}
            verificationStatus={verificationStatus}
            existingCopiesCount={existingCopiesCount}
          />

          {pendingReanalyzePrompt && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 space-y-2.5">
              <p className="font-semibold">
                You have manually edited {manuallyEditedFields.size} field(s). Choose how to apply
                Re-Analyze Book results:
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void executeReanalyzeBook(true)}
                >
                  Preserve My Verified Edits &amp; Fill Other Fields
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void executeReanalyzeBook(false)}
                >
                  Overwrite All Fields
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setPendingReanalyzePrompt(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}

          <DataCompletionDashboard
            entry={entry}
            fieldSources={fieldSources}
            fieldProvenance={fieldProvenance}
            sourceReferences={sourceReferences}
            verificationStatus={verificationStatus}
            notApplicableFields={notApplicableFields}
            researchingMissing={researchingMissing}
            deepResearching={deepResearching}
            reanalyzing={reanalyzingBook}
            verifyingTitleAuthors={verifyingTitleAuthors}
            verificationReport={verificationReport}
            fieldEvidence={fieldEvidence}
            saving={saving}
            onFindMissingDetails={(labels) => void handleFindMissingDetails(labels, false)}
            onDeepResearch={handleDeepResearch}
            onRetryFailedSources={() => {
              if (rawScannedBarcode) {
                void handleBarcodeCaptured(rawScannedBarcode, detectedFormat ?? undefined);
              }
            }}
            onReanalyzeBook={handleReanalyzeBook}
            onVerifyTitleAndAuthors={() => void handleVerifyTitleAndAuthors()}
            onVerifyAndSave={() => void submitSave(false, "verified")}
            onSaveAndNext={() => void submitSave(true)}
            onRequestPhotoCapture={(pageType) => {
              setRequestedPhotoSlot(pageType);
              setScannerMode("camera");
              setCameraScanMode("ai_book");
              photoWorkspaceRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
            }}
          />

          <BookDetailsForm
            entry={entry}
            onChange={(field, val) => {
              setManuallyEditedFields((prev) => {
                const next = new Set(prev);
                next.add(field);
                return next;
              });
              setEntry((prev) => ({ ...prev, [field]: val }));
              setFormErrors((prev) => ({ ...prev, [field]: undefined }));
            }}
            fieldSources={fieldSources}
            fieldProvenance={fieldProvenance}
            sourceReferences={sourceReferences}
            conflicts={conflicts}
            lowConfidenceFields={lowConfidenceFields}
            notApplicableFields={notApplicableFields}
            onToggleNotApplicable={handleToggleNotApplicable}
            extraAuthors={extraAuthors}
            editors={editors}
            translators={translators}
            seriesName={seriesName}
            reprintYear={reprintYear}
            settings={settings}
            verificationStatus={verificationStatus}
            onVerificationStatusChange={setVerificationStatus}
            saving={saving}
            showScanNext={true}
            onAiAutoFillFromForm={() =>
              void handleTitleAuthorAiSearch({
                title: entry.title,
                author: entry.author1,
                publisher: entry.publisherName,
                edition: entry.edition,
              })
            }
            aiFillingFromForm={titleAuthorSearching || deepResearching}
            onSave={() => void submitSave(false)}
            onSaveAndNext={() => void submitSave(true)}
            onRescan={() => {
              setShowForm(false);
              setNotFoundState(null);
              setScannerReadyPulse((p) => p + 1);
            }}
            onClear={() => resetForNextBook(false)}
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
