-- SmartLib AI Migration 007: Allow administrator/workstation cleanup of Scan History & ISBN Cache

DROP POLICY IF EXISTS "scan_history_delete_admin" ON public.scan_history;
CREATE POLICY "scan_history_delete_admin" ON public.scan_history
  FOR DELETE USING (public.current_user_role() = 'administrator');

DROP POLICY IF EXISTS "isbn_cache_delete_admin" ON public.isbn_cache;
CREATE POLICY "isbn_cache_delete_admin" ON public.isbn_cache
  FOR DELETE USING (public.current_user_role() = 'administrator');
