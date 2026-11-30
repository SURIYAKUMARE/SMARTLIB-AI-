import type { MetadataSource, NormalizedBookMetadata, SourceReference } from "@/types";

export interface ProviderQueryContext {
  isbn13?: string | null;
  isbn10?: string | null;
  rawBarcode?: string;
  title?: string | null;
  author?: string | null;
  publisher?: string | null;
  edition?: string | null;
  year?: string | null;
  targetField?: string;
  signal?: AbortSignal;
}

export interface ProviderAdapterResult {
  provider: MetadataSource;
  label: string;
  status: "found" | "partial_match" | "not_found" | "unavailable" | "api_error" | "skipped";
  metadata: NormalizedBookMetadata | null;
  candidates?: NormalizedBookMetadata[];
  sourceReferences: SourceReference[];
  error?: string;
}

/**
 * Pluggable Book Provider Adapter interface so additional national libraries,
 * university OPACs, ISBN agencies, or commercial bibliographic APIs can register cleanly.
 */
export interface BookProviderAdapter {
  id: MetadataSource;
  label: string;
  billable: boolean;
  isConfigured: () => boolean;
  lookupByIsbn: (ctx: ProviderQueryContext) => Promise<ProviderAdapterResult>;
  searchByFields?: (ctx: ProviderQueryContext) => Promise<ProviderAdapterResult>;
}

const adapterRegistry = new Map<MetadataSource, BookProviderAdapter>();

export function registerBookProviderAdapter(adapter: BookProviderAdapter): void {
  adapterRegistry.set(adapter.id, adapter);
}

export function getRegisteredBookProviderAdapters(): BookProviderAdapter[] {
  return Array.from(adapterRegistry.values());
}

export function getBookProviderAdapter(id: MetadataSource): BookProviderAdapter | undefined {
  return adapterRegistry.get(id);
}
