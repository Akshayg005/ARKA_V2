# *SmritiSetu* (स्मृतिसेतु) — Alzheimer's Recognition & Knowledge Assistant

**A memory-care companion for people living with Alzheimer's, and for the people who look after them.**

SmritiSetu replaces the things this illness takes away first — recognising a face,
remembering whether the morning pill was taken, recalling a phone number — with
software that holds them instead. The patient's screen asks for one decision at
a time in plain words. The caretaker's screen holds everything else.

<div align="center">

`Face recognition` · `Voice memories` · `Medication safety` · `One-tap calling` · `Safe zones` · `Instant SOS`

**894 tests** · **WCAG AA throughout** · **Row-level security on every table** · **One command to run**

</div>

---

## Quick start

```bash
git clone <your-repo-url> && cd SmritiSetu
npm start
```

That is the whole thing. `npm start` checks prerequisites, seeds `.env` files
from their examples, installs dependencies, launches all three services, waits
for each to report healthy, and shuts the stack down cleanly on Ctrl-C.

| Command | What it does |
|---------|--------------|
| `npm start` | Start ml-service, backend and frontend |
| `npm run check` | Verify the environment and exit without starting |
| `npm stop` | Free the ports from a previous run |
| `npm run start:no-ml` | Skip the ML service (recognition returns 503) |
| `npm run reinstall` | Force a dependency reinstall first |
| `npm test` | Run the backend test suite |

Run `npm run check` first — it names exactly which keys are missing before
anything tries to boot.

**Other ways to start the same thing**

| Platform | Command |
|----------|---------|
| Windows — PowerShell, cmd, or double-click | `start.cmd` |
| macOS, Linux, WSL, Git Bash | `./start.sh` |
| Anywhere with Node | `npm start` |

All three run `scripts/start.mjs`, so behaviour is identical everywhere.

> **If `./start.sh` opens a text editor instead of running**, you are in
> PowerShell or cmd — those shells do not execute `.sh` files. Use `npm start`
> or `start.cmd` there.

Ports are overridable: `WEB_PORT=3000 API_PORT=4000 npm start`.
Logs stream to `.logs/`.

<details>
<summary>Manual setup (if you would rather not use the launcher)</summary>

```bash
# 1. Supabase — see "Database setup" below

# 2. Backend
cd backend && cp .env.example .env   # fill in your keys
npm install && npm run dev

# 3. ML service
cd ml-service && cp .env.example .env
python -m venv .venv && source .venv/bin/activate   # Windows: .venv/Scripts/activate
pip install -r requirements.txt
python -m uvicorn app.main:app --port 8000

# 4. Frontend
cd frontend && cp .env.example .env
npm install && npm run dev
```

Then open <http://localhost:5173>.
</details>

---

## Why this exists

Alzheimer's does not take everything at once. It takes things in an order, and
that order is oddly consistent: recalling a name goes early, recognising a face
goes late. Remembering *whether* you did something goes early; recognising the
thing itself goes late. Numbers go early. Faces go last.

Almost every piece of SmritiSetu is built on that asymmetry.

- The call list is **faces**, not names, because tapping a face still works long
  after dialling a number does not.
- The medicine screen answers **"did I already?"** rather than asking the
  patient to remember, because that specific question is the one that causes
  double doses.
- Object notes turn *"that is a bottle"* into *"that is your blood pressure
  medicine, one tablet after breakfast"* — recognition the person can still do,
  carrying information they cannot.

The second design constraint is **honesty**. Software that reassures falsely is
worse than software that says nothing, because a person in trouble stops looking
for help. When no caretaker is assigned, the SOS screen says so and offers the
emergency contact instead of claiming help is coming.

---

## Features

### For patients

