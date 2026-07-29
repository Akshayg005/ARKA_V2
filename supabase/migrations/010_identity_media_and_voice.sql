-- ARKA: profile media, structured emergency contacts, consent, the
-- caretaker→album relation bridge, and the voice intent dictionary.
--
-- Everything here is additive. No column is dropped and no existing column
-- changes meaning, so code running against the previous schema keeps working
-- while this rolls out.

-- ============================================================
-- 1. Profile media and optional personal details
-- ============================================================

-- Storage path in the `avatars` bucket, not a URL: the bucket is private and
-- every read goes through a signed URL, same as `faces` and `voices`.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS avatar_path TEXT;

-- Optional details the user may fill in at any time from their profile.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS bio TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS date_of_birth DATE;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS address TEXT;


-- ============================================================
-- 2. Emergency contact: one free-text field -> name + phone
-- ============================================================
--
-- The original `emergency_contact` held a bare phone number, which is not
-- enough to act on: whoever picks up an SOS needs to know who they are
-- calling. The old column is deliberately left in place and backfilled from,
-- not dropped — a deployment mid-rollout may still be reading it.

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS emergency_contact_name TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS emergency_contact_phone TEXT;

UPDATE profiles
SET emergency_contact_phone = emergency_contact
WHERE emergency_contact_phone IS NULL
  AND emergency_contact IS NOT NULL
  AND emergency_contact <> '';


-- ============================================================
-- 3. Consent for face enrolment
-- ============================================================
--
-- Biometric enrolment needs a recorded, revocable act of consent, and the
-- version pins which wording was agreed to so a later change to the notice
-- does not silently reinterpret an old agreement.

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS face_consent_at TIMESTAMPTZ;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS face_consent_version TEXT;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS face_consent_revoked_at TIMESTAMPTZ;


-- ============================================================
-- 4. The caretaker -> patient album bridge
-- ============================================================
--
-- Relation lived in two disconnected places: profiles.care_relationship (the
-- caretaker's declared relation to a patient) and people.relationship (what
-- face recognition actually speaks aloud). A caretaker's own face was never in
-- the patient's matchable set, so "who is this" could never answer with the
-- relation the caretaker had declared.
--
-- linked_profile_id is that bridge: a row in the patient's album that stands
-- for a real account. It makes the link idempotent — one album entry per
-- (patient, account) — so re-linking or editing a relation updates in place
-- instead of accumulating duplicate faces.

