import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { DashboardClient } from "@/components/dashboard/DashboardClient";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  return (
    <AuthenticatedPageShell>
      <DashboardClient />
    </AuthenticatedPageShell>
  );
}
