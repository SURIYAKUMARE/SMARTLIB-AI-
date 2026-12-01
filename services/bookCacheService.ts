import type { SupabaseClient } from "@supabase/supabase-js";
import type { MetadataSource, NormalizedBookMetadata } from "@/types";

interface MemoryCacheItem {
  expiresAt: number;
  metadata: NormalizedBookMetadata;
}

const memoryIsbnCache = new Map<string, MemoryCacheItem>();
const MEMORY_CACHE_TTL_MS = 15 * 60 * 1000;

export function readMemoryIsbnCache(isbn13: string): NormalizedBookMetadata | null {
  const hit = memoryIsbnCache.get(isbn13);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    memoryIsbnCache.delete(isbn13);
    return null;
  }
  return hit.metadata;
}

export function writeMemoryIsbnCache(isbn13: string, metadata: NormalizedBookMetadata): void {
  if (memoryIsbnCache.size >= 500) {
    const oldestKey = memoryIsbnCache.keys().next().value;
    if (oldestKey) memoryIsbnCache.delete(oldestKey);
  }
  memoryIsbnCache.set(isbn13, {
    expiresAt: Date.now() + MEMORY_CACHE_TTL_MS,
    metadata,
  });
}

export function clearMemoryIsbnCache(isbn13?: string): void {
  if (isbn13) {
    memoryIsbnCache.delete(isbn13);
  } else {
    memoryIsbnCache.clear();
  }
}

export async function readCachedBookMetadata(
  isbn13: string,
  supabase?: SupabaseClient | null
): Promise<NormalizedBookMetadata | null> {
  if (supabase) {
    try {
      const { data: cachedRow } = await supabase
        .from("isbn_cache")
        .select("normalized_metadata, source, expires_at")
        .eq("isbn_13", isbn13)
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();

      if (cachedRow?.normalized_metadata) {
        return {
          ...(cachedRow.normalized_metadata as NormalizedBookMetadata),
          metadata_source: "isbn_cache",
        };
      }
    } catch {
      // Fall back safely to memory cache
    }
  }

  const mem = readMemoryIsbnCache(isbn13);
  return mem ? { ...mem, metadata_source: "isbn_cache" } : null;
}

export async function writeCachedBookMetadata(options: {
  isbn13: string;
  isbn10?: string | null;
  metadata: NormalizedBookMetadata;
  source: MetadataSource;
  rawGoogleBooks?: unknown;
  rawOpenLibrary?: unknown;
  supabase?: SupabaseClient | null;
}): Promise<void> {
  writeMemoryIsbnCache(options.isbn13, options.metadata);
  if (!options.supabase) return;

  try {
    await options.supabase.from("isbn_cache").upsert(
      {
        isbn_13: options.isbn13,
        isbn_10: options.isbn10 ?? null,
        normalized_metadata: options.metadata,
        raw_google_books: options.rawGoogleBooks ?? null,
        raw_open_library: options.rawOpenLibrary ?? null,
        source: options.source,
        fetched_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      { onConflict: "isbn_13" }
    );
  } catch {
    // Non-blocking cache persistence
  }
}
