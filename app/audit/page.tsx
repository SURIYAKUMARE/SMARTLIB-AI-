import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { MetadataAuditClient } from "@/components/admin/MetadataAuditClient";

export const dynamic = "force-dynamic";

export default async function MetadataAuditPage() {
  return (
    <AuthenticatedPageShell requiredRoles={["administrator"]}>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">
            Metadata Audit &amp; Cleanup
          </h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Administrator-only diagnostic scanner to detect misplaced titles/authors, duplicate
            authors, invalid ISBNs, and legacy AI extractions, and review side-by-side corrections
            before approval.
          </p>
        </div>
        <MetadataAuditClient />
      </div>
    </AuthenticatedPageShell>
  );
}