| Feature | How it works |
|---------|--------------|
| **Face recognition** | Camera capture → ArcFace 512-d embedding → pgvector cosine search scoped to that patient. Results are tiered: ≥80% says *"This is…"*, 60–79% says *"This might be…"*, below that reports no match rather than guessing. |
| **Voice memories** | Each person carries a recording made by someone who knows them. It plays the moment they are recognised, through a one-hour signed URL. |
| **Medicines** | A dose appears only when it is actually due, with one button: *I took it*. Once recorded the screen says *you have taken your medicine today* — answering "did I already?" without anyone having to remember. Pressing twice cannot log two doses. |
| **Spoken reminders** | A caretaker schedules a sentence for a date and time; the patient's own device reads it aloud when the moment arrives, and shows it as well. Never spoken late — anything more than 90 minutes stale is left unsaid, because *"your daughter arrives at five"* delivered at seven is not a late reminder but a false one. |
| **Voice navigation** | Patients can speak commands like *"call someone"*, *"my medicines"*, or *"go home"* to navigate the app instantly. This relies on natural language intents rather than making them search for buttons. |
| **One-tap calling** | The call list is faces. Tap a person, the phone dials. Emergency contacts pin to the top, and the order never shifts, because people navigate by position once they learn it. |
| **Object recognition** | YOLOv8 names everyday objects aloud through the Web Speech API, using the caretaker's own wording for that patient's belongings. |
| **SOS** | One button shares location and alerts the caretaker over Supabase Realtime — browser notification, sound, in-app toast. Works when location is denied. Tells the truth when nobody is assigned. |
| **Safe-zone check-in** | Location is reported quietly in the background while the app is open. The patient is never shown a "geofence status"; the caretaker is the one who acts. |
| **Calm interface** | 88px-minimum targets, one decision per screen, plain words. The home screen names the day. Nothing blinks or counts down. |

### For caretakers

| Feature | How it works |
|---------|--------------|
| **Live dashboard** | Real-time SOS feed with connection indicator, acknowledge/resolve flow, and a map of alert locations. |
| **Daily activity timeline** | An append-only, chronological record of the patient's day: what they asked Saathi, who they recognised, whether they took their medicine, and when they went out. It answers *"how was today?"* without scattering the facts across five different tables. |
| **Known faces** | Add a person, upload a photo, record a voice memory in-browser. Embedding registration happens on save. |
| **Care plan** | Medicines, safe zones and object notes for one patient in one place — care work is per-person, not per-feature. |
| **Medicine schedule** | Add a medicine with its times; it appears on the patient's screen when due. A 14-day adherence strip shows at a glance which days went wrong. |
| **Reminders** | Write what the patient should hear and when. Each one reports back whether it was spoken and whether they confirmed hearing it, so *"scheduled"*, *"said aloud"* and *"heard"* stay three different facts. Correcting the time speaks it again rather than silently cancelling it. |
| **Safe zones** | Tap a map to place a zone and choose how far the patient may go. Leaving it raises an alert with a directions link. Repeat alerts are suppressed for ten minutes so one walk is not twenty notifications. |
| **Adding a patient** | By their SmritiSetu ID, not by name — an ID identifies exactly one person, while a name search returned strangers who happened to share one. The photo, first name and age come back so you can confirm it is who you meant before claiming them; nothing else about them is disclosed. |
| **Multiple caretakers** | Care is rarely a one-person job. Siblings and professional carers can all link to the same patient, each maintaining their own relationship and private notes. |
| **Profile & relationships** | Record how you are related to each patient — daughter, neighbour, professional carer — plus private notes only you can see. |
| **Recognition log** | Every attempt, matched or not, with confidence and timestamp. |

### Identity

Every account carries a short, speakable code: **`ARKA-P-K7M2QX`** for patients,
**`ARKA-C-9WDTRF`** for caretakers.

UUIDs cannot be read down a phone line, and two patients named "Margaret" are
indistinguishable in a list. The alphabet deliberately omits **I, O, 0 and 1** —
this gets dictated aloud, and those four are exactly where that goes wrong. One
tap copies it.

---

## Design decisions worth knowing

- **A dose can never be logged twice.** Doses are keyed
  `(medication, date, time-slot)` with a database unique constraint, and the API
  reports a repeat press as *success*, not an error. Forgetting you pressed the
  button is the expected behaviour of this illness, not an edge case.
- **Times are patient-local, never timestamps.** Medication times are `HH:MM`
  strings and doses are keyed by a calendar date, both supplied by the patient's
  own device. A server in another timezone cannot shift an 08:00 dose into the
  previous day. The same applies to daily activity events.
- **A dose is not "missed" the minute it is late.** The window opens 30 minutes
  early and stays open 90 minutes after. Nagging at 08:01 about an 08:00 dose is
  how a person learns to ignore the screen.
- **Multiple caretakers per patient.** Care relationships are modeled many-to-many,
  so siblings or a team of carers can jointly manage a care plan, each seeing their
  own relationship to the patient.
