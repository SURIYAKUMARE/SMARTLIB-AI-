import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { BulkEntryPageClient } from "@/components/books/BulkEntryPageClient";

export const dynamic = "force-dynamic";

export default async function BulkEntryPage() {
  return (
    <AuthenticatedPageShell>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">
            High-Speed Bulk Book Entry
          </h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Configure reusable session defaults once and catalog stacks of physical books with
            auto-incrementing Accession Numbers.
          </p>
        </div>
        <BulkEntryPageClient />
      </div>
    </AuthenticatedPageShell>
  );
}
