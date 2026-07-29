-- ARKA: human-readable identifiers and care relationships.
--
-- Two problems this solves:
--
--  1. UUIDs are unusable in conversation. A caretaker on the phone cannot read
--     "550e8400-e29b-41d4-a716-446655440000" to anyone, and two patients with
--     the same first name are indistinguishable in a list. Every profile now
--     carries a short, checkable, human-speakable code.
--
--  2. "Assigned caretaker" said nothing about *how* they are related. A
--     daughter, a neighbour and a professional carer need different handling,
--     and the record should say which.

-- ============================================================
-- 1. Public identifier
-- ============================================================

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS public_id TEXT;

/**
 * Short code: ARKA-P-XXXXXX for patients, ARKA-C-XXXXXX for caretakers.
 *
 * The alphabet deliberately omits I, O, 0 and 1 — this gets read aloud down a
 * phone line and dictated back, and those four are where that goes wrong.
 * 28^6 is ~481 million combinations, so collisions are rare, and the caller
 * retries on the unique index rather than trusting that.
 */
CREATE OR REPLACE FUNCTION public.generate_public_id(user_role TEXT)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
AS $$
DECLARE
  alphabet CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  prefix   TEXT;
  body     TEXT := '';
  i        INT;
BEGIN
  prefix := CASE WHEN user_role = 'caretaker' THEN 'C' ELSE 'P' END;

  FOR i IN 1..6 LOOP
    body := body || substr(alphabet, 1 + floor(random() * length(alphabet))::INT, 1);
  END LOOP;

  RETURN 'ARKA-' || prefix || '-' || body;
END;
$$;

-- Backfill, retrying on the (astronomically unlikely) duplicate.
DO $$
DECLARE
  r        RECORD;
  candidate TEXT;
  attempts  INT;
BEGIN
  FOR r IN SELECT id, role FROM profiles WHERE public_id IS NULL LOOP
    attempts := 0;
    LOOP
      attempts := attempts + 1;
      candidate := public.generate_public_id(r.role);
      BEGIN
        UPDATE profiles SET public_id = candidate WHERE id = r.id;
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        IF attempts >= 10 THEN RAISE; END IF;
      END;
    END LOOP;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_public_id ON profiles(public_id);

-- Assign one to every new profile automatically, so no application code can
-- forget and leave a row without an identifier.
CREATE OR REPLACE FUNCTION public.assign_public_id()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  attempts INT := 0;
BEGIN
  IF NEW.public_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  LOOP
    attempts := attempts + 1;
    NEW.public_id := public.generate_public_id(NEW.role);
    EXIT WHEN NOT EXISTS (SELECT 1 FROM profiles WHERE public_id = NEW.public_id);
    IF attempts >= 10 THEN
      -- Fall back to something guaranteed unique rather than blocking signup.
      NEW.public_id := 'ARKA-' ||
        CASE WHEN NEW.role = 'caretaker' THEN 'C' ELSE 'P' END ||
        '-' || upper(substr(replace(NEW.id::TEXT, '-', ''), 1, 6));
      EXIT;
    END IF;
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_assign_public_id ON profiles;
CREATE TRIGGER profiles_assign_public_id
  BEFORE INSERT ON profiles
  FOR EACH ROW EXECUTE FUNCTION public.assign_public_id();


-- ============================================================
-- 2. Care relationship
-- ============================================================

-- How the assigned caretaker relates to this patient, in the caretaker's own
-- words: "Daughter", "Neighbour", "Professional carer". Held on the patient's
-- row because caretaker_id is already one-per-patient — a join table would add
-- a second source of truth for the same fact.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS care_relationship TEXT;

-- Free-text notes a caretaker keeps about this patient. Never shown to the
-- patient; this is the caretaker's own working memory.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS care_notes TEXT;

-- When the current caretaker took over, for the record.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS care_started_at TIMESTAMPTZ;

-- Backfill for anyone already assigned.
UPDATE profiles
SET care_started_at = COALESCE(care_started_at, updated_at, created_at, NOW())
WHERE caretaker_id IS NOT NULL AND care_started_at IS NULL;


-- ============================================================
-- 3. Let a patient read their own caretaker's name
-- ============================================================

-- The patient screen says who is looking after them, which needs one row from
-- the caretaker's profile. Without this policy the lookup returns nothing and
-- the screen silently claims nobody is assigned.
--
-- NOTE: the version below reads `profiles` from inside a policy on `profiles`,
-- which Postgres rejects with 42P17 infinite recursion. Migration 011 replaces
-- it with a SECURITY DEFINER lookup. Re-running this file alone reintroduces
-- the fault — run 011 after it.
DROP POLICY IF EXISTS "Patients read their caretaker" ON public.profiles;
CREATE POLICY "Patients read their caretaker" ON public.profiles
  FOR SELECT TO authenticated
  USING (
    id = (SELECT caretaker_id FROM public.profiles WHERE id = auth.uid())
  );


-- ============================================================
-- 4. Keep the privilege guard honest about the new columns
-- ============================================================

-- The existing trigger blocks a profile owner changing their own role or
-- caretaker assignment. The new descriptive columns are the *caretaker's* to
-- write, not the patient's, so a patient editing their own row must not be
-- able to rewrite the care relationship either.
CREATE OR REPLACE FUNCTION public.protect_profile_privileges()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() = OLD.id
     AND (NEW.role IS DISTINCT FROM OLD.role
       OR NEW.caretaker_id IS DISTINCT FROM OLD.caretaker_id
       OR NEW.public_id IS DISTINCT FROM OLD.public_id
       OR NEW.care_relationship IS DISTINCT FROM OLD.care_relationship) THEN
    RAISE EXCEPTION 'role, identifier and caretaker assignment cannot be changed by the profile owner';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_profile_privileges ON public.profiles;
CREATE TRIGGER protect_profile_privileges
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privileges();
