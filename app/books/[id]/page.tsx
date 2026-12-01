import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { BookDetailClient } from "@/components/books/BookDetailClient";
import { getOptionalServerSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function BookDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getOptionalServerSession();
  return (
    <AuthenticatedPageShell>
      <BookDetailClient id={id} userRole={session.user.role} />
    </AuthenticatedPageShell>
  );
}
