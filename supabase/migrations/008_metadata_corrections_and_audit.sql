-- SmartLib AI Migration 008: Permanent Correction Memory, Extraction Versioning & Extended Book Roles
-- Preserves all existing books, copies, mappings, and settings.

ALTER TABLE public.books
  ADD COLUMN IF NOT EXISTS editors TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS translators TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS series_name TEXT,
  ADD COLUMN IF NOT EXISTS reprint_year TEXT,
  ADD COLUMN IF NOT EXISTS metadata_extraction_version TEXT NOT NULL DEFAULT 'v1.0';

CREATE INDEX IF NOT EXISTS idx_books_extraction_version
  ON public.books (metadata_extraction_version);

CREATE TABLE IF NOT EXISTS public.metadata_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  book_id UUID REFERENCES public.books(id) ON DELETE SET NULL,
  book_copy_id UUID REFERENCES public.book_copies(id) ON DELETE SET NULL,
  isbn_13 TEXT,
  edition TEXT,
  raw_barcode TEXT,
  field_name TEXT NOT NULL,
  previous_value TEXT,
  corrected_value TEXT,
  previous_source TEXT,
  extraction_version TEXT NOT NULL DEFAULT 'v2.0-semantic-pipeline',
  corrected_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_metadata_corrections_isbn_ed
  ON public.metadata_corrections (isbn_13, edition, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_metadata_corrections_barcode
  ON public.metadata_corrections (raw_barcode, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_metadata_corrections_book
  ON public.metadata_corrections (book_id, created_at DESC);

ALTER TABLE public.metadata_corrections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "metadata_corrections_select_staff" ON public.metadata_corrections;
CREATE POLICY "metadata_corrections_select_staff"
  ON public.metadata_corrections FOR SELECT
  USING (public.is_active_staff());

DROP POLICY IF EXISTS "metadata_corrections_insert_staff" ON public.metadata_corrections;
CREATE POLICY "metadata_corrections_insert_staff"
  ON public.metadata_corrections FOR INSERT
  WITH CHECK (public.is_active_staff());

DROP POLICY IF EXISTS "metadata_corrections_delete_admin" ON public.metadata_corrections;
CREATE POLICY "metadata_corrections_delete_admin"
  ON public.metadata_corrections FOR DELETE
  USING (public.current_user_role() = 'administrator');
