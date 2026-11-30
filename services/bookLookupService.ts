import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  BookLookupResponse,
  BookRecord,
  MetadataSource,
  NormalizedBookMetadata,
} from "@/types";
import { validateBarcode } from "@/services/barcodeValidator";
import { lookupGoogleBooksByIsbn, searchGoogleBooks } from "@/services/googleBooksService";
import { lookupOpenLibraryByIsbn, searchOpenLibrary } from "@/services/openLibraryService";
import { mergeNormalizedMetadata } from "@/lib/metadata/normalize";

interface MemoryCacheItem {
  expiresAt: number;
  metadata: NormalizedBookMetadata;
}

const memoryIsbnCache = new Map<string, MemoryCacheItem>();
const MEMORY_CACHE_TTL_MS = 15 * 60 * 1000;

function readMemoryCache(isbn13: string): NormalizedBookMetadata | null {
  const hit = memoryIsbnCache.get(isbn13);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    memoryIsbnCache.delete(isbn13);
    return null;
  }
  return hit.metadata;
}

function writeMemoryCache(isbn13: string, metadata: NormalizedBookMetadata): void {
  if (memoryIsbnCache.size >= 500) {
    const oldestKey = memoryIsbnCache.keys().next().value;
    if (oldestKey) memoryIsbnCache.delete(oldestKey);
  }
  memoryIsbnCache.set(isbn13, {
    expiresAt: Date.now() + MEMORY_CACHE_TTL_MS,
    metadata,
  });
}

function mapBookRecordToNormalized(
  book: BookRecord,
  sourceOverride?: MetadataSource
): NormalizedBookMetadata {
  return {
    isbn_13: book.isbn_13,
    isbn_10: book.isbn_10,
    title: book.title,
    subtitle: book.subtitle,
    authors: book.authors ?? [],
    page_count: book.page_count,
    edition: book.edition,
    volume: book.volume,
    publisher_name: book.publisher_name,
    publisher_year: book.publisher_year,
    publisher_place: book.publisher_place,
    subjects: book.subjects ?? [],
    keywords: book.keywords ?? [],
    description: book.description,
    language: book.language,
    cover_url: book.cover_url,
    metadata_source: sourceOverride ?? book.metadata_source,
    field_sources: book.field_sources ?? {},
    conflicts: [],
  };
}

/**
 * Centralized server-side book lookup service following strict priority:
 * 1. Existing local database records (`books` / `barcode_mappings`)
 * 2. Cached ISBN metadata (`isbn_cache`)
 * 3. Imported library records (in `books` with `metadata_source = 'excel_import'`)
 * 4. Google Books API
 * 5. Open Library API
 * 6. Manual entry fallback (`found: false`)
 */
