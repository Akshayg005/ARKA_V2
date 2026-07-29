-- Migration 015: Support for multiple caretakers per patient

CREATE TABLE IF NOT EXISTS care_relationships (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    patient_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    caretaker_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    relationship TEXT,
    care_notes TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(patient_id, caretaker_id)
);

-- Enable RLS
ALTER TABLE care_relationships ENABLE ROW LEVEL SECURITY;

-- Caretakers can see their own relationships
CREATE POLICY "Caretakers read own relationships" ON care_relationships
    FOR SELECT USING (caretaker_id = auth.uid());

-- Patients can see their caretakers
CREATE POLICY "Patients read own relationships" ON care_relationships
    FOR SELECT USING (patient_id = auth.uid());

-- Caretakers can manage their own relationships
CREATE POLICY "Caretakers manage own relationships" ON care_relationships
    FOR ALL USING (caretaker_id = auth.uid());


-- Helper function for RLS policies
CREATE OR REPLACE FUNCTION public.is_caretaker_of(p_id UUID, c_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM care_relationships
    WHERE patient_id = p_id AND caretaker_id = c_id
  );
$$;

-- Migrate data from profiles table
INSERT INTO care_relationships (patient_id, caretaker_id, relationship, care_notes, created_at)
SELECT id, caretaker_id, care_relationship, care_notes, COALESCE(care_started_at, NOW())
FROM profiles
WHERE caretaker_id IS NOT NULL
ON CONFLICT DO NOTHING;

-- Now replace all the RLS policies in the system that used profiles.caretaker_id
-- We have to drop the old ones first.

-- 1. Profiles
DROP POLICY IF EXISTS "Caretakers read assigned patients" ON profiles;
CREATE POLICY "Caretakers read assigned patients" ON profiles
  FOR SELECT USING (public.is_caretaker_of(id, auth.uid()));

-- 2. People
DROP POLICY IF EXISTS "Caretakers read assigned patients people" ON people;
CREATE POLICY "Caretakers read assigned patients people" ON people
  FOR SELECT USING (public.is_caretaker_of(patient_id, auth.uid()));

DROP POLICY IF EXISTS "Caretakers insert people" ON people;
CREATE POLICY "Caretakers insert people" ON people
  FOR INSERT WITH CHECK (public.is_caretaker_of(patient_id, auth.uid()));

DROP POLICY IF EXISTS "Caretakers update people" ON people;
CREATE POLICY "Caretakers update people" ON people
  FOR UPDATE USING (public.is_caretaker_of(patient_id, auth.uid()));

DROP POLICY IF EXISTS "Caretakers delete people" ON people;
CREATE POLICY "Caretakers delete people" ON people
  FOR DELETE USING (public.is_caretaker_of(patient_id, auth.uid()));

