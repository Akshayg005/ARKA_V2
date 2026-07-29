# Voice, identity and the care relationship

Engineering notes for the features added in migration `010`: profile photos,
structured emergency contacts, biometric consent, the caretaker→album relation
bridge, and Saathi.

---

## 1. Why the relation bridge exists

Before this work, "relation" lived in two places that never met:

| Column | Meaning | Read by |
|---|---|---|
| `profiles.care_relationship` | What a caretaker declared themselves to be | The caretaker's dashboard |
| `people.relationship` | What face recognition says out loud | `/api/recognize` |

A caretaker's own face was never in the patient's album, so a patient asking
*"who is this"* could not be told *"your daughter"* — the system knew it and had
no path to say it.

`people.linked_profile_id` is that path. An album row may now stand for a real
account, keyed uniquely on `(patient_id, linked_profile_id)`.

```
caretaker claims patient
        │
        ├─ profiles.care_relationship = "Daughter"      (dashboard)
        │
        └─ people row  ──────────────────────────────►  (spoken aloud)
             name           = caretaker.full_name
             relationship   = "Daughter"
             linked_profile_id = caretaker.id
             face_embedding ◄── embedded from their signup photo
```

Editing the relation re-syncs both. Releasing a patient deletes the album row,
and `face_embeddings` cascades from `people`, so the biometric data goes with
it.

### Failure behaviour

Enrolment must never cost a caretaker their assignment. `syncCaretakerIntoAlbum`
returns a reason instead of throwing:

| `face_enrolment.reason` | Meaning |
|---|---|
| `ENROLLED` | Face embedded and stored |
| `ENROLLED_DUPLICATE` | Stored, but another album entry already wears this face — see `duplicateOf` |
| `ALREADY_ENROLLED` | Skipped; this entry already had an embedding |
| `NO_CONSENT` | Account has not agreed to face enrolment, or withdrew |
| `NO_PHOTO` | No `avatar_path` on the account |
| `PHOTO_UNREADABLE` | Storage returned nothing |
| `NO_FACE_DETECTED` | ML service found no face in the photo |
| `ML_UNAVAILABLE` | Inference service unreachable |
| `STORE_FAILED` | Embedding insert failed |

In every case the link itself stands.

---

## 2. Face data: what is stored and what is not

**Decision: pgvector with defence in depth, not column-level encryption.**

An encrypted `embedding` column cannot be searched by the `ivfflat` cosine
index — ANN search needs plaintext vectors. The controls are therefore:

- Supabase encrypts at rest at the storage layer (AES-256)
- Matching runs server-side; embeddings never appear in any client response,
  including the data export
- RLS scopes `face_embeddings` per patient
- Consent is recorded before enrolment, and is revocable
- Every match and every read of sensitive fields is written to `pii_access_log`

Be precise in any compliance conversation: *"encrypted at rest"* here means
storage-layer, not application-layer. If a requirement ever demands the latter,
the viable route is ciphertext `bytea` plus a linear scan — a patient's album is
tens of people, not millions, so O(n) is genuinely affordable at this scale.

**Raw images.** Profile photos are downscaled to 512px client-side, which also
strips EXIF (camera files carry GPS; a patient's home coordinates should not be
uploaded by accident). A copy is kept in `faces/` alongside each embedding
because the existing recognition flow records a `source_image_path`.

---

## 3. Saathi

Named for the Hindi for *partner*. Two stages, the same shape as a desktop
wake-word loop, adapted to browser constraints:

```
idle ──"hey saathi"──► waking ──"yes?"──► listening ──► working ──► idle
  └────────────── hold the mic button ───────┘
```

### Browser constraints worth knowing

- `SpeechRecognition` **stops itself** after a few seconds of silence. "Always
  listening" is really "restart it every time it gives up".
- **One recogniser at a time** owns the microphone, so the wake listener stands
  down before the command listener starts, and restarts after.
- Restarts back off and **give up after 12 consecutive failures**. Without this
  a broken microphone spins a hot loop.
- **Firefox has no `SpeechRecognition`.** The UI degrades to the buttons.
- Chrome **streams audio to Google**. This is disclosed in Settings, and is why
  the wake word defaults to **off**.

### The dictionary

`voice_intents` is data. New phrasings ship by inserting rows — no deployment.