- **Activity is append-only.** The timeline of what a patient did is read-only for caretakers. 
  A carer cannot quietly rewrite the account of a day that a doctor or family member may later need to rely on.
- **The SOS never lies.** If no caretaker is assigned, the alert is still
  recorded but the screen says nobody will receive it and offers the emergency
  contact to call.
- **Signing out always works.** Server revocation is best-effort; clearing the
  device is unconditional. A backend hiccup can never trap someone in a session.
- **Two audiences, two physics.** The same palette and data, rendered as calm
  and enormous for the patient, dense and capable for the caretaker.

---

## Architecture

```
frontend/     React 18 + Vite          ── camera capture, patient & caretaker UI
   │  /api proxied to backend in dev
backend/      Node 18 + Express        ── auth, authorisation, persistence, orchestration
   │                                      the only tier holding the service-role key
ml-service/   Python + FastAPI         ── stateless inference only, no DB access
supabase/     PostgreSQL + pgvector    ── RLS on every table, private storage buckets
```

The ML service is deliberately dumb: give it an image, get back an embedding or
a label list. Every authorisation decision and every write happens in the
backend, so the inference tier holds no credentials and no patient data.

| Layer | Technology |
|-------|------------|
| Frontend | React 18, Vite 5, React Router 6 |
| Backend | Node.js 18+, Express 4, Zod |
| ML | FastAPI, DeepFace (ArcFace), YOLOv8 |
| Database | Supabase — PostgreSQL + pgvector |
| Auth | Supabase Auth (JWT) |
| Storage | Supabase Storage, private buckets |
| Realtime | Supabase Realtime broadcast |

---

## Security

Health data for a vulnerable population. Treated accordingly.

| Control | Implementation |
|---------|----------------|
| **Row-level security** | Enabled on every table. Access is scoped to a patient and their assigned caretaker(s) via secure care relationships. |
| **Role separation** | `patient` and `caretaker` are enforced by middleware on every route *and* by RLS policies underneath. |
| **Caretaker gating** | Caretaker signup requires an invitation code compared with `timingSafeEqual`. Without `CARETAKER_INVITE_CODE` set, every caretaker signup is refused. |
| **No self-promotion** | Role comes from the server, never from client-controlled signup metadata. A database trigger blocks a profile owner from changing their own role, identifier or care assignment. |
| **Account-takeover defence** | Signing up with an existing email cannot overwrite that account's profile — Supabase's "already registered" signal is detected and nothing is written. |
| **Private storage** | Faces and voices live in private buckets, reached only through signed URLs that expire in one hour, scoped to `patientId/filename` with traversal blocked. |
| **Input validation** | Zod on every body, query parameter and route parameter. Limits clamped, enums pinned, impossible dates (`2026-02-31`) rejected. |
| **Rate limiting** | General budget, plus tighter ones on auth (brute force), ML (expensive), and SOS. |
| **ML service auth** | Shared-secret header between backend and inference service, plus filename sanitisation and an upload size cap. |
| **No error leakage** | Database errors are logged server-side and returned as a generic message — no schema, constraint names or driver text reaches a client. |
| **Safe password resets** | Forgot-password flows handle email existence checks securely server-side, preventing account enumeration. |

> **Deploying?** Set `TRUST_PROXY` to the number of reverse proxies in front of
> the API. Without it, rate limiting buckets every user under the proxy's IP and
> one caller can lock out everyone.

---

## Accessibility

Not decoration — the primary users are elderly and often have reduced vision and
motor control.

- **WCAG AA on every text/background pair**, verified numerically rather than by
  eye — including both stops of every gradient, since a gradient is only as
  accessible as its lightest point. Body copy reaches AAA.
- **88px minimum touch targets** on patient screens; 42px everywhere else.
- **Plain language**: "8:00 in the morning", never "08:00". Colour never carries
  meaning alone — every state is also named in words.
- Full keyboard navigation, visible focus rings, a skip link, live regions for
  async results, and `aria-current` on navigation.
- A password reveal toggle, because typing a password blind is the biggest cause
  of failed sign-ins for this audience.
- Motion respects `prefers-reduced-motion` and collapses to instant.
- Smooth in-page scrolling moves keyboard focus to the destination, not just the
  viewport.

---

## Database setup

