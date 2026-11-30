-- SmartLib AI — Direct Workstation Access Migration (No Login Gate)
-- Run this if 001_initial_schema.sql was already applied earlier.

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
