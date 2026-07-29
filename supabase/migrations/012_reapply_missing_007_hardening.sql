-- ARKA: restore the parts of migration 007 that were never applied.
--
-- Evidence: public.is_caretaker() does not exist, and the live policies on
-- profiles are 001/005 versions — granted to {public} and missing the
-- is_caretaker() guard that 007 adds. 007 therefore never ran against this
-- database. Two things broke as a result.
--
-- 1. SIGNUP WAS DEAD.
--    001 defines handle_new_user() as SECURITY DEFINER but without pinning a
--    search_path, so it resolves `profiles` using the *caller's* path. GoTrue
--    inserts as supabase_auth_admin, whose path does not include public, so
--    the trigger cannot see the table and the whole auth.users insert is
--    rolled back — surfacing only as "Database error saving new user".
--
-- 2. UNASSIGNED PATIENTS WERE READABLE BY ANY SIGNED-IN USER.
--    "Caretakers view unassigned patients" without the is_caretaker() guard
--    is not a caretaker policy at all: it lets any authenticated account read
--    every unassigned patient's row, emergency contact included. Verified
--    against the live database — one patient could read two others.
--
-- This file re-applies only those pieces. It deliberately does NOT touch
-- protect_profile_privileges (009 supersedes 007's version with public_id and
-- care_relationship checks) or "Patients read their caretaker" (011 fixes the
-- recursion 009 introduced). Re-running 007 wholesale would revert both.


-- ============================================================
-- 1. The caretaker predicate
-- ============================================================
-- SECURITY DEFINER so the lookup is not itself subject to the policies it is
-- used by — the same reason 011 needed caretaker_of_current_user().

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


-- ============================================================
-- 2. Repair the signup trigger
-- ============================================================
-- SET search_path is the whole point: without it this function is at the mercy
-- of whatever path the caller happens to have.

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


-- ============================================================
-- 3. Close the unassigned-patient read
-- ============================================================
-- Scoped TO authenticated as well as guarded: the previous versions were
-- granted to {public}, which includes the anonymous role.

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