export async function lookupBookByBarcode(
  rawBarcode: string,
  options: {
    hintedFormat?: string | null;
    supabase?: SupabaseClient | null;
    skipExternal?: boolean;
  } = {}
): Promise<BookLookupResponse> {
  const validation = validateBarcode(rawBarcode, options.hintedFormat);
  const warnings: string[] = [];

  if (!validation.isValid) {
    return {
      found: false,
      barcode: rawBarcode.trim(),
      detectedFormat: validation.format,
      isIsbn: false,
      isbn13: null,
      isbn10: null,
      source: "none",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: null,
      warnings: validation.reason ? [validation.reason] : [],
      error: validation.reason ?? "Invalid barcode",
    };
  }

  const supabase = options.supabase ?? null;

  // Non-ISBN barcode: search barcode_mappings in local DB only
  if (!validation.isIsbn || !validation.isbn13) {
    if (validation.reason) warnings.push(validation.reason);

    if (supabase) {
      const { data: mapping } = await supabase
        .from("barcode_mappings")
        .select("book_id, book:books(*)")
        .eq("raw_barcode", validation.normalizedBarcode)
        .maybeSingle();

      const mappedBook = (mapping as unknown as { book?: BookRecord | null } | null)?.book;
      if (mappedBook) {
        const { count } = await supabase
          .from("book_copies")
          .select("id", { count: "exact", head: true })
          .eq("book_id", mappedBook.id);

        return {
          found: true,
          barcode: validation.normalizedBarcode,
          detectedFormat: validation.format,
          isIsbn: false,
          isbn13: mappedBook.isbn_13,
          isbn10: mappedBook.isbn_10,
          source: "local_db",
          matchedBookId: mappedBook.id,
          existingCopiesCount: count ?? 0,
          metadata: mapBookRecordToNormalized(mappedBook, "local_db"),
          warnings,
        };
      }
    }

    return {
      found: false,
      barcode: validation.normalizedBarcode,
      detectedFormat: validation.format,
      isIsbn: false,
      isbn13: null,
      isbn10: null,
      source: "none",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: null,
      warnings,
    };
  }

  const isbn13 = validation.isbn13;
  const isbn10 = validation.isbn10;

  // Step 1 & 3: Local database (`books`, including verified & imported records)
  if (supabase) {
    const query = supabase.from("books").select("*");
    const { data: localBook } = isbn10
      ? await query.or(`isbn_13.eq.${isbn13},isbn_10.eq.${isbn10}`).limit(1).maybeSingle()
      : await query.eq("isbn_13", isbn13).limit(1).maybeSingle();

    if (localBook) {
      const typedBook = localBook as BookRecord;
      const { count } = await supabase
        .from("book_copies")
        .select("id", { count: "exact", head: true })
        .eq("book_id", typedBook.id);

      const resolvedSource: MetadataSource =
        typedBook.metadata_source === "excel_import" ? "excel_import" : "local_db";

      return {
        found: true,
        barcode: validation.rawBarcode,
        detectedFormat: validation.format,
        isIsbn: true,
        isbn13,
        isbn10,
        source: resolvedSource,
        matchedBookId: typedBook.id,
        existingCopiesCount: count ?? 0,
        metadata: mapBookRecordToNormalized(typedBook, resolvedSource),
        warnings,
      };
    }

    // Step 2: Cached ISBN metadata (`isbn_cache`)
    const { data: cachedRow } = await supabase
      .from("isbn_cache")
      .select("normalized_metadata, source, expires_at")
      .eq("isbn_13", isbn13)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();

    if (cachedRow?.normalized_metadata) {
      const cachedMeta = cachedRow.normalized_metadata as NormalizedBookMetadata;
      return {
        found: true,
        barcode: validation.rawBarcode,
        detectedFormat: validation.format,
        isIsbn: true,
        isbn13,
        isbn10,
        source: "isbn_cache",
        matchedBookId: null,
        existingCopiesCount: 0,
        metadata: {
          ...cachedMeta,
          metadata_source: "isbn_cache",
        },
        warnings,
      };
    }
  }

  const memCached = readMemoryCache(isbn13);
  if (memCached) {
    return {
      found: true,
      barcode: validation.rawBarcode,
      detectedFormat: validation.format,
      isIsbn: true,
      isbn13,
      isbn10,
      source: "isbn_cache",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: {
        ...memCached,
        metadata_source: "isbn_cache",
      },
      warnings,
    };
  }

  if (options.skipExternal) {
    return {
      found: false,
      barcode: validation.rawBarcode,
      detectedFormat: validation.format,
      isIsbn: true,
      isbn13,
      isbn10,
      source: "none",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: null,
      warnings,
    };
  }

  // Step 4 & 5: Google Books API + Open Library API (concurrent edition-verified lookup)
  const [googleResult, openLibResult] = await Promise.all([
    lookupGoogleBooksByIsbn(isbn13, isbn10),
    lookupOpenLibraryByIsbn(isbn13, isbn10),
  ]);

  if (googleResult.error) warnings.push(googleResult.error);
  if (openLibResult.error) warnings.push(openLibResult.error);

  const googleMeta = googleResult.found ? googleResult.metadata : null;
  const openLibMeta = openLibResult.found ? openLibResult.metadata : null;

  let finalMeta: NormalizedBookMetadata | null = null;
  let finalSource: MetadataSource | "none" = "none";

  if (googleMeta && openLibMeta) {
    finalMeta = mergeNormalizedMetadata(googleMeta, openLibMeta);
    finalSource = "merged";
  } else if (googleMeta) {
    finalMeta = googleMeta;
    finalSource = "google_books";
  } else if (openLibMeta) {
    finalMeta = openLibMeta;
    finalSource = "open_library";
  }

  if (!finalMeta || finalSource === "none") {
    return {
      found: false,
      barcode: validation.rawBarcode,
      detectedFormat: validation.format,
      isIsbn: true,
      isbn13,
      isbn10,
      source: "none",
      matchedBookId: null,
      existingCopiesCount: 0,
      metadata: null,
      warnings,
    };
  }

  writeMemoryCache(isbn13, finalMeta);

  if (supabase) {
    await supabase.from("isbn_cache").upsert(
      {
        isbn_13: isbn13,
        isbn_10: isbn10,
        normalized_metadata: finalMeta,
        raw_google_books: googleResult.rawPayload ?? null,
        raw_open_library: openLibResult.rawPayload ?? null,
        source: finalSource,
        fetched_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      },
      { onConflict: "isbn_13" }
    );
  }

  return {
    found: true,
    barcode: validation.rawBarcode,
    detectedFormat: validation.format,
    isIsbn: true,
    isbn13,
    isbn10,
    source: finalSource,
    matchedBookId: null,
    existingCopiesCount: 0,
    metadata: finalMeta,
    warnings,
  };
}