1. Create a project at [supabase.com](https://supabase.com).
2. **Database → Extensions** — enable `vector`.
3. **SQL Editor** — run the files in `supabase/migrations/` in numerical order,
   `001` through `019`. Each is idempotent, so a re-run is safe.
4. **Storage** — create two **private** buckets: `faces` and `voices`.
5. **Settings → API** — copy the project URL, anon key and service-role key.
6. **Authentication → URL Configuration** — set **Site URL** to
   `http://localhost:5173` and add `http://localhost:5173/auth/callback` under
   **Redirect URLs**.

> **Step 6 is the one everyone hits.** Supabase ships with a Site URL of
> `http://localhost:3000`, so the link in a confirmation email lands on a port
> nothing is listening on and the browser says *"localhost refused to connect"*.
> The backend also sends an explicit `emailRedirectTo` (see `PUBLIC_APP_URL` in
> `backend/.env`), but Supabase only honours redirect targets on that allow-list.
> When you deploy, set both to your real domain.

> **Migrations 007 and 009 are security-relevant.** 007 stops `role` being read
> from client-controlled signup metadata; 009 extends the same guard to the
> public identifier and care relationship. Do not skip them.

### Schema

| Table | Purpose |
|-------|---------|
| `profiles` | Users, roles, public IDs, contact details |
| `care_relationships` | Multiple caretakers per patient, with role and notes |
| `people` | Known faces, with optional phone for one-tap calling |
| `face_embeddings` | 512-d vectors, multiple photos per person |
| `voice_memories` | Recordings attached to a person |
| `recognition_logs` | Every attempt, matched or not |
| `sos_alerts` | Emergency alerts with location and status |
| `safe_zones` · `geofence_breaches` · `location_history` | Geofencing |
| `medications` · `medication_doses` | Schedule and adherence; doses uniquely keyed per slot |
| `object_descriptions` | Custom copy for a patient's belongings |
| `reminders` | Spoken reminders scheduled by caretakers |
| `activity_events` | Append-only timeline of the patient's day |
| `voice_intents` | Natural language phrases mapped to app navigation |

---

## API

*(Selected routes. All except `/health` and `/auth/*` require a bearer token.)*

| Method | Endpoint | Role | Purpose |
|--------|----------|------|---------|
| GET | `/health` | — | Liveness |
| POST | `/auth/signup` | — | Create account |
| POST | `/auth/login` | — | Sign in |
| POST | `/auth/refresh` | — | Rotate token |
| POST | `/auth/logout` | any | Revoke session |
| GET | `/profile` | any | Own profile |
| PATCH | `/profile` | any | Update own contact details |
| GET | `/people` | any | Known faces |
| POST | `/people` | caretaker | Add a person |
| PUT | `/people/:id` | caretaker | Update a person |
| DELETE | `/people/:id` | caretaker | Remove a person and their files |
| POST | `/recognize` | any | Identify a face |
| GET | `/recognize/logs` | any | Recognition history |
| GET | `/medications/schedule` | any | Today's slots with state |
| POST | `/medications/:id/record` | any | Mark a dose taken (idempotent) |
| GET · POST | `/medications` | any · caretaker | List · add |
| PUT · DELETE | `/medications/:id` | caretaker | Update · stop |
| GET | `/medications/adherence` | any | Per-day taken/expected |
| GET · POST · DELETE | `/objects` | any · caretaker | Object notes |
| GET · POST | `/reminders` | any · caretaker | Spoken reminders: list · schedule |
| PATCH · DELETE | `/reminders/:id` | caretaker | Reschedule · remove |
| GET | `/reminders/due` | any | What the patient's device should say now |
| POST | `/reminders/:id/announced` · `/acknowledge` | any | Said aloud · patient heard it |
| GET | `/patients` | caretaker | Patients in your care |
| GET | `/patients/lookup` | caretaker | Find one patient by their SmritiSetu ID |
| POST | `/patients/:id/claim` | caretaker | Take into care |
| PATCH | `/patients/:id/care` | caretaker | Relationship and notes |
| DELETE | `/patients/:id/claim` | caretaker | Step back from care |
| POST · GET | `/sos` | patient · any | Send · list alerts |
| PATCH | `/sos/:id/acknowledge` · `/resolve` | caretaker | Alert workflow |
| POST · GET · DELETE | `/geofence/zones` | caretaker | Safe zones |
| POST | `/geofence/check-location` | patient | Background check-in |
| GET · PATCH | `/geofence/breaches` | any · caretaker | Breach feed |
| GET | `/geofence/history/:patientId` | any | Location history |
| GET · POST · DELETE | `/memories` | any · caretaker | Voice memories |
| POST · GET | `/upload/*` | any | Signed URLs |
| POST | `/ml/*` | any · caretaker | Detection, face and voice registration |

---

## Testing

```bash
npm test
```

894 tests — 576 backend, 231 frontend, 87 on the inference service. The ones
that matter most:

- **Medication state machine** — every transition between upcoming, due, taken,
  skipped and missed, including grace periods and the guard that a recorded dose
  can never show as due again.
- **Dose idempotency** — a second press, and the race where two requests both
  pass the pre-check, must both report success and leave exactly one record.
- **Privilege boundaries** — caretaker gating; that an existing email cannot
  overwrite a profile; that own-profile updates silently drop role, identifier
  and care assignment.
- **Input validation** — limit clamping, enum filters, impossible dates,
  malformed times, phone numbers that would break a `tel:` link, and
  storage-path traversal.

---

## Project structure

```
SmritiSetu/
├── frontend/
│   └── src/
│       ├── pages/        # Landing, Login, AuthCallback, Profile,
│       │                 # PatientHome, Recognize, ObjectRecognize,
│       │                 # Medicines, Contacts, CaretakerDashboard,
│       │                 # ManagePeople, CarePlan
│       ├── components/   # Navbar, AssignPatient, GoogleMap, ScrollToTop,
│       │   │             # PasswordField, PublicId
│       │   └── care/     # Medications, SafeZones, ObjectNotes
│       ├── hooks/        # useAuth, useCamera, useRealtimeSOS,
│       │                 # usePatientLocation, useSmoothAnchor
│       ├── services/     # api client
│       └── styles/       # design system
├── backend/
│   ├── src/
│   │   ├── routes/       # auth, profile, people, patients, recognize,
│   │   │                 # memories, sos, upload, ml, geofence,
│   │   │                 # medications, objects, reminders, activity, voice
│   │   ├── middleware/   # auth, RBAC, authorization, validation, logging
│   │   ├── services/     # supabase, ml client
│   │   └── utils/        # error handling
│   └── __tests__/        # 576 tests
├── ml-service/app/       # FastAPI inference
├── scripts/start.mjs     # cross-platform launcher (npm start)
├── start.cmd             # Windows entry point
├── start.sh              # macOS / Linux / WSL entry point
└── supabase/migrations/  # 001 → 019
```

---

## Design system

Warm, human and unhurried. This is software people reach for on a difficult day,
so it leans soft — generous corner radii, warm paper tones, gentle depth, and
motion that settles rather than snaps.

| Token | Hex | Usage |
|-------|-----|-------|
| Paper | `#FAF6F0` | Page surface |
| Paper raised | `#FFFDFA` | Cards |
| Ink | `#24201B` | Primary text |
| Ink secondary | `#554F45` | Body copy |
| Clay | `#B4552F` | Brand accent, primary action |
| Clay deep | `#8E3F20` | Accent text on tinted backgrounds |
| Sage | `#46695B` | Safe / resolved |
| Honey | `#8A6218` | Caution, partial match |
| Signal | `#A32E1C` | SOS, destructive |

**Type** — Fraunces for display (variable, with the `SOFT` axis raised so it
reads as handmade rather than clinical), Instrument Sans for interface, IBM Plex
Mono for labels and figures.

**Motion** — entrances settle with a slight overshoot; surfaces lift on hover
and compress on press; the help button carries a slow four-second breath.
In-page links glide; route changes reset scroll instantly. All of it collapses
to instant under `prefers-reduced-motion`.

---

## Known gaps

Documented honestly rather than quietly.

- **SOS idempotency is per-instance.** The 30-second duplicate window lives in
  process memory, so it will not dedupe across multiple backend replicas. The
  *medication* idempotency does not share this weakness — it is enforced by a
  database constraint.
- **Safe-zone checks only run while the app is open.** A true wandering alarm
  needs a native background service; a browser cannot do this reliably.
- **No push notifications when the caretaker's tab is closed.** Realtime alerts
  need the dashboard open. Web Push would close this.
- **Medication reminders are passive.** The patient sees a due dose when they
  open the app; nothing actively pages them at 08:00.
- **No automated frontend tests.** Backend coverage is solid; the UI is verified
  by compiling every route and by hand.

---

## License

MIT — see [LICENSE](LICENSE).

---

<div align="center">

**Made with care, for people who give it.**

</div>
