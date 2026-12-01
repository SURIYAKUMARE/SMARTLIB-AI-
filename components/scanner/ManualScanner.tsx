"use client";

import * as React from "react";
import { Search, Loader2, Sparkles } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { validateBarcode } from "@/services/barcodeValidator";

export function ManualScanner({
  disabled = false,
  loading = false,
  searchingTitleAuthor = false,
  titleAuthorFocusPulse = 0,
  onSubmitBarcode,
  onSearchByTitleAuthor,
}: {
  disabled?: boolean;
  loading?: boolean;
  searchingTitleAuthor?: boolean;
  titleAuthorFocusPulse?: number;
  onSubmitBarcode: (rawBarcode: string) => void;
  onSearchByTitleAuthor?: (input: {
    title: string;
    author: string;
    editionOrPublisher?: string;
  }) => void;
}) {
  const [value, setValue] = React.useState("");
  const [bookTitle, setBookTitle] = React.useState("");
  const [authorName, setAuthorName] = React.useState("");
  const [editionOrPublisher, setEditionOrPublisher] = React.useState("");
  const titleInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    if (titleAuthorFocusPulse > 0) {
      setTimeout(() => titleInputRef.current?.focus(), 40);
    }
  }, [titleAuthorFocusPulse]);

  const preview = React.useMemo(() => {
    if (!value.trim()) return null;
    return validateBarcode(value);
  }, [value]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!value.trim() || disabled || loading) return;
    onSubmitBarcode(value.trim());
  };

  const handleTitleAuthorSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSearchByTitleAuthor || disabled || loading || searchingTitleAuthor) return;
    if (!bookTitle.trim() && !authorName.trim()) return;
    onSearchByTitleAuthor({
      title: bookTitle.trim(),
      author: authorName.trim(),
      editionOrPublisher: editionOrPublisher.trim() || undefined,
    });
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <Input
            value={value}
            disabled={disabled}
            onChange={(e) => setValue(e.target.value)}
            placeholder={
              disabled
                ? "Enter & confirm Accession Number above first..."
                : "Type or paste ISBN-13, ISBN-10, or library barcode (e.g. 9780134685991)"
            }
            aria-label="Manual ISBN or Barcode"
            className="h-12 font-mono text-base tracking-wide"
          />
          <Button
            type="submit"
            disabled={disabled || loading || !value.trim()}
            className="h-12 px-5 shrink-0"
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4" />
            )}
            <span>Fetch Book Details</span>
          </Button>
        </div>

        {preview && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant={preview.isValid ? "success" : "error"}>
              {preview.format}
            </Badge>
            {preview.isIsbn && preview.isbn13 && (
              <span className="text-[#065F46] font-medium">
                Valid ISBN-13: <span className="font-mono">{preview.isbn13}</span>
                {preview.isbn10 ? ` (ISBN-10: ${preview.isbn10})` : ""}
              </span>
            )}
            {preview.reason && (
              <span className={preview.isValid ? "text-[#64748B]" : "text-[#DC2626]"}>
                {preview.reason}
              </span>
            )}
          </div>
        )}
      </form>

      {onSearchByTitleAuthor && (
        <form
          onSubmit={handleTitleAuthorSubmit}
          className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#065F46]" />
              <p className="text-xs font-semibold text-[#0F172A]">
                Search by Title &amp; Author (AI Auto-Fill All 24 Details)
              </p>
            </div>
            <Badge variant="info" className="text-[11px]">
              No ISBN Required
            </Badge>
          </div>

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-12">
            <div className="md:col-span-4">
              <Input
                ref={titleInputRef}
                value={bookTitle}
                disabled={disabled || searchingTitleAuthor}
                onChange={(e) => setBookTitle(e.target.value)}
                aria-label="Book Title"
                placeholder={
                  disabled
                    ? "Confirm Accession Number above first..."
                    : "Book Title (e.g. Effective Java)"
                }
                className="h-11 bg-white text-sm"
              />
            </div>
            <div className="md:col-span-3">
              <Input
                value={authorName}
                disabled={disabled || searchingTitleAuthor}
                onChange={(e) => setAuthorName(e.target.value)}
                aria-label="Author Name"
                placeholder="Author Name (e.g. Joshua Bloch)"
                className="h-11 bg-white text-sm"
              />
            </div>
            <div className="md:col-span-2">
              <Input
                value={editionOrPublisher}
                disabled={disabled || searchingTitleAuthor}
                onChange={(e) => setEditionOrPublisher(e.target.value)}
                aria-label="Publisher or Edition (Optional)"
                placeholder="Edition / Publisher (opt.)"
                className="h-11 bg-white text-sm"
              />
            </div>
            <div className="md:col-span-3">
              <Button
                type="submit"
                disabled={
                  disabled ||
                  loading ||
                  searchingTitleAuthor ||
                  (!bookTitle.trim() && !authorName.trim())
                }
                className="h-11 w-full bg-[#065F46] text-white hover:bg-[#064E3B]"
              >
                {searchingTitleAuthor ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                <span>
                  {searchingTitleAuthor ? "Researching..." : "Search & AI Fill Details"}
                </span>
              </Button>
            </div>
          </div>

          <p className="text-[11px] text-[#64748B]">
            Searches Local Library DB, Google Books, Open Library, Library of Congress, Internet
            Archive, Google Search &amp; Gemini/OpenAI Web Research to automatically fill Title,
            Authors, ISBN-13, Pages, Edition, Publisher, Year, Place, Subject &amp; Keywords.
          </p>
        </form>
      )}
    </div>
  );
}
