import type { SupabaseClient } from "@supabase/supabase-js";
import type { MetadataSource, NormalizedBookMetadata } from "@/types";
import {
  METADATA_EXTRACTION_VERSION,
  inspectMetadataAnomalies,
} from "@/lib/metadata/fieldGuards";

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

function isUsableCachedMetadata(
  meta: NormalizedBookMetadata | null | undefined
): meta is NormalizedBookMetadata {
  if (!meta) return false;
  if (meta.extractionVersion !== METADATA_EXTRACTION_VERSION) return false;
  const anomalies = inspectMetadataAnomalies({
    title: meta.title,
    subtitle: meta.subtitle,
    authors: meta.authors,
    publisherName: meta.publisher_name,
    publisherYear: meta.publisher_year,
    reprintYear: meta.reprint_year,
    isbn13: meta.isbn_13,
  });
  if (anomalies.some((i) => i.severity === "error")) return false;
  return true;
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

      const candidate = cachedRow?.normalized_metadata as NormalizedBookMetadata | undefined;
      if (isUsableCachedMetadata(candidate)) {
        return {
          ...candidate,
          metadata_source: "isbn_cache",
        };
      }
    } catch {
      // Fall back safely to memory cache
    }
  }

  const mem = readMemoryIsbnCache(isbn13);
  if (isUsableCachedMetadata(mem)) {
    return { ...mem, metadata_source: "isbn_cache" };
  }
  return null;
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
  const stampedMetadata: NormalizedBookMetadata = {
    ...options.metadata,
    extractionVersion: options.metadata.extractionVersion ?? METADATA_EXTRACTION_VERSION,
  };
  writeMemoryIsbnCache(options.isbn13, stampedMetadata);
  if (!options.supabase) return;

  try {
    await options.supabase.from("isbn_cache").upsert(
      {
        isbn_13: options.isbn13,
        isbn_10: options.isbn10 ?? null,
        normalized_metadata: stampedMetadata,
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
