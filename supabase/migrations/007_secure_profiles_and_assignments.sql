-- ARKA: secure profile creation and patient assignment.
-- Apply after the existing migrations.

CREATE OR REPLACE FUNCTION public.is_caretaker()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid() AND role = 'caretaker'
  );
$$;

REVOKE ALL ON FUNCTION public.is_caretaker() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_caretaker() TO authenticated;

-- Client-controlled auth metadata must never decide a profile's role.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, role)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(TRIM(NEW.raw_user_meta_data->>'full_name'), ''), 'New ARKA user'),
    'patient'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- An end user may edit their own contact details but cannot self-promote or
-- assign themselves/others to a caretaker relationship.
CREATE OR REPLACE FUNCTION public.protect_profile_privileges()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() = OLD.id
     AND (NEW.role IS DISTINCT FROM OLD.role
       OR NEW.caretaker_id IS DISTINCT FROM OLD.caretaker_id) THEN
    RAISE EXCEPTION 'role and caretaker assignment cannot be changed by the profile owner';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_profile_privileges ON public.profiles;
CREATE TRIGGER protect_profile_privileges
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privileges();

DROP POLICY IF EXISTS "Caretakers read assigned patients" ON public.profiles;
CREATE POLICY "Caretakers read assigned patients" ON public.profiles
  FOR SELECT TO authenticated
  USING (caretaker_id = auth.uid() AND public.is_caretaker());

DROP POLICY IF EXISTS "Caretakers view unassigned patients" ON public.profiles;
CREATE POLICY "Caretakers view unassigned patients" ON public.profiles
  FOR SELECT TO authenticated
  USING (role = 'patient' AND caretaker_id IS NULL AND public.is_caretaker());

DROP POLICY IF EXISTS "Caretakers claim unassigned patients" ON public.profiles;
CREATE POLICY "Caretakers claim unassigned patients" ON public.profiles
  FOR UPDATE TO authenticated
  USING (role = 'patient' AND caretaker_id IS NULL AND public.is_caretaker())
  WITH CHECK (caretaker_id = auth.uid() AND public.is_caretaker());
