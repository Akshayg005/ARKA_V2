-- Migration 019: spoken reminders
--
-- A caretaker cannot be in the room at 4pm to say "your daughter is coming at
-- five, please be ready". This is that sentence, scheduled: the caretaker
-- writes it once, and the patient's own device reads it aloud at the time.
--
-- Two design points carried over from medications, for the same reasons:
--
--  1. The date and the time are stored as the patient's *local* calendar day
--     and wall clock, not as a timestamptz. A server in another timezone would
--     otherwise announce a 9am reminder at 3:30am, and this population cannot
--     detect or recover from that kind of error.
--
--  2. The announcement is a fact about a device, not about the schedule. The
--     patient may have three devices, or none switched on. `announced_at` is
--     written by whichever device actually spoke it, so the reminder is said
--     once rather than repeated on every poll — and so the caretaker can see
--     that it genuinely reached them.

CREATE TABLE IF NOT EXISTS reminders (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  patient_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,

  -- The sentence that gets spoken. Kept short on purpose: this is heard, not
  -- read, and a paragraph delivered by a speech synthesiser to someone with
  -- Alzheimer's is worse than nothing.
  title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 200),

  -- Extra context shown on screen and spoken after the title. Optional.
  notes TEXT CHECK (notes IS NULL OR char_length(notes) <= 500),

  -- The patient's own calendar day and wall clock. See the note above.
  remind_date DATE NOT NULL,
  remind_time TEXT NOT NULL CHECK (remind_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),

  -- Cancelled rather than deleted, so a caretaker can see what was scheduled.
  is_active BOOLEAN NOT NULL DEFAULT TRUE,

  -- When a patient device actually spoke it, and when the patient confirmed
  -- they had heard it. Both nullable: "not yet due", "said but not confirmed"
  -- and "confirmed" are three different states on the caretaker's screen.
  announced_at TIMESTAMPTZ,
  acknowledged_at TIMESTAMPTZ,

  created_by UUID REFERENCES profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The patient device's only read pattern: "anything of mine due today that has
-- not been spoken yet", polled every minute while the app is open.
CREATE INDEX IF NOT EXISTS idx_reminders_due
  ON reminders (patient_id, remind_date, remind_time)
  WHERE is_active AND announced_at IS NULL;

-- The caretaker's list, newest schedule first.
CREATE INDEX IF NOT EXISTS idx_reminders_patient
  ON reminders (patient_id, remind_date DESC, remind_time DESC);

ALTER TABLE reminders ENABLE ROW LEVEL SECURITY;

-- A patient reads their own reminders and may mark them announced or heard.
-- They cannot create or delete them: a reminder is something someone else sets
-- for you, and a patient who could quietly remove one would remove the only
-- prompt that was going to reach them.
DROP POLICY IF EXISTS "Patients read own reminders" ON reminders;
CREATE POLICY "Patients read own reminders" ON reminders
  FOR SELECT USING (patient_id = auth.uid());

DROP POLICY IF EXISTS "Patients mark own reminders" ON reminders;
CREATE POLICY "Patients mark own reminders" ON reminders
  FOR UPDATE USING (patient_id = auth.uid());

DROP POLICY IF EXISTS "Caretakers manage patient reminders" ON reminders;
CREATE POLICY "Caretakers manage patient reminders" ON reminders
  FOR ALL USING (public.is_caretaker_of(patient_id, auth.uid()));

DROP TRIGGER IF EXISTS reminders_updated_at ON reminders;
CREATE TRIGGER reminders_updated_at
  BEFORE UPDATE ON reminders
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

COMMENT ON TABLE reminders IS
  'One-off reminders a caretaker schedules for a patient, filed under the '
  'patient''s own date and wall clock and read aloud by the patient''s device '
  'when the time arrives.';
