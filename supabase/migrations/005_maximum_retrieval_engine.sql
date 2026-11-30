-- SmartLib AI — Maximum Book Information Retrieval Engine Upgrade
-- Adds WorldCat / ISBNdb / Official Publisher / University Library sources
-- and stores per-field Not Applicable state cleanly alongside verified metadata.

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

ALTER TABLE public.books
  ADD COLUMN IF NOT EXISTS not_applicable_fields TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.book_copies
  ADD COLUMN IF NOT EXISTS not_applicable_fields TEXT[] NOT NULL DEFAULT '{}';