ALTER TABLE people ADD COLUMN IF NOT EXISTS linked_profile_id UUID REFERENCES profiles(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_people_patient_linked_profile
  ON people(patient_id, linked_profile_id)
  WHERE linked_profile_id IS NOT NULL;


-- ============================================================
-- 5. Voice intent dictionary
-- ============================================================
--
-- The trigger vocabulary is data, not code. Adding "who's that person" as a
-- way of asking "who is this" must not require a deployment — a carer should
-- be able to add the phrasing their patient actually uses.

CREATE TABLE IF NOT EXISTS voice_intents (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  intent_key TEXT NOT NULL UNIQUE,

  -- Phrasings that trigger this intent. A {slot} placeholder captures free
  -- text, e.g. 'where is my {object}'.
  phrases TEXT[] NOT NULL,

  -- Handler the client dispatches to. Adding a *new* target still needs code;
  -- adding new phrasings for an existing one does not.
  target_feature TEXT NOT NULL,
  slot_name TEXT,

  -- Spoken immediately on match, so the patient gets an answer within the
  -- moment they expect one rather than after the camera has warmed up.
  speak_on_start TEXT,

  required_role TEXT NOT NULL DEFAULT 'patient'
    CHECK (required_role IN ('patient', 'caretaker', 'any')),
  required_permissions TEXT[] NOT NULL DEFAULT '{}',

  -- Lower matches first. Specific phrasings must outrank generic ones.
  priority INT NOT NULL DEFAULT 100,
  locale TEXT NOT NULL DEFAULT 'en',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,

  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_voice_intents_enabled
  ON voice_intents(locale, priority) WHERE enabled;

ALTER TABLE voice_intents ENABLE ROW LEVEL SECURITY;

-- Readable by any signed-in user; writable only with the service role, so the
-- dictionary is curated rather than user-editable from the client.
DROP POLICY IF EXISTS "Anyone signed in reads intents" ON voice_intents;
CREATE POLICY "Anyone signed in reads intents" ON voice_intents
  FOR SELECT TO authenticated USING (enabled);

DROP TRIGGER IF EXISTS voice_intents_updated_at ON voice_intents;
CREATE TRIGGER voice_intents_updated_at
  BEFORE UPDATE ON voice_intents
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Seed. ON CONFLICT keeps hand-edits to phrasing from being reverted by a
-- re-run of this migration.
INSERT INTO voice_intents
  (intent_key, phrases, target_feature, slot_name, speak_on_start, required_permissions, priority)
VALUES
  (
    'who_is_this',
    ARRAY[
      'who is this', 'who is he', 'who is she', 'who is that',
      'whos this', 'whos that', 'who are you', 'who is this person',
      'do i know this person', 'what is their name', 'tell me who this is',
      'yeh kaun hai', 'who is this man', 'who is this woman'
    ],
    'face_recognition',
    NULL,
    'Let me look.',
    ARRAY['camera'],
    10
  ),
  (
    'where_is_object',
    ARRAY[
      'where is my {object}', 'where is the {object}', 'where is {object}',
      'where are my {object}', 'find my {object}', 'find the {object}',
      'where did i put my {object}', 'i cant find my {object}',
      'i have lost my {object}', 'help me find my {object}',
      'mera {object} kahan hai'
    ],
    'object_location',
    'object',
    'Let me look around.',
    ARRAY['camera'],
    20
  ),
  (
    'help',
    ARRAY[
      'help', 'what can you do', 'what can i say', 'i need help',
      'what do i do', 'repeat', 'say that again', 'i didnt hear you',
      'pardon', 'what did you say'
    ],
    'help',
    NULL,
    NULL,
    ARRAY[]::TEXT[],
    5
  )
ON CONFLICT (intent_key) DO NOTHING;


-- ============================================================
-- 6. Access log for sensitive fields
-- ============================================================
--
-- Emergency contacts, declared relations and biometric matches are the most
-- sensitive things this system holds. Every read and write of them is recorded
-- so that "who looked at this patient's details" is an answerable question.

CREATE TABLE IF NOT EXISTS pii_access_log (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  actor_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  subject_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  field TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('read', 'write', 'match')),
  request_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pii_log_subject ON pii_access_log(subject_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pii_log_actor ON pii_access_log(actor_id, created_at DESC);

-- RLS on with no policy at all: unreachable from any client key. The audit
-- trail is writable and readable only by the service role, because a log the
-- subject of an investigation can edit is not a log.
ALTER TABLE pii_access_log ENABLE ROW LEVEL SECURITY;


-- ============================================================
-- 7. Avatar storage policies
-- ============================================================
--
-- Path convention matches `faces` and `voices`: the first path segment is the
-- owning account's id, which is what these policies key on.

INSERT INTO storage.buckets (id, name, public)
VALUES ('avatars', 'avatars', FALSE)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Users manage own avatar" ON storage.objects;
CREATE POLICY "Users manage own avatar" ON storage.objects
  FOR ALL TO authenticated
  USING (bucket_id = 'avatars' AND auth.uid()::text = (storage.foldername(name))[1])
  WITH CHECK (bucket_id = 'avatars' AND auth.uid()::text = (storage.foldername(name))[1]);

-- A caretaker sees their patients' avatars, and a patient sees the avatar of
-- the caretaker looking after them — the latter is what puts a face to the
-- name on the patient's own home screen.
DROP POLICY IF EXISTS "Linked accounts view avatars" ON storage.objects;
CREATE POLICY "Linked accounts view avatars" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'avatars' AND (
      EXISTS (
        SELECT 1 FROM profiles
        WHERE id::text = (storage.foldername(name))[1]
          AND caretaker_id = auth.uid()
      )
      OR EXISTS (
        SELECT 1 FROM profiles
        WHERE id = auth.uid()
          AND caretaker_id::text = (storage.foldername(name))[1]
      )
    )
  );
