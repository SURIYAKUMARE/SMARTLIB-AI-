"use client";

import * as React from "react";
import { AlertCircle, Search, Link2, FileEdit, Loader2, BookOpen } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { BarcodeFormat, NormalizedBookMetadata } from "@/types";

export function BookNotFoundPanel({
  accessionNumber,
  rawBarcode,
  detectedFormat,
  isIsbn,
  warnings = [],
  onSelectResult,
  onManualEntry,
  onSavePending,
}: {
  accessionNumber: string;
  rawBarcode: string;
  detectedFormat: BarcodeFormat;
  isIsbn: boolean;
  warnings?: string[];
  onSelectResult: (metadata: NormalizedBookMetadata, linkMapping: boolean) => void;
  onManualEntry: () => void;
  onSavePending: () => void;
}) {
  const [searchQuery, setSearchQuery] = React.useState("");
  const [searchType, setSearchType] = React.useState<"general" | "title" | "author">("title");
  const [searching, setSearching] = React.useState(false);
  const [localResults, setLocalResults] = React.useState<
    Array<NormalizedBookMetadata & { bookId: string }>
  >([]);
  const [externalResults, setExternalResults] = React.useState<NormalizedBookMetadata[]>([]);
  const [searchError, setSearchError] = React.useState<string | null>(null);
  const [hasSearched, setHasSearched] = React.useState(false);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    setSearchError(null);
    setHasSearched(true);
    try {
      const res = await fetch(
        `/api/books/lookup?q=${encodeURIComponent(searchQuery.trim())}&type=${searchType}`,
        { cache: "no-store" }
      );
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

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#D97706]" />
          <div>
            <h3 className="text-base font-semibold text-[#0F172A]">
              Book Not Found for Barcode{" "}
              <span className="font-mono text-[#065F46]">{rawBarcode}</span>
            </h3>
            <p className="mt-0.5 text-xs text-[#64748B]">
              Accession Number <strong className="font-mono text-[#0F172A]">{accessionNumber}</strong>{" "}
              and barcode (<Badge variant="secondary">{detectedFormat}</Badge>) have been
              preserved. No unrelated book was guessed or auto-filled.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={onManualEntry}>
            <FileEdit className="h-3.5 w-3.5" />
            <span>Enter All Details Manually</span>
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={onSavePending}>
            <span>Save as Pending Verification</span>
          </Button>
        </div>
      </div>

      {warnings.length > 0 && (
        <ul className="space-y-1 rounded-lg bg-white/80 p-3 text-xs text-amber-900 border border-amber-200">
          {warnings.map((w, idx) => (
            <li key={idx}>• {w}</li>
          ))}
        </ul>
      )}

      {/* Search by Title / Author / Local Catalogue */}
      <form onSubmit={handleSearch} className="flex flex-col gap-2 sm:flex-row">
        <Select
          value={searchType}
          onChange={(e) => setSearchType(e.target.value as "general" | "title" | "author")}
          className="sm:w-44"
        >
          <option value="title">Search by Title</option>
          <option value="author">Search by Author</option>
          <option value="general">General Search</option>
        </Select>
        <Input
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search local catalogue, Google Books, or Open Library..."
          className="flex-1 bg-white"
        />
        <Button type="submit" disabled={searching || !searchQuery.trim()}>
          {searching ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Search className="h-4 w-4" />
          )}
          <span>Search</span>
        </Button>
      </form>

      {searchError && (
        <p className="text-xs font-medium text-[#DC2626]">{searchError}</p>
      )}

      {hasSearched && !searching && localResults.length === 0 && externalResults.length === 0 && (
        <p className="text-xs text-[#64748B]">
          No matching titles found. Use &ldquo;Enter All Details Manually&rdquo; below to record
          this book cleanly.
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
                  <p className="truncate text-sm font-semibold text-[#0F172A]">{item.title}</p>
                  <p className="truncate text-xs text-[#64748B]">
                    {item.authors.join(", ") || "Unknown Author"} ·{" "}
                    {item.isbn_13 || "No ISBN"}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => onSelectResult(item, !isIsbn)}
                >
                  <Link2 className="h-3.5 w-3.5" />
                  <span>{isIsbn ? "Use Record" : "Link Barcode"}</span>
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {externalResults.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-[#64748B]">
            External Database Suggestions — Verify Edition Carefully ({externalResults.length})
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
                    <p className="truncate text-sm font-semibold text-[#0F172A]">{item.title}</p>
                    <p className="truncate text-xs text-[#64748B]">
                      {item.authors.join(", ") || "Unknown"} · {item.publisher_name || "—"} (
                      {item.publisher_year || "—"}) · {item.isbn_13 || "No ISBN"}
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onSelectResult(item, !isIsbn)}
                >
                  Select
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