-- 3. Voice Memories
DROP POLICY IF EXISTS "Read voice memories" ON voice_memories;
CREATE POLICY "Read voice memories" ON voice_memories
  FOR SELECT USING (
    person_id IN (
      SELECT id FROM people WHERE 
        patient_id = auth.uid() OR 
        public.is_caretaker_of(patient_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS "Caretakers manage voice memories" ON voice_memories;
CREATE POLICY "Caretakers manage voice memories" ON voice_memories
  FOR ALL USING (
    person_id IN (
      SELECT id FROM people WHERE 
        public.is_caretaker_of(patient_id, auth.uid())
    )
  );

-- 4. Recognition Logs
DROP POLICY IF EXISTS "Caretakers read patients logs" ON recognition_logs;
CREATE POLICY "Caretakers read patients logs" ON recognition_logs
  FOR SELECT USING (public.is_caretaker_of(patient_id, auth.uid()));

-- 5. SOS Alerts
DROP POLICY IF EXISTS "Caretakers manage SOS" ON sos_alerts;
CREATE POLICY "Caretakers manage SOS" ON sos_alerts
  FOR ALL USING (public.is_caretaker_of(patient_id, auth.uid()));

-- 6. Storage (002_storage_policies)
-- For faces bucket
DROP POLICY IF EXISTS "Caretakers insert faces" ON storage.objects;
CREATE POLICY "Caretakers insert faces" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (
      bucket_id = 'faces'
      AND public.is_caretaker_of((string_to_array(name, '/'))[1]::uuid, auth.uid())
    );

DROP POLICY IF EXISTS "Caretakers update faces" ON storage.objects;
CREATE POLICY "Caretakers update faces" ON storage.objects FOR UPDATE TO authenticated
    USING (
      bucket_id = 'faces'
      AND public.is_caretaker_of((string_to_array(name, '/'))[1]::uuid, auth.uid())
    );

DROP POLICY IF EXISTS "Caretakers delete faces" ON storage.objects;
CREATE POLICY "Caretakers delete faces" ON storage.objects FOR DELETE TO authenticated
    USING (
      bucket_id = 'faces'
      AND public.is_caretaker_of((string_to_array(name, '/'))[1]::uuid, auth.uid())
    );

-- For voices bucket
DROP POLICY IF EXISTS "Caretakers insert voices" ON storage.objects;
CREATE POLICY "Caretakers insert voices" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (
      bucket_id = 'voices'
      AND public.is_caretaker_of((string_to_array(name, '/'))[1]::uuid, auth.uid())
    );

DROP POLICY IF EXISTS "Caretakers update voices" ON storage.objects;
CREATE POLICY "Caretakers update voices" ON storage.objects FOR UPDATE TO authenticated
    USING (
      bucket_id = 'voices'
      AND public.is_caretaker_of((string_to_array(name, '/'))[1]::uuid, auth.uid())
    );

DROP POLICY IF EXISTS "Caretakers delete voices" ON storage.objects;
CREATE POLICY "Caretakers delete voices" ON storage.objects FOR DELETE TO authenticated
    USING (
      bucket_id = 'voices'
      AND public.is_caretaker_of((string_to_array(name, '/'))[1]::uuid, auth.uid())
    );

-- 7. Object descriptions (003_object_detection)
DROP POLICY IF EXISTS "Caretakers manage object descriptions" ON object_descriptions;
CREATE POLICY "Caretakers manage object descriptions" ON object_descriptions
  FOR ALL USING (public.is_caretaker_of(patient_id, auth.uid()));

-- 8. Geofencing (004_geofencing)
DROP POLICY IF EXISTS "Caretakers read safe zones" ON safe_zones;
CREATE POLICY "Caretakers read safe zones" ON safe_zones
  FOR SELECT USING (public.is_caretaker_of(patient_id, auth.uid()));

DROP POLICY IF EXISTS "Caretakers manage safe zones" ON safe_zones;
CREATE POLICY "Caretakers manage safe zones" ON safe_zones
  FOR ALL USING (public.is_caretaker_of(patient_id, auth.uid()));

DROP POLICY IF EXISTS "Caretakers read patient locations" ON location_history;
CREATE POLICY "Caretakers read patient locations" ON location_history
  FOR SELECT USING (public.is_caretaker_of(patient_id, auth.uid()));

-- 9. Fix assignment RLS (005_fix_assignment_rls)
DROP POLICY IF EXISTS "Caretakers can link themselves to a patient" ON profiles;

-- 10. Daily care / Medications (008_daily_care)
DROP POLICY IF EXISTS "Caretakers manage patient medications" ON medications;
CREATE POLICY "Caretakers manage patient medications" ON medications
  FOR ALL USING (public.is_caretaker_of(patient_id, auth.uid()));

DROP POLICY IF EXISTS "Caretakers manage patient doses" ON medication_doses;
CREATE POLICY "Caretakers manage patient doses" ON medication_doses
  FOR ALL USING (
    medication_id IN (
      SELECT id FROM medications WHERE public.is_caretaker_of(patient_id, auth.uid())
    )
  );

-- A policy on `care_contacts` used to sit here. No such table is created by any
-- migration in this repo and no application code references it, so the block
-- was unrunnable: `CREATE POLICY ... ON care_contacts` aborts with 42P01 and
-- takes the rest of this migration down with it — including the column drops
-- below, which is why deployments were left half-migrated.
--
-- A patient's contacts are rows in `people`, whose policies are set further up.


-- ============================================================
-- 11. Policies that still read profiles.caretaker_id
--
-- Postgres refuses to drop a column any policy depends on, so every one of
-- these has to be rewritten before the ALTERs below. They were missed when this
-- migration was first written, which is why the drops failed with 2BP01.
--
-- DROP ... CASCADE is not an option here: it would delete the policies outright
-- and silently remove a caretaker's access to their patients' photos, voice
-- memories, safe zones and face data. Each is re-expressed against
-- care_relationships instead.
-- ============================================================

-- Does this patient have any caretaker at all?
--
-- SECURITY DEFINER so a policy on `profiles` can consult care_relationships
-- without re-entering profiles' own policies — the recursion that migration 011
-- had to unpick.
CREATE OR REPLACE FUNCTION public.has_any_caretaker(p_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM care_relationships WHERE patient_id = p_id);
$$;

-- Storage: the first path segment is the patient's id.
--
-- Compared as text rather than cast to uuid: the segment is attacker-controlled
-- and a malformed value would raise 22P02 instead of simply not matching.
DROP POLICY IF EXISTS "Users can view faces" ON storage.objects;
CREATE POLICY "Users can view faces" ON storage.objects
  FOR SELECT USING (
    bucket_id = 'faces' AND (
      auth.uid()::text = (storage.foldername(name))[1]
      OR EXISTS (
        SELECT 1 FROM care_relationships cr
        WHERE cr.patient_id::text = (storage.foldername(name))[1]
          AND cr.caretaker_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "Caretakers can upload faces" ON storage.objects;
CREATE POLICY "Caretakers can upload faces" ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'faces' AND EXISTS (
      SELECT 1 FROM care_relationships cr
      WHERE cr.patient_id::text = (storage.foldername(name))[1]
        AND cr.caretaker_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Caretakers can delete faces" ON storage.objects;
CREATE POLICY "Caretakers can delete faces" ON storage.objects
  FOR DELETE USING (
    bucket_id = 'faces' AND EXISTS (
      SELECT 1 FROM care_relationships cr
      WHERE cr.patient_id::text = (storage.foldername(name))[1]
        AND cr.caretaker_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Users can view voices" ON storage.objects;
CREATE POLICY "Users can view voices" ON storage.objects
  FOR SELECT USING (
    bucket_id = 'voices' AND (
      auth.uid()::text = (storage.foldername(name))[1]
      OR EXISTS (
        SELECT 1 FROM care_relationships cr
        WHERE cr.patient_id::text = (storage.foldername(name))[1]
          AND cr.caretaker_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "Caretakers can upload voices" ON storage.objects;
CREATE POLICY "Caretakers can upload voices" ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'voices' AND EXISTS (
      SELECT 1 FROM care_relationships cr
      WHERE cr.patient_id::text = (storage.foldername(name))[1]
        AND cr.caretaker_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Caretakers can delete voices" ON storage.objects;
CREATE POLICY "Caretakers can delete voices" ON storage.objects
  FOR DELETE USING (
    bucket_id = 'voices' AND EXISTS (
      SELECT 1 FROM care_relationships cr
      WHERE cr.patient_id::text = (storage.foldername(name))[1]
        AND cr.caretaker_id = auth.uid()
    )
  );

-- Avatars are readable in both directions: a caretaker sees their patients',
-- and a patient sees the face of whoever looks after them.
DROP POLICY IF EXISTS "Linked accounts view avatars" ON storage.objects;
CREATE POLICY "Linked accounts view avatars" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'avatars' AND (
      auth.uid()::text = (storage.foldername(name))[1]
      OR EXISTS (
        SELECT 1 FROM care_relationships cr
        WHERE cr.patient_id::text = (storage.foldername(name))[1]
          AND cr.caretaker_id = auth.uid()
      )
      OR EXISTS (
        SELECT 1 FROM care_relationships cr
        WHERE cr.caretaker_id::text = (storage.foldername(name))[1]
          AND cr.patient_id = auth.uid()
      )
    )
  );

-- Object descriptions carried two policies from migration 003 under older
-- names. Migration 008 renamed them and this migration already replaces the
-- 008 name with a FOR ALL policy, so the 003 pair are redundant — but they
-- still exist in any database that ran 003, and they still read caretaker_id.
-- Dropped rather than rewritten: "Caretakers manage object descriptions" above
-- already grants everything they did.
DROP POLICY IF EXISTS "Caretakers read patient objects" ON object_descriptions;
DROP POLICY IF EXISTS "Caretakers manage objects" ON object_descriptions;

-- Geofencing
DROP POLICY IF EXISTS "Caretakers manage zones" ON safe_zones;
CREATE POLICY "Caretakers manage zones" ON safe_zones
  FOR ALL USING (public.is_caretaker_of(patient_id, auth.uid()));

DROP POLICY IF EXISTS "Caretakers manage breaches" ON geofence_breaches;
CREATE POLICY "Caretakers manage breaches" ON geofence_breaches
  FOR ALL USING (public.is_caretaker_of(patient_id, auth.uid()));

-- Face embeddings, reached through the person they belong to.
DROP POLICY IF EXISTS "Caretakers read patient face embeddings" ON face_embeddings;
CREATE POLICY "Caretakers read patient face embeddings" ON face_embeddings
  FOR SELECT USING (
    person_id IN (
      SELECT p.id FROM people p WHERE public.is_caretaker_of(p.patient_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS "Caretakers insert face embeddings" ON face_embeddings;
CREATE POLICY "Caretakers insert face embeddings" ON face_embeddings
  FOR INSERT WITH CHECK (
    person_id IN (
      SELECT p.id FROM people p WHERE public.is_caretaker_of(p.patient_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS "Caretakers delete face embeddings" ON face_embeddings;
CREATE POLICY "Caretakers delete face embeddings" ON face_embeddings
  FOR DELETE USING (
    person_id IN (
      SELECT p.id FROM people p WHERE public.is_caretaker_of(p.patient_id, auth.uid())
    )
  );

-- "Unassigned" now means "has no row in care_relationships" rather than
-- "caretaker_id IS NULL". This is what the assignment search reads.
DROP POLICY IF EXISTS "Caretakers view unassigned patients" ON profiles;
CREATE POLICY "Caretakers view unassigned patients" ON profiles
  FOR SELECT USING (
    role = 'patient' AND NOT public.has_any_caretaker(id)
  );

-- Dropped and not replaced. Claiming a patient is now an INSERT into
-- care_relationships, which that table's own policies govern; a caretaker has
-- no reason to UPDATE a patient's profile row at all, and leaving this in place
-- would grant exactly that.
DROP POLICY IF EXISTS "Caretakers claim unassigned patients" ON profiles;

-- Remove the old columns
ALTER TABLE profiles DROP COLUMN IF EXISTS caretaker_id;
ALTER TABLE profiles DROP COLUMN IF EXISTS care_relationship;
ALTER TABLE profiles DROP COLUMN IF EXISTS care_started_at;
ALTER TABLE profiles DROP COLUMN IF EXISTS care_notes;
