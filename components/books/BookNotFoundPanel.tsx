"use client";

import * as React from "react";
import {
  AlertCircle,
  Search,
  Link2,
  FileEdit,
  Loader2,
  BookOpen,
  RotateCw,
  Camera,
  Upload,
  Sparkles,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { BookPhotoScanner, type PhotoSlotItem } from "@/components/scanner/BookPhotoScanner";
import type {
  BarcodeFormat,
  LookupStatus,
  NormalizedBookMetadata,
  OcrExtractionResult,
  OcrPageType,
  ProviderStatus,
  SecondarySearchCandidate,
} from "@/types";

const LOOKUP_STATUS_META: Record<
  LookupStatus,
  { heading: string; badge: string; tone: "error" | "warning" }
> = {
  invalid_checksum: {
    heading: "Invalid ISBN Checksum (Original Barcode Preserved)",
    badge: "Invalid Checksum",
    tone: "error",
  },
  api_auth_error: {
    heading: "External API Authentication Failure",
    badge: "API Auth Error",
    tone: "error",
  },
  api_invalid_request: {
    heading: "Invalid API Request or Configuration",
    badge: "API Config Error",
    tone: "error",
  },
  api_quota_exceeded: {
    heading: "External API Quota Exceeded",
    badge: "Quota Exceeded",
    tone: "warning",
  },
  network_error: {
    heading: "Network Failure While Querying Catalogues",
    badge: "Network Error",
    tone: "error",
  },
  non_isbn_unmapped: {
    heading: "Unmapped Non-ISBN Barcode",
    badge: "Non-ISBN Barcode",
    tone: "warning",
  },
  incomplete_metadata: {
    heading: "Incomplete Book Metadata Retrieved",
    badge: "Incomplete Metadata",
    tone: "warning",
  },
  not_found: {
    heading: "Book Not Found in Online Catalogues",
    badge: "Not Found",
    tone: "warning",
  },
  found: {
    heading: "Book Found",
    badge: "Found",
    tone: "warning",
  },
};

export function BookNotFoundPanel({
  accessionNumber,
  rawBarcode,
  scannedIsbn13,
  detectedFormat,
  isIsbn,
  lookupStatus = "not_found",
  providerStatuses = [],
  warnings = [],
  autoOpenPhotoFallback = false,
  requestedPhotoSlot = null,
  hideInlinePhotoScanner = false,
  photos,
  onPhotosChange,
  onFocusPhotoScanner,
  onRetrySearch,
  onSelectResult,
  onApplyOcrExtraction,
  onUseExtractedTitle,
  onSelectOnlineCandidate,
  onAiTitleAuthorSearch,
  aiSearching = false,
  onManualEntry,
  onSavePending,
}: {
  accessionNumber: string;
  rawBarcode: string;
  scannedIsbn13?: string | null;
  detectedFormat: BarcodeFormat;
  isIsbn: boolean;
  lookupStatus?: LookupStatus;
  providerStatuses?: ProviderStatus[];
  warnings?: string[];
  autoOpenPhotoFallback?: boolean;
  requestedPhotoSlot?: OcrPageType | null;
  hideInlinePhotoScanner?: boolean;
  photos?: PhotoSlotItem[];
  onPhotosChange?: React.Dispatch<React.SetStateAction<PhotoSlotItem[]>>;
  onFocusPhotoScanner?: (mode: "camera" | "upload") => void;
  onRetrySearch: () => void;
  onSelectResult: (metadata: NormalizedBookMetadata, linkMapping: boolean) => void;
  onApplyOcrExtraction: (extraction: OcrExtractionResult) => void;
  onUseExtractedTitle?: (title: string) => void;
  onSelectOnlineCandidate?: (
    candidate: SecondarySearchCandidate,
    extraction: OcrExtractionResult | null
  ) => void;
  onAiTitleAuthorSearch?: (input: {
    title: string;
    author: string;
    editionOrPublisher?: string;
  }) => void;
  aiSearching?: boolean;
  onManualEntry: () => void;
  onSavePending: () => void;
}) {
  const [searchQuery, setSearchQuery] = React.useState("");
  const [authorFilter, setAuthorFilter] = React.useState("");
  const [searchType, setSearchType] = React.useState<
    "title" | "author" | "publisher" | "isbn" | "edition" | "general"
  >("title");
  const [editionFilter, setEditionFilter] = React.useState("");
  const [searching, setSearching] = React.useState(false);
  const [localResults, setLocalResults] = React.useState<
    Array<NormalizedBookMetadata & { bookId: string }>
  >([]);
  const [externalResults, setExternalResults] = React.useState<NormalizedBookMetadata[]>([]);
  const [searchError, setSearchError] = React.useState<string | null>(null);
  const [hasSearched, setHasSearched] = React.useState(false);
  const [showAltSearch, setShowAltSearch] = React.useState(true);
  const [photoScannerMode, setPhotoScannerMode] = React.useState<
    "closed" | "camera" | "upload"
  >(autoOpenPhotoFallback ? "upload" : "closed");

  React.useEffect(() => {
    if (autoOpenPhotoFallback || requestedPhotoSlot) {
      setPhotoScannerMode((curr) => (curr === "closed" ? "upload" : curr));
    }
  }, [autoOpenPhotoFallback, requestedPhotoSlot]);

  const searchInputRef = React.useRef<HTMLInputElement | null>(null);
  const statusMeta = LOOKUP_STATUS_META[lookupStatus] ?? LOOKUP_STATUS_META.not_found;

  const runSearch = async (
    queryText: string,
    type: "title" | "author" | "publisher" | "isbn" | "edition" | "general"
  ) => {
    if (!queryText.trim()) return;
    setSearching(true);
    setSearchError(null);
    setHasSearched(true);
    try {
      const params = new URLSearchParams({
        q: queryText.trim(),
        type,
      });
      if (editionFilter.trim()) params.set("edition", editionFilter.trim());

      const res = await fetch(`/api/books/lookup?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setSearchError(body.error ?? "Search failed.");
        return;
      }
      const data = (await res.json()) as {
        localResults: Array<NormalizedBookMetadata & { bookId: string }>;
        externalResults: NormalizedBookMetadata[];
      };
      setLocalResults(data.localResults ?? []);
      setExternalResults(data.externalResults ?? []);
    } catch {
      setSearchError("Network error while searching book databases.");
    } finally {
      setSearching(false);
    }
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    void runSearch(searchQuery, searchType);
  };

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <AlertCircle
            className={`mt-0.5 h-5 w-5 shrink-0 ${
              statusMeta.tone === "error" ? "text-[#DC2626]" : "text-[#D97706]"
            }`}
          />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-[#0F172A]">
                {statusMeta.heading}
              </h3>
              <Badge variant={statusMeta.tone === "error" ? "error" : "warning"}>
                {statusMeta.badge}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-[#64748B]">
              Accession Number{" "}
              <strong className="font-mono text-[#0F172A]">{accessionNumber}</strong> and scanned
              barcode{" "}
              <strong className="font-mono text-[#065F46]">{rawBarcode}</strong> (
              <Badge variant="secondary">{detectedFormat}</Badge>) are preserved verbatim.
            </p>
          </div>
        </div>

        {/* 5 Explicit Fallback Actions */}
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={onRetrySearch}>
            <RotateCw className="h-3.5 w-3.5" />
            <span>Retry Search</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setShowAltSearch(true);
              setTimeout(() => searchInputRef.current?.focus(), 40);
            }}
          >
            <Search className="h-3.5 w-3.5" />
            <span>Search by Title</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant={photoScannerMode === "camera" ? "default" : "outline"}
            onClick={() => {
              if (hideInlinePhotoScanner && onFocusPhotoScanner) {
                onFocusPhotoScanner("camera");
              } else {
                setPhotoScannerMode("camera");
              }
            }}
          >
            <Camera className="h-3.5 w-3.5" />
            <span>Scan Book Photos</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant={photoScannerMode === "upload" ? "default" : "outline"}
            onClick={() => {
              if (hideInlinePhotoScanner && onFocusPhotoScanner) {
                onFocusPhotoScanner("upload");
              } else {
                setPhotoScannerMode("upload");
              }
            }}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Upload Book Images</span>
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={onManualEntry}>
            <FileEdit className="h-3.5 w-3.5" />
            <span>Enter Details Manually</span>
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={onSavePending}>
            <span>Save Pending</span>
          </Button>
        </div>
      </div>

      {/* Per-provider Diagnostics */}
      {providerStatuses.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {providerStatuses.map((ps) => (
            <Badge
              key={ps.provider}
              variant={
                ps.status === "found"
                  ? "success"
                  : ps.status === "not_found"
                    ? "secondary"
                    : ps.status === "quota_exceeded"
                      ? "warning"
                      : "error"
              }
              title={ps.message ?? ps.status}
              className="text-[11px]"
            >
              {ps.label}: {ps.status.replace("_", " ")}
            </Badge>
          ))}
        </div>
      )}

      {warnings.length > 0 && (
        <ul className="space-y-1 rounded-lg bg-white/90 p-3 text-xs text-amber-900 border border-amber-200">
          {warnings.map((w, idx) => (
            <li key={idx}>• {w}</li>
          ))}
        </ul>
      )}

      {/* AI Book Photo Scanner (Tesseract.js + Multimodal Vision + Automatic Secondary Search) */}
      {photoScannerMode !== "closed" && !hideInlinePhotoScanner && (
        <BookPhotoScanner
          initialCaptureMode={photoScannerMode}
          showFallbackNotice={true}
          requestedSlot={requestedPhotoSlot}
          scannedIsbn13={scannedIsbn13}
          photos={photos}
          onPhotosChange={onPhotosChange}
          onApplyExtraction={onApplyOcrExtraction}
          onUseExtractedTitle={onUseExtractedTitle}
          onSelectOnlineCandidate={onSelectOnlineCandidate}
          onSearchWithExtracted={(q, t) => {
            setShowAltSearch(true);
            setSearchQuery(q);
            setSearchType(t);
            void runSearch(q, t);
          }}
        />
      )}

      {/* Multi-field Alternative Search */}
      {showAltSearch && (
        <form onSubmit={handleSearch} className="space-y-2">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
            <div className="sm:col-span-2">
              <Select
                aria-label="Alternative search field"
                value={searchType}
                onChange={(e) =>
                  setSearchType(
                    e.target.value as
                      | "title"
                      | "author"
                      | "publisher"
                      | "isbn"
                      | "edition"
                      | "general"
                  )
                }
              >
                <option value="title">Title</option>
                <option value="author">Author</option>
                <option value="publisher">Publisher</option>
                <option value="isbn">ISBN</option>
                <option value="edition">Edition</option>
                <option value="general">All</option>
              </Select>
            </div>
            <div className="sm:col-span-4">
              <Input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  searchType === "author" ? "Enter author name..." : "Book title / query..."
                }
                className="bg-white"
              />
            </div>
            <div className="sm:col-span-4">
              <Input
                value={authorFilter}
                onChange={(e) => setAuthorFilter(e.target.value)}
                aria-label="Alternative Search Author"
                placeholder="Author name (for Title + Author AI)"
                className="bg-white"
              />
            </div>
            <div className="sm:col-span-2">
              <Input
                value={editionFilter}
                onChange={(e) => setEditionFilter(e.target.value)}
                placeholder="Edition (opt.)"
                className="bg-white"
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              variant="outline"
              disabled={searching || (!searchQuery.trim() && !authorFilter.trim())}
              className="bg-white"
              onClick={(e) => {
                if (!searchQuery.trim() && authorFilter.trim()) {
                  e.preventDefault();
                  setSearchQuery(authorFilter.trim());
                  setSearchType("author");
                  void runSearch(authorFilter.trim(), "author");
                }
              }}
            >
              {searching ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Search className="h-4 w-4" />
              )}
              <span>Search Catalogue List</span>
            </Button>
            {onAiTitleAuthorSearch && (
              <Button
                type="button"
                disabled={aiSearching || (!searchQuery.trim() && !authorFilter.trim())}
                onClick={() =>
                  onAiTitleAuthorSearch({
                    title: searchType === "author" ? "" : searchQuery.trim(),
                    author:
                      authorFilter.trim() ||
                      (searchType === "author" ? searchQuery.trim() : ""),
                    editionOrPublisher: editionFilter.trim() || undefined,
                  })
                }
                className="bg-[#065F46] text-white hover:bg-[#064E3B]"
                title="Run AI Research using Title & Author and auto-fill all 24 Excel fields"
              >
                {aiSearching ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                <span>{aiSearching ? "AI Researching..." : "AI Search & Fill All Details"}</span>
              </Button>
            )}
          </div>
        </form>
      )}

      {searchError && (
        <p className="text-xs font-medium text-[#DC2626]">{searchError}</p>
      )}

      {hasSearched &&
        !searching &&
        localResults.length === 0 &&
        externalResults.length === 0 && (
          <p className="text-xs text-[#64748B]">
            No matching editions found across Local Catalogue, Google Books, Open Library, Internet
            Archive, or Crossref. Try &ldquo;Scan Book Photos&rdquo; or &ldquo;Enter Details
            Manually&rdquo;.
          </p>
        )}

      {localResults.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-[#065F46]">
            Local Library Catalogue Matches ({localResults.length})
          </p>
          <div className="grid gap-2 md:grid-cols-2">
            {localResults.map((item) => (
              <div
                key={item.bookId}
                className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-white p-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[#0F172A]">
                    {item.title}
                  </p>
                  <p className="truncate text-xs text-[#64748B]">
                    {item.authors.join(", ") || "Unknown Author"} ·{" "}
                    {item.edition ? `${item.edition} · ` : ""}
                    {item.isbn_13 || "No ISBN"}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => onSelectResult(item, true)}
                >
                  <Link2 className="h-3.5 w-3.5" />
                  <span>{isIsbn ? "Use & Link" : "Link Barcode"}</span>
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {externalResults.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-[#64748B]">
            Multi-Source Edition Matches — Verify Edition Carefully ({externalResults.length})
          </p>
          <div className="grid gap-2 md:grid-cols-2">
            {externalResults.map((item, idx) => (
              <div
                key={`${item.isbn_13 ?? item.title}-${idx}`}
                className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <BookOpen className="h-4 w-4 shrink-0 text-[#64748B]" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-[#0F172A]">
                      {item.title}
                    </p>
                    <p className="truncate text-xs text-[#64748B]">
                      {item.authors.join(", ") || "Unknown"} ·{" "}
                      {item.publisher_name || "—"} ({item.publisher_year || "—"}) ·{" "}
                      {item.edition ? `${item.edition} · ` : ""}
                      {item.isbn_13 || "No ISBN"} · [{item.metadata_source}]
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onSelectResult(item, true)}
                >
                  Select Edition
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
