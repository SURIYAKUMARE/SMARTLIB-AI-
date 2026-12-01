import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { ScanHistoryClient } from "@/components/history/ScanHistoryClient";
import { getOptionalServerSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function ScanHistoryPage() {
  const session = await getOptionalServerSession();

  return (
    <AuthenticatedPageShell>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Scan History</h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Audit trail of every barcode scan attempt, ISBN match, and failed lookup across all
            staff workstations.
          </p>
        </div>
        <ScanHistoryClient userRole={session.user.role} />
      </div>
    </AuthenticatedPageShell>
  );
}
