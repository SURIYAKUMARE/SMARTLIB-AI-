"use client";

import * as React from "react";
import { Search, Loader2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { validateBarcode } from "@/services/barcodeValidator";

export function ManualScanner({
  disabled = false,
  loading = false,
  onSubmitBarcode,
}: {
  disabled?: boolean;
  loading?: boolean;
  onSubmitBarcode: (rawBarcode: string) => void;
}) {
  const [value, setValue] = React.useState("");

  const preview = React.useMemo(() => {
    if (!value.trim()) return null;
    return validateBarcode(value);
  }, [value]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!value.trim() || disabled || loading) return;
    onSubmitBarcode(value.trim());
  };

  return (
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
  );
}
