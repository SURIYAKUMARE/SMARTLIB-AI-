-- SmartLib AI — Intelligent Multi-Source Book Discovery Engine Upgrade
-- Adds Google Search / Gemini Research / OpenAI Research / OpenAI Vision sources,
-- per-field provenance tracking, Free vs Advanced AI mode governance, and provider usage logs.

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
  ADD COLUMN IF NOT EXISTS field_provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS source_urls JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS discovery_method TEXT;

ALTER TABLE public.barcode_mappings
  ADD COLUMN IF NOT EXISTS verified_isbn TEXT,
  ADD COLUMN IF NOT EXISTS discovery_method TEXT,
  ADD COLUMN IF NOT EXISTS source_references JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.user_settings
  ADD COLUMN IF NOT EXISTS ai_mode TEXT NOT NULL DEFAULT 'free' CHECK (ai_mode IN ('free', 'advanced_ai')),
  ADD COLUMN IF NOT EXISTS advanced_ai_approved BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS daily_paid_request_limit INTEGER NOT NULL DEFAULT 50;

CREATE TABLE IF NOT EXISTS public.provider_usage_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('free', 'advanced_ai')),
  operation TEXT NOT NULL,
  query_summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  billable BOOLEAN NOT NULL DEFAULT false,
  response_time_ms INTEGER,
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_provider_usage_provider_date
  ON public.provider_usage_logs (provider, created_at DESC);

ALTER TABLE public.provider_usage_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "provider_usage_select_staff" ON public.provider_usage_logs;
CREATE POLICY "provider_usage_select_staff"
  ON public.provider_usage_logs FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "provider_usage_insert_staff" ON public.provider_usage_logs;
