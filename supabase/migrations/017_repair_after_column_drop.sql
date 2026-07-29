-- Migration 017: repair the functions left broken by migration 015
--
-- 015 dropped profiles.caretaker_id, care_relationship, care_started_at and
-- care_notes. Postgres refuses to drop a column a *policy* depends on — which
-- is why 015 had to rewrite sixteen policies first — but it does not track the
-- same dependency for the *bodies* of SQL and PL/pgSQL functions. Those are
-- only parsed when they run.
--
-- So the drops succeeded and quietly left two functions referencing a column
-- that no longer exists:
--
--   caretaker_of_current_user()   read by the "Patients read their caretaker"
--                                 policy on profiles. Postgres evaluates every
--                                 applicable policy on a SELECT, so this one
--                                 broken policy made *every* read of profiles
--                                 fail with 42703 — including a user reading
--                                 their own row. That is the "We could not load
--                                 your account details" screen: the session was
--                                 valid, the profile fetch was not.
--
--   protect_profile_privileges()  a BEFORE UPDATE trigger on profiles guarding
--                                 role/identifier changes. Same failure, on
--                                 every profile update.
--
-- Safe to run more than once.

-- ---------------------------------------------------------------------------
-- 1. "Patients read their caretaker"
--
-- A patient may now have several caretakers, so a function returning one uuid
-- no longer models the relationship. The policy is re-expressed directly
-- against care_relationships via the existing helper, and the single-value
-- function is retired.
--
-- Reads as: "this row is a caretaker of me."
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Patients read their caretaker" ON public.profiles;
CREATE POLICY "Patients read their caretaker" ON public.profiles
  FOR SELECT TO authenticated
  USING (public.is_caretaker_of(auth.uid(), id));

-- Dropped only after the policy above no longer references it.
DROP FUNCTION IF EXISTS public.caretaker_of_current_user();

-- ---------------------------------------------------------------------------
-- 2. The profile-privilege trigger
--
-- Still guards the two things a profile owner must not be able to change about
-- themselves: their role, and their public ARKA identifier. Escalating role
-- would turn a patient into a caretaker with access to other people's records;
-- changing public_id would let someone impersonate another user's ARKA ID.
--
-- The caretaker_id and care_relationship checks are gone because the columns
-- are gone. Assignment now lives in care_relationships, which has its own RLS —
-- a patient cannot write a row there for themselves.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_profile_privileges()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() = OLD.id
     AND (NEW.role      IS DISTINCT FROM OLD.role
       OR NEW.public_id IS DISTINCT FROM OLD.public_id) THEN
    RAISE EXCEPTION 'role and identifier cannot be changed by the profile owner';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_profile_privileges ON public.profiles;
CREATE TRIGGER protect_profile_privileges
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privileges();

-- ---------------------------------------------------------------------------
-- 3. Confirm nothing else is left broken
--
-- Scans every function body in the public schema for the dropped column names
-- and raises if any survive, so this cannot pass while a third one is lurking.
-- care_relationships.caretaker_id is a real column and is excluded.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  offender TEXT;
BEGIN
  SELECT string_agg(p.proname, ', ')
    INTO offender
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.prosrc ~ '\m(care_relationship|care_started_at|care_notes)\M'
     AND p.proname NOT IN ('is_caretaker_of', 'has_any_caretaker');

  IF offender IS NOT NULL THEN
    RAISE EXCEPTION 'functions still reference dropped profile columns: %', offender;
  END IF;
END;
$$;
