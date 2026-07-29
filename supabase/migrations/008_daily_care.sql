-- ARKA: Daily care — medications, one-tap contacts, object descriptions.
--
-- Design note on time handling: medication times are stored as 'HH:MM' text and
-- doses are keyed by a DATE, both interpreted in the *patient's* local frame.
-- The client sends its own local date with every read and write. Storing
-- timestamptz here would silently shift a patient's 08:00 dose when the server
-- runs in another timezone, which is exactly the kind of error this population
-- cannot detect or recover from.

-- ============================================================
-- 1. Medications
-- ============================================================

CREATE TABLE IF NOT EXISTS medications (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  patient_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  dosage TEXT,                              -- "1 tablet", "5 ml"
  instructions TEXT,                        -- "with food", "before bed"
  times TEXT[] NOT NULL DEFAULT '{}',       -- ['08:00','20:00'] local time
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  -- A medication with no times would never appear on the patient's schedule,
  -- so it would look saved while silently doing nothing. The 'HH:MM' format
  -- itself is enforced by Zod on the way in (a CHECK cannot call a subquery,
  -- and array_to_string is not immutable enough to use here).
  CONSTRAINT medications_times_nonempty CHECK (array_length(times, 1) >= 1)
);

-- One row per dose the patient actually confirmed. The unique constraint is the
-- safety mechanism: a patient who forgets they already pressed "I took it"
-- cannot create a second record for the same slot, so the log can never imply
-- a double dose.
CREATE TABLE IF NOT EXISTS medication_doses (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  medication_id UUID NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
  patient_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  dose_date DATE NOT NULL,                  -- patient-local calendar day
  scheduled_time TEXT NOT NULL,             -- 'HH:MM' slot this satisfies
  status TEXT NOT NULL DEFAULT 'taken' CHECK (status IN ('taken', 'skipped')),
  taken_at TIMESTAMPTZ DEFAULT NOW(),
  recorded_by UUID REFERENCES profiles(id),
  UNIQUE (medication_id, dose_date, scheduled_time)
);

CREATE INDEX IF NOT EXISTS idx_medications_patient
  ON medications(patient_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_doses_patient_date
  ON medication_doses(patient_id, dose_date DESC);

ALTER TABLE medications ENABLE ROW LEVEL SECURITY;
ALTER TABLE medication_doses ENABLE ROW LEVEL SECURITY;

-- Each policy is dropped first, as section 3 below already does. Without this
-- guard a re-run aborts here on "policy already exists" and every statement
-- after it is skipped — which is how a database ended up with these tables but
-- without the `people` columns added further down this same file.
DROP POLICY IF EXISTS "Patients read own medications" ON medications;
CREATE POLICY "Patients read own medications" ON medications
  FOR SELECT USING (patient_id = auth.uid());

DROP POLICY IF EXISTS "Caretakers manage patient medications" ON medications;
CREATE POLICY "Caretakers manage patient medications" ON medications
  FOR ALL USING (
    patient_id IN (SELECT id FROM profiles WHERE caretaker_id = auth.uid())
  );

DROP POLICY IF EXISTS "Patients read own doses" ON medication_doses;
CREATE POLICY "Patients read own doses" ON medication_doses
  FOR SELECT USING (patient_id = auth.uid());

DROP POLICY IF EXISTS "Patients record own doses" ON medication_doses;
CREATE POLICY "Patients record own doses" ON medication_doses
  FOR INSERT WITH CHECK (patient_id = auth.uid());

DROP POLICY IF EXISTS "Caretakers manage patient doses" ON medication_doses;
CREATE POLICY "Caretakers manage patient doses" ON medication_doses
  FOR ALL USING (
    patient_id IN (SELECT id FROM profiles WHERE caretaker_id = auth.uid())
  );

DROP TRIGGER IF EXISTS medications_updated_at ON medications;
CREATE TRIGGER medications_updated_at
  BEFORE UPDATE ON medications
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();


-- ============================================================
-- 2. One-tap calling
-- ============================================================

-- A phone number on a known person turns the recognition album into a call
-- list: the patient taps a face they recognise rather than recalling a number.
ALTER TABLE people ADD COLUMN IF NOT EXISTS phone TEXT;

-- Ordering for the patient's contact screen — most important people first.
ALTER TABLE people ADD COLUMN IF NOT EXISTS is_emergency_contact BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_people_callable
  ON people(patient_id) WHERE phone IS NOT NULL;


-- ============================================================
-- 3. Object descriptions
-- ============================================================
-- Created by migration 003 in some installs; defined here idempotently so a
-- fresh database gets the table, the constraint and the policies together.

CREATE TABLE IF NOT EXISTS object_descriptions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  patient_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  object_label TEXT NOT NULL,
  custom_description TEXT NOT NULL,
  audio_path TEXT,
  importance_level INT NOT NULL DEFAULT 1 CHECK (importance_level BETWEEN 1 AND 5),
  created_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Detection lowercases the label before looking it up, so a caretaker who typed
-- "Keys" would never be matched by a detected "keys". Normalise what is already
-- stored, then make the uniqueness case-insensitive to match the query.
UPDATE object_descriptions SET object_label = lower(object_label)
WHERE object_label <> lower(object_label);

-- Collapse any duplicates that normalisation just created, keeping the newest.
DELETE FROM object_descriptions a
USING object_descriptions b
WHERE a.patient_id = b.patient_id
  AND lower(a.object_label) = lower(b.object_label)
  AND a.ctid < b.ctid;

CREATE UNIQUE INDEX IF NOT EXISTS idx_object_desc_unique
  ON object_descriptions(patient_id, lower(object_label));

ALTER TABLE object_descriptions ENABLE ROW LEVEL SECURITY;

-- Supersede the policies from migration 003 so there is one clear rule set.
DROP POLICY IF EXISTS "Patients read own objects" ON object_descriptions;
DROP POLICY IF EXISTS "Caretakers read patient objects" ON object_descriptions;
DROP POLICY IF EXISTS "Caretakers manage objects" ON object_descriptions;
DROP POLICY IF EXISTS "Patients read own object descriptions" ON object_descriptions;
CREATE POLICY "Patients read own object descriptions" ON object_descriptions
  FOR SELECT USING (patient_id = auth.uid());

DROP POLICY IF EXISTS "Caretakers manage object descriptions" ON object_descriptions;
CREATE POLICY "Caretakers manage object descriptions" ON object_descriptions
  FOR ALL USING (
    patient_id IN (SELECT id FROM profiles WHERE caretaker_id = auth.uid())
  );

DROP TRIGGER IF EXISTS object_descriptions_updated_at ON object_descriptions;
CREATE TRIGGER object_descriptions_updated_at
  BEFORE UPDATE ON object_descriptions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();


-- ============================================================
-- 4. Geofence breach de-duplication support
-- ============================================================

-- The backend suppresses repeat breach alerts by looking for a recent
-- unacknowledged breach; this index keeps that lookup cheap on every location
-- ping (the patient app checks in continuously while open).
CREATE INDEX IF NOT EXISTS idx_breaches_open
  ON geofence_breaches(patient_id, created_at DESC) WHERE acknowledged = FALSE;