| Column | Purpose |
|---|---|
| `intent_key` | Stable identifier |
| `phrases` | Trigger phrasings; `{slot}` captures free text |
| `target_feature` | Handler the client dispatches to |
| `slot_name` | Name of the captured value, e.g. `object` |
| `speak_on_start` | Said immediately on match, before the camera warms up |
| `required_role` | `patient`, `caretaker` or `any` — filtered server-side |
| `required_permissions` | e.g. `{camera}` |
| `priority` | Lower matches first |

Adding a **new `target_feature`** still needs a handler in `Saathi.jsx`. Adding
phrasings for an existing one does not.

Matching (`services/intents.js`) is deliberately forgiving: contractions
expanded, filler words dropped, wake word stripped, substring match. It is pure
and unit-tested — 24 cases.

### Accessibility

Every intent is also a button, running the *same dispatcher*. On a bad day
speaking is the hard thing, and a screen operable only by voice is sometimes not
operable at all. The mic is 132px, the drawer rows are 52px minimum, and a
`help` intent reads the vocabulary aloud from the dictionary itself so it can
never drift from what works.

---

## 4. API delta

| Endpoint | Change |
|---|---|
| `POST /api/auth/signup` | Requires `avatar`; requires `emergency_contact_name`/`_phone` **for patients only** |
| `PATCH /api/profile` | Accepts `bio`, `date_of_birth`, `address`, split emergency contact, `avatar` |
| `POST /api/profile/face-consent` | Grant or withdraw biometric consent |
| `GET /api/profile/export` | Full data export (embeddings described, never emitted) |
| `DELETE /api/profile/face-data` | Erase biometric records, keep the account |
| `DELETE /api/profile` | Close the account |
| `GET /api/voice/intents` | Role-scoped dictionary, ETag-cached |
| `POST /api/patients/:id/claim` | Also writes the relation through; returns `face_enrolment` |
| `PATCH /api/patients/:id/care` | Re-syncs the album entry |
| `DELETE /api/patients/:id/claim` | Removes the album entry and its embeddings |
| `POST /api/recognize` | Now returns `face_count` and `ambiguous` |

**Role is not in the JWT.** `authMiddleware` derives it from `profiles` on every
request. Putting it in the token would force-log-out every existing user and
make role changes take up to an hour to propagate.

---

## 5. Deployment checklist

**No new environment variables or secrets.** Speech recognition is browser-native
(no API key), and face matching reuses `ML_SERVICE_URL` / `ML_SERVICE_TOKEN`.

- [ ] Run `supabase/migrations/010_identity_media_and_voice.sql`
- [ ] Confirm the `avatars` bucket exists and is **private**
- [ ] Confirm the ML service is reachable, or expect `ML_UNAVAILABLE` on linking
- [ ] Check the checkout path is **ASCII-only**, or set `ML_TEMP_DIR`. OpenCV
      cannot open paths containing non-ASCII characters, and the failure
      surfaces as "no face detected" on every request rather than as a path
      error. The service logs a warning and falls back to the system temp
      directory when it detects this.
- [ ] Serve over **HTTPS** — `getUserMedia` and `SpeechRecognition` both require
      a secure context, so the microphone and camera silently fail on plain HTTP

### Monitoring

Worth alerting on, since each fails quietly:

- `face_enrolment.reason` distribution — a spike in `ML_UNAVAILABLE` means
  linking is silently degrading
- `pii_access_log` write failures (logged to stderr; never fail the request)
- `PROFILE_LOOKUP_FAILED` on login — schema drift between code and database
- `AVATAR_NOT_AN_IMAGE` rate — a spike suggests probing

---

## 6. Backward compatibility

- Every column added in `010` is nullable; nothing was dropped
- `emergency_contact` is still written alongside the split pair, so anything
  still reading the old column stays correct
- The mandatory photo and required emergency contact are enforced **at the
  signup endpoint only**. Accounts that predate this are never forced to
  re-onboard
- No JWT change, so existing sessions survive
- `signup` still accepts the legacy single `emergency_contact` field

---

## 7. Known gaps

- **E2E tests** are not written. Unit and integration coverage exists
  (192 backend, 24 frontend), but no browser-level run of signup → link →
  "who is this".
- **Face-match latency** is unmeasured, and there is no caching layer in front
  of the embedding call.
- **Mid-session permission revocation** is handled for the microphone
  (`not-allowed` → `permission: denied`, wake listener stands down) but the
  camera path relies on `useCamera`'s existing error status.
