import type { SupabaseClient } from "@supabase/supabase-js";
import { clearMemoryIsbnCache } from "@/services/bookLookupService";

export interface DeleteBookCopiesResult {
  deletedCount: number;
  deletedIds: string[];
  deletedAccessions: string[];
  orphanedBooksRemoved: number;
}

/**
 * Deletes any parent `books` rows in `candidateBookIds` that no longer have any
 * referencing rows in `book_copies`. Runs as two bulk queries instead of N+1 loops.
 */
export async function cleanupOrphanedBooks(
  supabase: SupabaseClient,
  candidateBookIds: string[]
): Promise<number> {
  const uniqueBookIds = Array.from(new Set(candidateBookIds.filter(Boolean)));
  if (uniqueBookIds.length === 0) return 0;

  const { data: remainingCopies, error: checkErr } = await supabase
    .from("book_copies")
    .select("book_id")
    .in("book_id", uniqueBookIds);

  if (checkErr) return 0;

  const stillReferenced = new Set(
    ((remainingCopies ?? []) as Array<{ book_id?: string | null }>)
      .map((r) => r.book_id)
      .filter((id): id is string => Boolean(id))
  );

  const orphanedIds = uniqueBookIds.filter((id) => !stillReferenced.has(id));
  if (orphanedIds.length === 0) return 0;

  const { error: delBooksErr } = await supabase
    .from("books")
    .delete()
    .in("id", orphanedIds);

  if (delBooksErr) return 0;
  return orphanedIds.length;
}

/**
 * Permanently deletes selected physical `book_copies` by ID, cleans up newly orphaned
 * bibliographic parent rows, clears in-memory ISBN cache, and records an audit event.
 */
export async function deleteBookCopiesByIds(
  supabase: SupabaseClient,
  userId: string | null,
  ids: string[]
): Promise<{ error?: string; result?: DeleteBookCopiesResult }> {
  const uniqueIds = Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return {
      result: {
        deletedCount: 0,
        deletedIds: [],
        deletedAccessions: [],
        orphanedBooksRemoved: 0,
      },
    };
  }

  const { data: existingRows, error: fetchErr } = await supabase
    .from("book_copies")
    .select("id, accession_number, book_id")
    .in("id", uniqueIds);

  if (fetchErr) {
    return { error: fetchErr.message };
  }

  const rows = (existingRows ?? []) as Array<{
    id: string;
    accession_number: string;
    book_id: string | null;
  }>;
  if (rows.length === 0) {
    return {
      result: {
        deletedCount: 0,
        deletedIds: [],
        deletedAccessions: [],
        orphanedBooksRemoved: 0,
      },
    };
  }

  const foundIds = rows.map((r) => r.id);
  const { error: deleteErr } = await supabase
    .from("book_copies")
    .delete()
    .in("id", foundIds);

  if (deleteErr) {
    return { error: deleteErr.message };
  }

  const orphanedBooksRemoved = await cleanupOrphanedBooks(
    supabase,
    rows.map((r) => r.book_id).filter((id): id is string => Boolean(id))
  );

  clearMemoryIsbnCache();

  const accessions = rows.map((r) => r.accession_number);
  await supabase.from("audit_logs").insert({
    actor_id: userId,
    action: foundIds.length === 1 ? "delete_book_copy" : "bulk_delete_book_copies",
    entity_type: "book_copy",
    entity_id: foundIds.length === 1 ? foundIds[0] : "batch",
    details: {
      deleted_count: foundIds.length,
      accession_numbers: accessions.slice(0, 100),
      orphaned_books_removed: orphanedBooksRemoved,
    },
  });

  return {
    result: {
      deletedCount: foundIds.length,
      deletedIds: foundIds,
      deletedAccessions: accessions,
      orphanedBooksRemoved,
    },
  };
}

/**
 * Clears all physical `book_copies` and bibliographic `books` records across the catalogue.
 * Optionally clears `isbn_cache` and `scan_history` when explicitly requested and permitted.
 */
export async function deleteAllBookCopies(
  supabase: SupabaseClient,
  userId: string | null,
  options?: { clearIsbnCache?: boolean; clearScanHistory?: boolean }
): Promise<{
  error?: string;
  deletedCopiesCount?: number;
  deletedBooksCount?: number;
}> {
  const { count: copiesCount, error: countErr } = await supabase
    .from("book_copies")
    .select("id", { count: "exact", head: true });

  if (countErr) {
    return { error: countErr.message };
  }

  const { error: delCopiesErr } = await supabase
    .from("book_copies")
    .delete()
    .not("id", "is", null);

  if (delCopiesErr) {
    return { error: delCopiesErr.message };
  }

  const { count: booksCount } = await supabase
    .from("books")
    .select("id", { count: "exact", head: true });

  await supabase.from("books").delete().not("id", "is", null);

  clearMemoryIsbnCache();

  if (options?.clearIsbnCache) {
    await supabase.from("isbn_cache").delete().not("isbn_13", "is", null);
  }
  if (options?.clearScanHistory) {
    await supabase.from("scan_history").delete().not("id", "is", null);
  }

  await supabase.from("audit_logs").insert({
    actor_id: userId,
    action: "delete_all_book_copies",
    entity_type: "book_copy",
    entity_id: "all",
    details: {
      deleted_copies_count: copiesCount ?? 0,
      deleted_books_count: booksCount ?? 0,
      cleared_isbn_cache: Boolean(options?.clearIsbnCache),
      cleared_scan_history: Boolean(options?.clearScanHistory),
    },
  });

  return {
    deletedCopiesCount: copiesCount ?? 0,
    deletedBooksCount: booksCount ?? 0,
  };
}
