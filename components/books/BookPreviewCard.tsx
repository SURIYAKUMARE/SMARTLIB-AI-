"use client";

import * as React from "react";
import { BookOpen, AlertTriangle, CheckCircle2, HelpCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { ExcelBookEntry, MetadataSource, VerificationStatus } from "@/types";

const SOURCE_LABELS: Record<MetadataSource | "none", string> = {
  local_db: "Local Learning DB",
  isbn_cache: "ISBN Cache",
  excel_import: "Imported Catalogue",
  google_books: "Google Books API",
  open_library: "Open Library API",
  internet_archive: "Internet Archive",
  library_of_congress: "Library of Congress",
  crossref: "Crossref Publishers",
  worldcat: "OCLC WorldCat",
  isbndb: "ISBNdb Catalogue",
  inflibnet_indcat: "INFLIBNET IndCat",
  indian_isbn_agency: "Indian ISBN Agency",
  publisher_site: "Publisher Website",
  university_library: "University Library",
  google_search: "Google Web Search",
  gemini_research: "Gemini Grounded Research",
  openai_research: "OpenAI Web Research",
  ocr: "OCR Photo Scan",
  gemini_vision: "Gemini Vision OCR",
  openai_vision: "OpenAI Vision OCR",
  ocr_merged: "OCR + Vision Merged",
  merged: "Multi-Source Merged",
  manual: "Manual Entry",
  none: "Not Found",
};

export function BookPreviewCard({
  entry,
  coverUrl,
  metadataSource,
  verificationStatus,
  existingCopiesCount = 0,
}: {
  entry: ExcelBookEntry;
  coverUrl: string | null;
  metadataSource: MetadataSource | "none";
  verificationStatus: VerificationStatus;
  existingCopiesCount?: number;
}) {
  const [imgError, setImgError] = React.useState(false);

  React.useEffect(() => {
    setImgError(false);
  }, [coverUrl]);

  const authors = [entry.author1, entry.auth2, entry.auth3].filter(Boolean).join(", ");

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
      <div className="flex flex-col gap-4 sm:flex-row">
        {/* Book Cover or Neutral Placeholder */}
        <div className="flex h-36 w-28 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
          {coverUrl && !imgError ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={coverUrl}
              alt={entry.title || "Book cover"}
              onError={() => setImgError(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex flex-col items-center gap-1.5 px-2 text-center text-slate-400">
              <BookOpen className="h-8 w-8" />
              <span className="text-[10px] font-medium uppercase tracking-wider">
                No Cover
              </span>
            </div>
          )}
        </div>

        {/* Metadata Summary */}
        <div className="flex-1 min-w-0 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="default" className="font-mono">
              Acc #: {entry.accessionNumber || "—"}
            </Badge>
            <Badge variant="info">{SOURCE_LABELS[metadataSource]}</Badge>
            {verificationStatus === "verified" ? (
              <Badge variant="success">
                <CheckCircle2 className="h-3 w-3" />
                Verified
              </Badge>
            ) : verificationStatus === "unmatched" ? (
              <Badge variant="error">
                <AlertTriangle className="h-3 w-3" />
                Unmatched
              </Badge>
            ) : (
              <Badge variant="warning">
                <HelpCircle className="h-3 w-3" />
                Pending Verification
              </Badge>
            )}
            {existingCopiesCount > 0 && (
              <Badge variant="secondary">
                {existingCopiesCount} existing {existingCopiesCount === 1 ? "copy" : "copies"} in
                library
              </Badge>
            )}
          </div>

          <div>
            <h3 className="text-lg font-bold leading-snug text-[#0F172A]">
              {entry.title || "Untitled Book (Verify & Enter Title)"}
            </h3>
            {entry.subTitle && (
              <p className="text-sm text-[#64748B]">{entry.subTitle}</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-3">
            <div>
              <span className="text-[#64748B]">Authors:</span>{" "}
              <span className="font-medium text-[#0F172A]">{authors || "—"}</span>
            </div>
            <div>
              <span className="text-[#64748B]">ISBN-13:</span>{" "}
              <span className="font-mono font-medium text-[#0F172A]">
                {entry.isbn13 || "—"}
              </span>
            </div>
            <div>
              <span className="text-[#64748B]">Publisher:</span>{" "}
              <span className="font-medium text-[#0F172A]">
                {entry.publisherName || "—"}
              </span>
            </div>
            <div>
              <span className="text-[#64748B]">Year:</span>{" "}
              <span className="font-medium tabular-nums text-[#0F172A]">
                {entry.publisherYear || "—"}
              </span>
            </div>
            <div>
              <span className="text-[#64748B]">Edition:</span>{" "}
              <span className="font-medium text-[#0F172A]">{entry.edition || "—"}</span>
            </div>
            <div>
              <span className="text-[#64748B]">Pages:</span>{" "}
              <span className="font-medium tabular-nums text-[#0F172A]">
                {entry.page || "—"}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
