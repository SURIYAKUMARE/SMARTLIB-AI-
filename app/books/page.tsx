import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { AllBooksClient } from "@/components/books/AllBooksClient";
import { getOptionalServerSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function AllBooksPage() {
  const session = await getOptionalServerSession();

  return (
    <AuthenticatedPageShell>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">
            All Books — Library Catalogue
          </h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Search, filter, verify, edit, and export physical book copies with server-side
            pagination.
          </p>
        </div>
        <AllBooksClient userRole={session.user?.role ?? "librarian"} />
      </div>
    </AuthenticatedPageShell>
  );
}
