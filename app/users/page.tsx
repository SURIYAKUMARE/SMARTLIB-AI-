import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { UsersClient } from "@/components/users/UsersClient";
import { getOptionalServerSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const session = await getOptionalServerSession();

  return (
    <AuthenticatedPageShell requiredRoles={["administrator"]}>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">User Management</h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Manage library staff roles (Administrator / Librarian) and account access.
          </p>
        </div>
        <UsersClient currentUserId={session.user?.id ?? ""} />
      </div>
    </AuthenticatedPageShell>
  );
}
