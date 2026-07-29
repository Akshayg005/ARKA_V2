-- ARKA: repair infinite recursion in the profiles RLS policy.
--
-- Migration 009 added:
--
--   CREATE POLICY "Patients read their caretaker" ON public.profiles
--     FOR SELECT TO authenticated
--     USING (id = (SELECT caretaker_id FROM public.profiles WHERE id = auth.uid()));
--
-- The subquery reads `profiles` from inside a policy *on* `profiles`. Postgres
-- evaluates the policy to answer the subquery, which evaluates the policy
-- again, and fails the whole statement with:
--
--   42P17: infinite recursion detected in policy for relation "profiles"
--
-- The damage was much wider than the feature it was added for. Every
-- authenticated read of `profiles` failed, so the app could never load a
-- profile; and signup failed outright, because the trigger that creates a
-- profile row reads the table as part of assigning a public identifier. Any
-- policy on another table that selects from `profiles` — the people,
-- medication and SOS policies all do — inherited the same fault.
--
-- The fix is the pattern migration 007 already established with
-- public.is_caretaker(): do the lookup inside a SECURITY DEFINER function,
-- which runs as the owner and is therefore not subject to the policy it would
-- otherwise re-enter.

CREATE OR REPLACE FUNCTION public.caretaker_of_current_user()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT caretaker_id FROM public.profiles WHERE id = auth.uid()
$$;

REVOKE ALL ON FUNCTION public.caretaker_of_current_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.caretaker_of_current_user() TO authenticated;

DROP POLICY IF EXISTS "Patients read their caretaker" ON public.profiles;
CREATE POLICY "Patients read their caretaker" ON public.profiles
  FOR SELECT TO authenticated
  USING (id = public.caretaker_of_current_user());
