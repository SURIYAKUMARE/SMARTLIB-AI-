import { AuthenticatedPageShell } from "@/components/layout/AuthenticatedPageShell";
import { BookDetailClient } from "@/components/books/BookDetailClient";

export const dynamic = "force-dynamic";

export default async function BookDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <AuthenticatedPageShell>
      <BookDetailClient id={id} />
    </AuthenticatedPageShell>
  );
}