/**
 * Searches local catalogue, Google Books, and Open Library by Title or Author
 * when an ISBN is unavailable or not found.
 */
export async function searchBooksByText(
  query: string,
  searchType: "title" | "author" | "general" = "general",
  supabase?: SupabaseClient | null
): Promise<{
  localResults: Array<NormalizedBookMetadata & { bookId: string }>;
  externalResults: NormalizedBookMetadata[];
  warnings: string[];
}> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { localResults: [], externalResults: [], warnings: [] };
  }

  const warnings: string[] = [];
  const localResults: Array<NormalizedBookMetadata & { bookId: string }> = [];

  if (supabase) {
    let dbQuery = supabase.from("books").select("*").limit(10);
    if (searchType === "title") {
      dbQuery = dbQuery.ilike("title", `%${trimmed}%`);
    } else if (searchType === "author") {
      dbQuery = dbQuery.contains("authors", [trimmed]);
    } else {
      dbQuery = dbQuery.or(`title.ilike.%${trimmed}%,publisher_name.ilike.%${trimmed}%`);
    }

    const { data } = await dbQuery;
    for (const row of (data ?? []) as BookRecord[]) {
      localResults.push({
        ...mapBookRecordToNormalized(row, "local_db"),
        bookId: row.id,
      });
    }
  }

  const [googleSearch, openLibSearch] = await Promise.all([
    searchGoogleBooks(trimmed, searchType),
    searchOpenLibrary(trimmed, searchType),
  ]);

  if (googleSearch.error) warnings.push(googleSearch.error);
  if (openLibSearch.error) warnings.push(openLibSearch.error);

  const seenKeys = new Set<string>();
  const externalResults: NormalizedBookMetadata[] = [];

  for (const item of [...googleSearch.results, ...openLibSearch.results]) {
    const dedupeKey =
      item.isbn_13 ?? `${item.title.toLowerCase()}::${item.authors[0]?.toLowerCase() ?? ""}`;
    if (!seenKeys.has(dedupeKey)) {
      seenKeys.add(dedupeKey);
      externalResults.push(item);
    }
  }

  return { localResults, externalResults, warnings };
}