CREATE POLICY "provider_usage_insert_staff"
  ON public.provider_usage_logs FOR INSERT
  WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.save_book_copy_transaction(
  p_accession_number TEXT,
  p_isbn_13 TEXT,
  p_isbn_10 TEXT,
  p_title TEXT,
  p_subtitle TEXT,
  p_authors TEXT[],
  p_page_count INTEGER,
  p_edition TEXT,
  p_volume TEXT,
  p_publisher_name TEXT,
  p_publisher_year TEXT,
  p_publisher_place TEXT,
  p_subjects TEXT[],
  p_keywords TEXT[],
  p_description TEXT,
  p_language TEXT,
  p_cover_url TEXT,
  p_metadata_source TEXT,
  p_field_sources JSONB,
  p_raw_scanned_barcode TEXT,
  p_detected_format TEXT,
  p_scanner_mode TEXT,
  p_call_number TEXT,
  p_price NUMERIC,
  p_department TEXT,
  p_location TEXT,
  p_book_type TEXT,
  p_bill_number TEXT,
  p_bill_date DATE,
  p_date_of_entry DATE,
  p_state TEXT,
  p_copy_overrides JSONB,
  p_verification_status TEXT,
  p_link_barcode_mapping BOOLEAN DEFAULT false,
  p_overwrite_existing BOOLEAN DEFAULT false,
  p_field_provenance JSONB DEFAULT '{}'::jsonb,
  p_source_references JSONB DEFAULT '[]'::jsonb,
  p_discovery_method TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_book_id UUID;
  v_copy_id UUID;
  v_existing_copy_id UUID;
  v_clean_isbn13 TEXT := NULLIF(BTRIM(COALESCE(p_isbn_13, '')), '');
  v_clean_isbn10 TEXT := NULLIF(BTRIM(COALESCE(p_isbn_10, '')), '');
  v_clean_acc TEXT := BTRIM(p_accession_number);
  v_clean_raw_barcode TEXT := NULLIF(BTRIM(COALESCE(p_raw_scanned_barcode, '')), '');
  v_verified_at TIMESTAMPTZ := CASE WHEN p_verification_status = 'verified' THEN NOW() ELSE NULL END;
  v_verified_by UUID := CASE WHEN p_verification_status = 'verified' THEN v_user_id ELSE NULL END;
BEGIN
  IF NOT public.is_active_staff() THEN
    RAISE EXCEPTION 'Unauthorized: active library staff account required';
  END IF;

  IF v_clean_acc IS NULL OR v_clean_acc = '' THEN
    RAISE EXCEPTION 'Accession Number is required';
  END IF;

  SELECT id INTO v_existing_copy_id
  FROM public.book_copies
  WHERE accession_number = v_clean_acc
  LIMIT 1;

  IF v_existing_copy_id IS NOT NULL AND NOT p_overwrite_existing THEN
    RAISE EXCEPTION 'DUPLICATE_ACCESSION:%', v_clean_acc;
  END IF;

  IF v_clean_raw_barcode IS NOT NULL THEN
    SELECT book_id INTO v_book_id
    FROM public.barcode_mappings
    WHERE raw_barcode = v_clean_raw_barcode
    LIMIT 1;
  END IF;

  IF v_book_id IS NULL AND v_clean_isbn13 IS NOT NULL THEN
    SELECT id INTO v_book_id FROM public.books WHERE isbn_13 = v_clean_isbn13 LIMIT 1;
  END IF;

  IF v_book_id IS NULL THEN
    INSERT INTO public.books (
      isbn_13, isbn_10, title, subtitle, authors, page_count,
      edition, volume, publisher_name, publisher_year, publisher_place,
      subjects, keywords, description, language, cover_url,
      metadata_source, field_sources, field_provenance, source_urls, discovery_method, created_by
    ) VALUES (
      v_clean_isbn13, v_clean_isbn10, BTRIM(p_title), NULLIF(BTRIM(COALESCE(p_subtitle, '')), ''),
      COALESCE(p_authors, '{}'), p_page_count,
      NULLIF(BTRIM(COALESCE(p_edition, '')), ''), NULLIF(BTRIM(COALESCE(p_volume, '')), ''),
      NULLIF(BTRIM(COALESCE(p_publisher_name, '')), ''), NULLIF(BTRIM(COALESCE(p_publisher_year, '')), ''),
      NULLIF(BTRIM(COALESCE(p_publisher_place, '')), ''),
      COALESCE(p_subjects, '{}'), COALESCE(p_keywords, '{}'),
      NULLIF(BTRIM(COALESCE(p_description, '')), ''), NULLIF(BTRIM(COALESCE(p_language, '')), ''),
      NULLIF(BTRIM(COALESCE(p_cover_url, '')), ''),
      COALESCE(NULLIF(p_metadata_source, ''), 'manual'),
      COALESCE(p_field_sources, '{}'::jsonb),
      COALESCE(p_field_provenance, '{}'::jsonb),
      COALESCE(p_source_references, '[]'::jsonb),
      p_discovery_method,
      v_user_id
    )
    RETURNING id INTO v_book_id;
  ELSE
    UPDATE public.books
    SET
      isbn_13 = COALESCE(isbn_13, v_clean_isbn13),
      isbn_10 = COALESCE(isbn_10, v_clean_isbn10),
      title = COALESCE(NULLIF(BTRIM(p_title), ''), title),
      subtitle = COALESCE(NULLIF(BTRIM(COALESCE(p_subtitle, '')), ''), subtitle),
      authors = CASE WHEN COALESCE(array_length(p_authors, 1), 0) > 0 THEN p_authors ELSE authors END,
      page_count = COALESCE(p_page_count, page_count),
      edition = COALESCE(NULLIF(BTRIM(COALESCE(p_edition, '')), ''), edition),
      volume = COALESCE(NULLIF(BTRIM(COALESCE(p_volume, '')), ''), volume),
      publisher_name = COALESCE(NULLIF(BTRIM(COALESCE(p_publisher_name, '')), ''), publisher_name),
      publisher_year = COALESCE(NULLIF(BTRIM(COALESCE(p_publisher_year, '')), ''), publisher_year),
      publisher_place = COALESCE(NULLIF(BTRIM(COALESCE(p_publisher_place, '')), ''), publisher_place),
      subjects = CASE WHEN COALESCE(array_length(p_subjects, 1), 0) > 0 THEN p_subjects ELSE subjects END,
      keywords = CASE WHEN COALESCE(array_length(p_keywords, 1), 0) > 0 THEN p_keywords ELSE keywords END,
      cover_url = COALESCE(NULLIF(BTRIM(COALESCE(p_cover_url, '')), ''), cover_url),
      field_sources = COALESCE(field_sources, '{}'::jsonb) || COALESCE(p_field_sources, '{}'::jsonb),
      field_provenance = COALESCE(field_provenance, '{}'::jsonb) || COALESCE(p_field_provenance, '{}'::jsonb),
      source_urls = CASE
        WHEN COALESCE(jsonb_array_length(p_source_references), 0) > 0 THEN p_source_references
        ELSE source_urls
      END,
      discovery_method = COALESCE(p_discovery_method, discovery_method)
    WHERE id = v_book_id;
  END IF;

  IF v_existing_copy_id IS NOT NULL THEN
    UPDATE public.book_copies
    SET
      book_id = v_book_id,
      raw_scanned_barcode = v_clean_raw_barcode,
      call_number = NULLIF(BTRIM(COALESCE(p_call_number, '')), ''),
      price = p_price,
      department = NULLIF(BTRIM(COALESCE(p_department, '')), ''),
      location = NULLIF(BTRIM(COALESCE(p_location, '')), ''),
      book_type = NULLIF(BTRIM(COALESCE(p_book_type, '')), ''),
      bill_number = NULLIF(BTRIM(COALESCE(p_bill_number, '')), ''),
      bill_date = p_bill_date,
      date_of_entry = COALESCE(p_date_of_entry, CURRENT_DATE),
      state = NULLIF(BTRIM(COALESCE(p_state, '')), ''),
      copy_overrides = COALESCE(p_copy_overrides, '{}'::jsonb),
      verification_status = COALESCE(NULLIF(p_verification_status, ''), 'pending_verification'),
      verified_by = COALESCE(verified_by, v_verified_by),
      verified_at = COALESCE(verified_at, v_verified_at)
    WHERE id = v_existing_copy_id
    RETURNING id INTO v_copy_id;
  ELSE
    INSERT INTO public.book_copies (
      book_id, accession_number, raw_scanned_barcode, call_number, price,
      department, location, book_type, bill_number, bill_date, date_of_entry,
      state, copy_overrides, verification_status, created_by, verified_by, verified_at
    ) VALUES (
      v_book_id, v_clean_acc, v_clean_raw_barcode,
      NULLIF(BTRIM(COALESCE(p_call_number, '')), ''), p_price,
      NULLIF(BTRIM(COALESCE(p_department, '')), ''), NULLIF(BTRIM(COALESCE(p_location, '')), ''),
      NULLIF(BTRIM(COALESCE(p_book_type, '')), ''), NULLIF(BTRIM(COALESCE(p_bill_number, '')), ''),
      p_bill_date, COALESCE(p_date_of_entry, CURRENT_DATE),
      NULLIF(BTRIM(COALESCE(p_state, '')), ''), COALESCE(p_copy_overrides, '{}'::jsonb),
      COALESCE(NULLIF(p_verification_status, ''), 'pending_verification'),
      v_user_id, v_verified_by, v_verified_at
    )
    RETURNING id INTO v_copy_id;
  END IF;

  IF v_clean_raw_barcode IS NOT NULL AND (p_link_barcode_mapping OR p_verification_status = 'verified') THEN
    INSERT INTO public.barcode_mappings (
      raw_barcode, barcode_format, book_id, verified_isbn, discovery_method, source_references, created_by
    )
    VALUES (
      v_clean_raw_barcode,
      COALESCE(NULLIF(p_detected_format, ''), 'UNKNOWN'),
      v_book_id,
      v_clean_isbn13,
      p_discovery_method,
      COALESCE(p_source_references, '[]'::jsonb),
      v_user_id
    )
    ON CONFLICT (raw_barcode) DO UPDATE
    SET
      book_id = EXCLUDED.book_id,
      verified_isbn = COALESCE(EXCLUDED.verified_isbn, barcode_mappings.verified_isbn),
      discovery_method = COALESCE(EXCLUDED.discovery_method, barcode_mappings.discovery_method),
      source_references = CASE
        WHEN COALESCE(jsonb_array_length(EXCLUDED.source_references), 0) > 0 THEN EXCLUDED.source_references
        ELSE barcode_mappings.source_references
      END;
  END IF;

  IF v_clean_raw_barcode IS NOT NULL THEN
    INSERT INTO public.scan_history (
      accession_number, raw_barcode, detected_format, normalized_isbn_13, normalized_isbn_10,
      book_id, book_copy_id, book_title, scanner_mode, metadata_source,
      scan_result, verification_status, scanned_by
    ) VALUES (
      v_clean_acc, v_clean_raw_barcode, p_detected_format, v_clean_isbn13, v_clean_isbn10,
      v_book_id, v_copy_id, BTRIM(p_title), COALESCE(NULLIF(p_scanner_mode, ''), 'manual'),
      COALESCE(NULLIF(p_metadata_source, ''), 'manual'),
      'saved', COALESCE(NULLIF(p_verification_status, ''), 'pending_verification'), v_user_id
    );
  END IF;

  INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, details)
  VALUES (
    v_user_id,
    CASE WHEN v_existing_copy_id IS NOT NULL THEN 'update_book_copy' ELSE 'create_book_copy' END,
    'book_copy',
    v_copy_id::text,
    jsonb_build_object(
      'accession_number', v_clean_acc,
      'isbn_13', v_clean_isbn13,
      'title', BTRIM(p_title),
      'discovery_method', p_discovery_method
    )
  );

  RETURN jsonb_build_object(
    'book_id', v_book_id,
    'copy_id', v_copy_id,
    'accession_number', v_clean_acc,
    'updated', (v_existing_copy_id IS NOT NULL)
  );
END;
$$;
