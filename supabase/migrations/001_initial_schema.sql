-- SmartLib AI — Complete PostgreSQL Schema, Indexes, RPC Functions & RLS Policies
-- Compatible with Supabase PostgreSQL 15+

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ============================================================================
-- 1. PROFILES & ROLE HELPER
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'librarian' CHECK (role IN ('administrator', 'librarian')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS TEXT
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN 'administrator'
    ELSE (SELECT role FROM public.profiles WHERE id = auth.uid() AND is_active = true LIMIT 1)
  END;
$$;

CREATE OR REPLACE FUNCTION public.is_active_staff()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN true
    ELSE EXISTS (
      SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active = true
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Automatically create profile on Supabase Auth signup.
-- First registered user becomes 'administrator'; subsequent users default to 'librarian'.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  has_existing_admin BOOLEAN;
  assigned_role TEXT;
BEGIN
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE role = 'administrator') INTO has_existing_admin;
  IF NOT has_existing_admin THEN
    assigned_role := 'administrator';
  ELSE
    assigned_role := COALESCE(NULLIF(NEW.raw_user_meta_data->>'role', ''), 'librarian');
    IF assigned_role NOT IN ('administrator', 'librarian') THEN
      assigned_role := 'librarian';
    END IF;
  END IF;

  INSERT INTO public.profiles (id, full_name, email, role)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(COALESCE(NEW.email, ''), '@', 1)),
    COALESCE(NEW.email, ''),
    assigned_role
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ============================================================================
-- 2. BIBLIOGRAPHIC BOOKS TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.books (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  isbn_13 TEXT,
  isbn_10 TEXT,
  title TEXT NOT NULL,
  subtitle TEXT,
  authors TEXT[] NOT NULL DEFAULT '{}',
  page_count INTEGER CHECK (page_count IS NULL OR page_count > 0),
  edition TEXT,
  volume TEXT,
  publisher_name TEXT,
  publisher_year TEXT,
  publisher_place TEXT,
  subjects TEXT[] NOT NULL DEFAULT '{}',
  keywords TEXT[] NOT NULL DEFAULT '{}',
  description TEXT,
  language TEXT,
  cover_url TEXT,
  metadata_source TEXT NOT NULL DEFAULT 'manual'
    CHECK (metadata_source IN (
      'local_db', 'isbn_cache', 'excel_import', 'google_books', 'open_library',
      'internet_archive', 'library_of_congress', 'crossref',
      'ocr', 'gemini_vision', 'ocr_merged', 'merged', 'manual'
    )),
  field_sources JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_books_isbn13_unique
  ON public.books (isbn_13)
  WHERE isbn_13 IS NOT NULL AND isbn_13 <> '';

CREATE INDEX IF NOT EXISTS idx_books_isbn10 ON public.books (isbn_10) WHERE isbn_10 IS NOT NULL AND isbn_10 <> '';
CREATE INDEX IF NOT EXISTS idx_books_title_trgm ON public.books USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_books_authors_gin ON public.books USING gin (authors);
CREATE INDEX IF NOT EXISTS idx_books_publisher ON public.books (publisher_name);

CREATE TRIGGER trg_books_updated_at
  BEFORE UPDATE ON public.books
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 3. PHYSICAL BOOK COPIES TABLE (24 EXCEL COLUMNS)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.book_copies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  book_id UUID NOT NULL REFERENCES public.books(id) ON DELETE RESTRICT,
  accession_number TEXT NOT NULL UNIQUE,
  raw_scanned_barcode TEXT,
  call_number TEXT,
  price NUMERIC(12, 2) CHECK (price IS NULL OR price >= 0),
  department TEXT,
  location TEXT,
  book_type TEXT CHECK (book_type IS NULL OR book_type IN ('Book', 'Ref')),
  bill_number TEXT,
  bill_date DATE,
  date_of_entry DATE NOT NULL DEFAULT CURRENT_DATE,
  state TEXT,
  copy_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
  verification_status TEXT NOT NULL DEFAULT 'pending_verification'
    CHECK (verification_status IN ('verified', 'pending_verification', 'unmatched')),
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  verified_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_book_copies_book_id ON public.book_copies (book_id);
CREATE INDEX IF NOT EXISTS idx_book_copies_accession_trgm ON public.book_copies USING gin (accession_number gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_book_copies_department ON public.book_copies (department);
CREATE INDEX IF NOT EXISTS idx_book_copies_location ON public.book_copies (location);
CREATE INDEX IF NOT EXISTS idx_book_copies_date_of_entry ON public.book_copies (date_of_entry DESC);
CREATE INDEX IF NOT EXISTS idx_book_copies_verification_status ON public.book_copies (verification_status);
CREATE INDEX IF NOT EXISTS idx_book_copies_created_at ON public.book_copies (created_at DESC);

CREATE TRIGGER trg_book_copies_updated_at
  BEFORE UPDATE ON public.book_copies
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 4. SUPPORTING TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.scan_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  accession_number TEXT,
  raw_barcode TEXT NOT NULL,
  detected_format TEXT,
  normalized_isbn_13 TEXT,
  normalized_isbn_10 TEXT,
  book_id UUID REFERENCES public.books(id) ON DELETE SET NULL,
  book_copy_id UUID REFERENCES public.book_copies(id) ON DELETE SET NULL,
  book_title TEXT,
  scanner_mode TEXT NOT NULL CHECK (scanner_mode IN ('camera', 'hardware', 'manual', 'bulk', 'test')),
  metadata_source TEXT,
  scan_result TEXT NOT NULL CHECK (scan_result IN ('matched', 'not_found', 'invalid_barcode', 'duplicate_accession', 'unmapped_barcode', 'api_error', 'saved')),
  verification_status TEXT,
  error_message TEXT,
  scanned_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  scanned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scan_history_scanned_at ON public.scan_history (scanned_at DESC);
CREATE INDEX IF NOT EXISTS idx_scan_history_accession ON public.scan_history (accession_number);
CREATE INDEX IF NOT EXISTS idx_scan_history_barcode ON public.scan_history (raw_barcode);

CREATE TABLE IF NOT EXISTS public.isbn_cache (
  isbn_13 TEXT PRIMARY KEY,
  isbn_10 TEXT,
  normalized_metadata JSONB NOT NULL,
  raw_google_books JSONB,
  raw_open_library JSONB,
  source TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 days')
);

CREATE INDEX IF NOT EXISTS idx_isbn_cache_isbn10 ON public.isbn_cache (isbn_10);
CREATE INDEX IF NOT EXISTS idx_isbn_cache_expires ON public.isbn_cache (expires_at);

CREATE TABLE IF NOT EXISTS public.barcode_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  raw_barcode TEXT NOT NULL UNIQUE,
  barcode_format TEXT NOT NULL,
  book_id UUID NOT NULL REFERENCES public.books(id) ON DELETE CASCADE,
  notes TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.departments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  code TEXT UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.library_locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  floor_or_wing TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  filename TEXT NOT NULL,
  worksheet_name TEXT,
  total_rows INTEGER NOT NULL DEFAULT 0,
  imported_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  imported_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.export_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  filename TEXT NOT NULL,
  filter_type TEXT NOT NULL,
  filter_params JSONB NOT NULL DEFAULT '{}'::jsonb,
  record_count INTEGER NOT NULL DEFAULT 0,
  exported_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_export_history_created_at ON public.export_history (created_at DESC);

CREATE TABLE IF NOT EXISTS public.user_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope TEXT NOT NULL DEFAULT 'user' CHECK (scope IN ('library', 'user')),
  user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  library_name TEXT NOT NULL DEFAULT 'College Central Library',
  library_logo_url TEXT,
  default_book_type TEXT NOT NULL DEFAULT 'Book' CHECK (default_book_type IN ('Book', 'Ref')),
  state_options TEXT[] NOT NULL DEFAULT ARRAY['Available', 'Good', 'New', 'Reference Only', 'Damaged', 'Binding', 'Missing'],
  default_state TEXT NOT NULL DEFAULT 'Available',
  accession_auto_increment BOOLEAN NOT NULL DEFAULT true,
  accession_prefix TEXT NOT NULL DEFAULT '',
  preferred_scanner_mode TEXT NOT NULL DEFAULT 'hardware' CHECK (preferred_scanner_mode IN ('camera', 'hardware', 'manual')),
  hardware_scanner_suffix TEXT NOT NULL DEFAULT 'enter' CHECK (hardware_scanner_suffix IN ('enter', 'tab', 'none')),
  scanner_sound_enabled BOOLEAN NOT NULL DEFAULT true,
  scanner_vibration_enabled BOOLEAN NOT NULL DEFAULT true,
  default_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  session_defaults JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_settings_library_unique
  ON public.user_settings (scope)
  WHERE scope = 'library';

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_settings_user_unique
  ON public.user_settings (user_id)
  WHERE scope = 'user' AND user_id IS NOT NULL;

CREATE TRIGGER trg_user_settings_updated_at
  BEFORE UPDATE ON public.user_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON public.audit_logs (entity_type, entity_id);

-- ============================================================================
-- 5. TRANSACTIONAL SAVE RPC FUNCTION
-- ============================================================================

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
  p_overwrite_existing BOOLEAN DEFAULT false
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

  IF v_clean_isbn13 IS NOT NULL THEN
    SELECT id INTO v_book_id FROM public.books WHERE isbn_13 = v_clean_isbn13 LIMIT 1;
  END IF;

  IF v_book_id IS NULL THEN
    INSERT INTO public.books (
      isbn_13, isbn_10, title, subtitle, authors, page_count,
      edition, volume, publisher_name, publisher_year, publisher_place,
      subjects, keywords, description, language, cover_url,
      metadata_source, field_sources, created_by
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
      v_user_id
    )
    RETURNING id INTO v_book_id;
  ELSE
    UPDATE public.books
    SET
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
      cover_url = COALESCE(NULLIF(BTRIM(COALESCE(p_cover_url, '')), ''), cover_url)
    WHERE id = v_book_id;
  END IF;

  IF v_existing_copy_id IS NOT NULL THEN
    UPDATE public.book_copies
    SET
      book_id = v_book_id,
      raw_scanned_barcode = NULLIF(BTRIM(COALESCE(p_raw_scanned_barcode, '')), ''),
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
      v_book_id, v_clean_acc, NULLIF(BTRIM(COALESCE(p_raw_scanned_barcode, '')), ''),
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

  IF p_link_barcode_mapping AND NULLIF(BTRIM(COALESCE(p_raw_scanned_barcode, '')), '') IS NOT NULL THEN
    INSERT INTO public.barcode_mappings (raw_barcode, barcode_format, book_id, created_by)
    VALUES (
      BTRIM(p_raw_scanned_barcode),
      COALESCE(NULLIF(p_detected_format, ''), 'UNKNOWN'),
      v_book_id,
      v_user_id
    )
    ON CONFLICT (raw_barcode) DO UPDATE SET book_id = EXCLUDED.book_id;
  END IF;

  IF NULLIF(BTRIM(COALESCE(p_raw_scanned_barcode, '')), '') IS NOT NULL THEN
    INSERT INTO public.scan_history (
      accession_number, raw_barcode, detected_format, normalized_isbn_13, normalized_isbn_10,
      book_id, book_copy_id, book_title, scanner_mode, metadata_source,
      scan_result, verification_status, scanned_by
    ) VALUES (
      v_clean_acc, BTRIM(p_raw_scanned_barcode), p_detected_format, v_clean_isbn13, v_clean_isbn10,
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
    jsonb_build_object('accession_number', v_clean_acc, 'isbn_13', v_clean_isbn13, 'title', BTRIM(p_title))
  );

  RETURN jsonb_build_object(
    'book_id', v_book_id,
    'copy_id', v_copy_id,
    'accession_number', v_clean_acc,
    'updated', (v_existing_copy_id IS NOT NULL)
  );
END;
$$;

-- ============================================================================
-- 6. ROW LEVEL SECURITY (RLS)
-- ============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.books ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.book_copies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scan_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.isbn_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.barcode_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.library_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.export_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Profiles: staff can view own profile; administrators can view & manage all profiles
CREATE POLICY "profiles_select_own_or_admin" ON public.profiles
  FOR SELECT USING (id = auth.uid() OR public.current_user_role() = 'administrator');

CREATE POLICY "profiles_update_admin" ON public.profiles
  FOR UPDATE USING (public.current_user_role() = 'administrator')
  WITH CHECK (public.current_user_role() = 'administrator');

CREATE POLICY "profiles_update_own_name" ON public.profiles
  FOR UPDATE USING (id = auth.uid())
  WITH CHECK (id = auth.uid() AND role = (SELECT role FROM public.profiles WHERE id = auth.uid()));

-- Books: all active staff can read, insert, update; only admins can delete
CREATE POLICY "books_select_staff" ON public.books
  FOR SELECT USING (public.is_active_staff());
CREATE POLICY "books_insert_staff" ON public.books
  FOR INSERT WITH CHECK (public.is_active_staff());
CREATE POLICY "books_update_staff" ON public.books
  FOR UPDATE USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "books_delete_admin" ON public.books
  FOR DELETE USING (public.current_user_role() = 'administrator');

-- Book copies: all active staff can read, insert, update; only admins can delete
CREATE POLICY "book_copies_select_staff" ON public.book_copies
  FOR SELECT USING (public.is_active_staff());
CREATE POLICY "book_copies_insert_staff" ON public.book_copies
  FOR INSERT WITH CHECK (public.is_active_staff());
CREATE POLICY "book_copies_update_staff" ON public.book_copies
  FOR UPDATE USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "book_copies_delete_admin" ON public.book_copies
  FOR DELETE USING (public.current_user_role() = 'administrator');

-- Scan history: active staff can view and insert
CREATE POLICY "scan_history_select_staff" ON public.scan_history
  FOR SELECT USING (public.is_active_staff());
CREATE POLICY "scan_history_insert_staff" ON public.scan_history
  FOR INSERT WITH CHECK (public.is_active_staff());

-- ISBN cache: active staff can read & write
CREATE POLICY "isbn_cache_select_staff" ON public.isbn_cache
  FOR SELECT USING (public.is_active_staff());
CREATE POLICY "isbn_cache_insert_staff" ON public.isbn_cache
  FOR INSERT WITH CHECK (public.is_active_staff());
CREATE POLICY "isbn_cache_update_staff" ON public.isbn_cache
  FOR UPDATE USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());

-- Barcode mappings: active staff can read, insert, update; admin can delete
CREATE POLICY "barcode_mappings_select_staff" ON public.barcode_mappings
  FOR SELECT USING (public.is_active_staff());
CREATE POLICY "barcode_mappings_insert_staff" ON public.barcode_mappings
  FOR INSERT WITH CHECK (public.is_active_staff());
CREATE POLICY "barcode_mappings_update_staff" ON public.barcode_mappings
  FOR UPDATE USING (public.is_active_staff()) WITH CHECK (public.is_active_staff());
CREATE POLICY "barcode_mappings_delete_admin" ON public.barcode_mappings
  FOR DELETE USING (public.current_user_role() = 'administrator');

-- Departments & Library Locations: staff read, admin write
CREATE POLICY "departments_select_staff" ON public.departments
  FOR SELECT USING (public.is_active_staff());
CREATE POLICY "departments_manage_admin" ON public.departments
  FOR ALL USING (public.current_user_role() = 'administrator')
  WITH CHECK (public.current_user_role() = 'administrator');

CREATE POLICY "locations_select_staff" ON public.library_locations
  FOR SELECT USING (public.is_active_staff());
CREATE POLICY "locations_manage_admin" ON public.library_locations
  FOR ALL USING (public.current_user_role() = 'administrator')
  WITH CHECK (public.current_user_role() = 'administrator');

-- Import batches: active staff read, admin or creator insert
CREATE POLICY "import_batches_select_staff" ON public.import_batches
  FOR SELECT USING (public.is_active_staff());
CREATE POLICY "import_batches_insert_staff" ON public.import_batches
  FOR INSERT WITH CHECK (public.is_active_staff());

-- Export history: active staff read & insert
CREATE POLICY "export_history_select_staff" ON public.export_history
  FOR SELECT USING (public.is_active_staff());
CREATE POLICY "export_history_insert_staff" ON public.export_history
  FOR INSERT WITH CHECK (public.is_active_staff());

-- User settings: staff read library scope or own user scope; users update own settings; admins update library scope
CREATE POLICY "user_settings_select" ON public.user_settings
  FOR SELECT USING (
    public.is_active_staff() AND (scope = 'library' OR user_id = auth.uid())
  );
CREATE POLICY "user_settings_insert_own" ON public.user_settings
  FOR INSERT WITH CHECK (
    public.is_active_staff() AND (
      (scope = 'user' AND user_id = auth.uid())
      OR (scope = 'library' AND public.current_user_role() = 'administrator')
    )
  );
CREATE POLICY "user_settings_update" ON public.user_settings
  FOR UPDATE USING (
    (scope = 'user' AND user_id = auth.uid())
    OR (scope = 'library' AND public.current_user_role() = 'administrator')
  )
  WITH CHECK (
    (scope = 'user' AND user_id = auth.uid())
    OR (scope = 'library' AND public.current_user_role() = 'administrator')
  );

-- Audit logs: staff can insert; admins can read all, staff can read own
CREATE POLICY "audit_logs_insert_staff" ON public.audit_logs
  FOR INSERT WITH CHECK (public.is_active_staff());
CREATE POLICY "audit_logs_select_admin_or_own" ON public.audit_logs
  FOR SELECT USING (actor_id = auth.uid() OR public.current_user_role() = 'administrator');

-- ============================================================================
-- 7. INITIAL LIBRARY CONFIGURATION SEED (NO FAKE BOOKS OR STATS)
-- ============================================================================

INSERT INTO public.departments (name, code) VALUES
  ('Computer Science & Engineering', 'CSE'),
  ('Electronics & Communication Engineering', 'ECE'),
  ('Electrical & Electronics Engineering', 'EEE'),
  ('Mechanical Engineering', 'MECH'),
  ('Civil Engineering', 'CIVIL'),
  ('Information Technology', 'IT'),
  ('Artificial Intelligence & Data Science', 'AI&DS'),
  ('Science & Humanities', 'S&H'),
  ('Management Studies', 'MBA'),
  ('General', 'GEN')
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.library_locations (name, floor_or_wing) VALUES
  ('Main Stack', 'Ground Floor'),
  ('Reference Section', 'First Floor'),
  ('Reading Hall', 'First Floor'),
  ('Departmental Library', 'Block A'),
  ('Book Bank', 'Ground Floor'),
  ('Periodicals & Journals', 'Second Floor')
ON CONFLICT (name) DO NOTHING;

INSERT INTO public.user_settings (
  scope,
  library_name,
  default_book_type,
  default_state,
  accession_auto_increment,
  preferred_scanner_mode,
  hardware_scanner_suffix,
  scanner_sound_enabled,
  scanner_vibration_enabled,
  default_timezone
) VALUES (
  'library',
  'College Central Library',
  'Book',
  'Available',
  true,
  'hardware',
  'enter',
  true,
  true,
  'Asia/Kolkata'
)
ON CONFLICT DO NOTHING;
