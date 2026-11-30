import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { SettingsClient } from "@/components/settings/SettingsClient";
import { getOptionalServerSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const session = await getOptionalServerSession();

  return (
    <AuthenticatedPageShell>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Settings</h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Configure scanner suffix behavior, library identity, departments, locations, and
            Excel defaults.
          </p>
        </div>
        <SettingsClient userRole={session.user?.role ?? "librarian"} />
      </div>
    </AuthenticatedPageShell>
  );
}
