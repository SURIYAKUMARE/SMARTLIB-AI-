import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { ReportsClient } from "@/components/reports/ReportsClient";

export const dynamic = "force-dynamic";

export default async function ReportsPage() {
  return (
    <AuthenticatedPageShell>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Library Reports</h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Entry metrics, inventory distributions, verified purchase valuations, and Excel report
            exports.
          </p>
        </div>
        <ReportsClient />
      </div>
    </AuthenticatedPageShell>
  );
}
