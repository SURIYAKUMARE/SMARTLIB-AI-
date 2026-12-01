"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Loader2, History, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { BookPreviewCard } from "@/components/books/BookPreviewCard";
import { BookDetailsForm } from "@/components/books/BookDetailsForm";
import { useSettings } from "@/hooks/useSettings";
import { useToast } from "@/components/ui/toast";
import type { BookCopyRecord, ExcelBookEntry, UserRole, VerificationStatus } from "@/types";

interface AuditEntry {
  id: string;
  action: string;
  details: Record<string, unknown>;
  created_at: string;
  actor?: { full_name?: string; email?: string } | null;
}

export function BookDetailClient({
  id,
  userRole = "administrator",
}: {
  id: string;
  userRole?: UserRole;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const { settings } = useSettings();

  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [copy, setCopy] = React.useState<BookCopyRecord | null>(null);
  const [entry, setEntry] = React.useState<ExcelBookEntry | null>(null);
  const [verificationStatus, setVerificationStatus] =
    React.useState<VerificationStatus>("pending_verification");
  const [history, setHistory] = React.useState<AuditEntry[]>([]);

  React.useEffect(() => {
    let active = true;
    fetch(`/api/books/${id}`, { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        if (active) {
          setCopy(body.copy as BookCopyRecord);
          setEntry(body.excelEntry as ExcelBookEntry);
          setVerificationStatus(
            (body.copy as BookCopyRecord).verification_status
          );
          setHistory((body.history ?? []) as AuditEntry[]);
        }
      })
      .catch((err) => {
        toast({
          title: "Record Unavailable",
          description: err instanceof Error ? err.message : "Could not load book.",
          variant: "error",
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [id, toast]);

  const handleSave = async () => {
    if (!entry) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/books/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry, verificationStatus }),
      });
      const body = await res.json();
      if (!res.ok) {
        toast({
          title: "Update Failed",
          description: body.error ?? `HTTP ${res.status}`,
          variant: "error",
        });
        return;
      }
      toast({
        title: "Book Copy Updated",
        description: `Saved changes to Accession #${entry.accessionNumber}.`,
        variant: "success",
      });
      router.refresh();
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteBook = async () => {
    setDeleting(true);
    try {
      const res = await fetch(`/api/books/${id}`, { method: "DELETE" });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast({
          title: "Delete Failed",
          description: body.error ?? `HTTP ${res.status}`,
          variant: "error",
        });
        return;
      }
      toast({
        title: "Book Deleted",
        description: `Accession #${entry?.accessionNumber ?? ""} removed permanently.`,
        variant: "success",
      });
      setDeleteConfirmOpen(false);
      router.push("/books");
      router.refresh();
    } finally {
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-6 text-sm text-[#64748B]">
        <Loader2 className="h-4 w-4 animate-spin text-[#065F46]" />
        <span>Loading book record...</span>
      </div>
    );
  }

  if (!copy || !entry) {
    return (
      <Card>
        <CardContent className="p-6 text-sm">
          <p className="font-semibold text-[#DC2626]">Book copy record not found.</p>
          <Button asChild variant="outline" size="sm" className="mt-3">
            <Link href="/books">Back to Catalogue</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href="/books">
            <ArrowLeft className="h-4 w-4" />
            <span>Back to All Books</span>
          </Link>
        </Button>
        {userRole === "administrator" && (
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => setDeleteConfirmOpen(true)}
          >
            <Trash2 className="h-4 w-4" />
            <span>Delete Book</span>
          </Button>
        )}
      </div>

      <BookPreviewCard
        entry={entry}
        coverUrl={copy.book?.cover_url ?? null}
        metadataSource={copy.book?.metadata_source ?? "manual"}
        verificationStatus={verificationStatus}
      />

      <BookDetailsForm
        entry={entry}
        onChange={(field, val) => setEntry((prev) => (prev ? { ...prev, [field]: val } : prev))}
        fieldSources={copy.book?.field_sources ?? {}}
        extraAuthors={(copy.book?.authors ?? []).slice(3)}
        editors={copy.book?.editors ?? []}
        translators={copy.book?.translators ?? []}
        seriesName={copy.book?.series_name ?? null}
        reprintYear={copy.book?.reprint_year ?? null}
        settings={settings}
        verificationStatus={verificationStatus}
        onVerificationStatusChange={setVerificationStatus}
        saving={saving}
        showScanNext={false}
        saveLabel="Save Changes"
        onSave={() => void handleSave()}
        onCancel={() => router.push("/books")}
      />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <History className="h-4 w-4 text-[#065F46]" />
            <span>Record Audit History</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {history.length === 0 ? (
            <p className="text-xs text-[#64748B]">No audit events recorded.</p>
          ) : (
            <ul className="space-y-2 text-xs">
              {history.map((h) => (
                <li
                  key={h.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2"
                >
                  <span className="font-medium text-[#0F172A]">
                    {h.action} — {h.actor?.full_name || h.actor?.email || "Staff"}
                  </span>
                  <span className="font-mono text-[#64748B]">
                    {new Date(h.created_at).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={deleteConfirmOpen}
        onOpenChange={(o) => !o && !deleting && setDeleteConfirmOpen(false)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm Book Deletion</DialogTitle>
            <DialogDescription>
              Are you sure you want to permanently delete Accession{" "}
              <strong className="font-mono text-[#0F172A]">{entry.accessionNumber}</strong> (
              {entry.title})?
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setDeleteConfirmOpen(false)}
              disabled={deleting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void handleDeleteBook()}
              disabled={deleting}
            >
              {deleting && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>Delete Book</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
