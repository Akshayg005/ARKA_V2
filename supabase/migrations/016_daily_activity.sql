-- Migration 016: the patient's day
--
-- A caretaker's most common question is not "what is the data" but "how was
-- today?" — did she eat, did she go out, did she recognise anyone, did she ask
-- for anything. That answer is currently spread across four tables with
-- different shapes, and some of it (what the patient asked Saathi, what they
-- pointed the camera at) was never recorded at all.
--
-- This is one append-only timeline of things that happened, written by the
-- patient's own device as they happen.
--
-- On "resets each day": the dashboard shows one calendar day at a time and
-- opens on today, so each morning starts clean. The rows are kept rather than
-- deleted. Erasing them nightly would destroy exactly the evidence a doctor
-- asks for at an appointment three weeks later — "has she been more confused
-- recently?" is unanswerable without a history. Retention is handled by an
-- explicit, opt-in cleanup at the bottom of this file instead.

CREATE TABLE IF NOT EXISTS activity_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  patient_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,

  -- Constrained rather than free text: the dashboard groups and counts by
  -- this, and a typo'd type would silently disappear from every summary.
  event_type TEXT NOT NULL CHECK (event_type IN (
    'voice_command',    -- asked Saathi something
    'recognition',      -- pointed the camera at a person
    'object_scan',      -- pointed the camera at an object
    'medication',       -- took or skipped a dose
    'sos',              -- asked for help
    'call',             -- opened a contact to call
    'place',            -- left or returned to a safe zone
    'screen'            -- opened a part of the app
  )),

  -- One human-readable sentence, written by the client at the moment it
  -- happened: "Asked: where are my glasses". The caretaker reads this, not the
  -- JSON. Composed at write time because the surrounding context (which person
  -- was matched, which medicine) is known then and would need re-joining later.
  summary TEXT NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 500),

  -- Anything structured worth keeping: confidence scores, the matched person's
  -- id, the transcript. Free-form on purpose — this is for drilling in, not for
  -- querying.
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,

  -- The patient's local calendar day, sent by their device.
  --
  -- Not derived from created_at. A server in another timezone would file an
  -- 11pm event under tomorrow, so the day the caretaker reads would not match
  -- the day the patient lived — the same reasoning as medication_doses.dose_date.
  event_date DATE NOT NULL,

  -- The patient's local wall clock, for ordering within the day as they
  -- experienced it.
  event_time TIME NOT NULL,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The dashboard's only read pattern: one patient, one day, newest first.
CREATE INDEX IF NOT EXISTS idx_activity_events_patient_day
  ON activity_events (patient_id, event_date DESC, event_time DESC);

-- Supports the "how have the last two weeks been" trend query.
CREATE INDEX IF NOT EXISTS idx_activity_events_patient_type
  ON activity_events (patient_id, event_type, event_date DESC);

ALTER TABLE activity_events ENABLE ROW LEVEL SECURITY;

-- A patient owns their own record and may write to it.
DROP POLICY IF EXISTS "Patients write own activity" ON activity_events;
CREATE POLICY "Patients write own activity" ON activity_events
  FOR INSERT WITH CHECK (patient_id = auth.uid());

DROP POLICY IF EXISTS "Patients read own activity" ON activity_events;
CREATE POLICY "Patients read own activity" ON activity_events
  FOR SELECT USING (patient_id = auth.uid());

-- An assigned caretaker may read it. Read only, deliberately: this is a record
-- of what the patient did, and a carer who could edit it could quietly rewrite
-- the account of a day that someone else — a doctor, a family member, a
-- safeguarding review — may later need to rely on.
DROP POLICY IF EXISTS "Caretakers read assigned activity" ON activity_events;
CREATE POLICY "Caretakers read assigned activity" ON activity_events
  FOR SELECT USING (public.is_caretaker_of(patient_id, auth.uid()));

COMMENT ON TABLE activity_events IS
  'Append-only timeline of what a patient did, one row per event, filed under '
  'the patient''s own calendar day. Read by the caretaker dashboard.';

-- ---------------------------------------------------------------------------
-- Optional retention
--
-- Not scheduled by this migration. Deleting a patient''s history is a decision
-- for whoever runs the deployment and is accountable for its data policy, not
-- something a schema change should start doing silently.
--
-- To keep 180 days, schedule this with pg_cron:
--   SELECT cron.schedule('prune-activity', '0 3 * * *',
--     $$ SELECT public.prune_activity_events(180) $$);
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prune_activity_events(keep_days INT DEFAULT 180)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  removed INT;
BEGIN
  DELETE FROM activity_events
  WHERE event_date < (CURRENT_DATE - keep_days);
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;
