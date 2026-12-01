-- SmartLib AI — Durable Discovery Jobs & Extended Indian/Global Catalogue Sources
-- Preserves all existing books, copies, mappings, and settings.

ALTER TABLE public.books
  DROP CONSTRAINT IF EXISTS books_metadata_source_check;

ALTER TABLE public.books
  ADD CONSTRAINT books_metadata_source_check
  CHECK (metadata_source IN (
    'local_db',
    'isbn_cache',
    'excel_import',
    'google_books',
    'open_library',
    'internet_archive',
    'library_of_congress',
    'crossref',
    'worldcat',
    'isbndb',
    'inflibnet_indcat',
    'indian_isbn_agency',
    'publisher_site',
    'university_library',
    'google_search',
    'gemini_research',
    'openai_research',
    'ocr',
    'gemini_vision',
    'openai_vision',
    'ocr_merged',
    'merged',
    'manual'
  ));

CREATE TABLE IF NOT EXISTS public.discovery_jobs (
  discovery_id TEXT PRIMARY KEY,
  accession_number TEXT,
  raw_barcode TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'needs_photos', 'cancelled', 'failed')),
  operating_mode TEXT NOT NULL DEFAULT 'free' CHECK (operating_mode IN ('free', 'advanced_ai')),
  stages JSONB NOT NULL DEFAULT '[]'::jsonb,
  result JSONB,
  error_message TEXT,
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_discovery_jobs_updated
  ON public.discovery_jobs (updated_at DESC);

ALTER TABLE public.discovery_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "discovery_jobs_select_staff" ON public.discovery_jobs;
CREATE POLICY "discovery_jobs_select_staff"
  ON public.discovery_jobs FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "discovery_jobs_upsert_staff" ON public.discovery_jobs;
CREATE POLICY "discovery_jobs_insert_staff"
  ON public.discovery_jobs FOR INSERT
  WITH CHECK (true);

DROP POLICY IF EXISTS "discovery_jobs_update_staff" ON public.discovery_jobs;
CREATE POLICY "discovery_jobs_update_staff"
  ON public.discovery_jobs FOR UPDATE
  USING (true)
  WITH CHECK (true);
