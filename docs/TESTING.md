# Testing SmritiSetu

SmritiSetu is used by people who cannot always tell you that something is wrong. A
patient who taps "get help" and sees nothing happen may not report it, and may
not try again. That shapes what is tested here and how hard each layer pushes:
the SOS path, the authorization boundaries between one patient's data and
another's, and the accessibility of every screen are treated as correctness
problems, not polish.

## Layers

| Layer | Tool | Where | What it answers |
|---|---|---|---|
| Backend unit + integration | Jest + Supertest | `backend/__tests__/` | Does each route enforce its own rules? |
| Frontend unit | Vitest + Testing Library | `frontend/src/**/__tests__/` | Does each component behave for each role? |
| ML service | pytest | `ml-service/tests/` | Does inference return the right shape, and refuse strangers? |
| End-to-end | Playwright | `e2e/` | Does a real browser get a working app? |
| Link and route crawl | Playwright | `e2e/crawl.spec.js` | Does every link go somewhere real? |
| Visual regression | Playwright | `e2e/visual.spec.js` | Did the UI change without anyone deciding to? |
| Accessibility | axe-core | `e2e/a11y.spec.js` | Can this be used by the people it is for? |
| Load and stress | autocannon | `backend/loadtest/` | Does it hold up at peak, and recover after? |
| Security scan | custom | `security/scan.mjs` | Is anything unsafe about to ship? |
| Production monitoring | custom | `monitoring/probe.mjs` | Is it working right now? |

## Running things

```bash
npm test                  # backend + frontend + ML
npm run test:backend
npm run test:frontend
npm run test:ml
npm run test:coverage

npm run e2e               # the whole browser suite
npm run e2e:navigation    # routes, redirects, link crawl
npm run e2e:forms         # forms, uploads, every-button sweep
npm run e2e:a11y          # axe-core
npm run e2e:visual        # screenshot comparison
npm run e2e:ui            # interactive runner

npm run loadtest          # expected traffic
npm run loadtest:stress   # overload and recovery

npm run security          # fails on high and critical
npm run security:strict   # fails on moderate too

npm run monitor -- --api https://api.example --web https://example
npm run verify            # test + e2e + security, for a release gate
```

First run of the browser suite needs the browser:

```bash
npm run e2e:install
```

The ML suite needs the service's virtualenv. Without it `npm test` skips that
layer and says so rather than failing:

```bash
cd ml-service
python -m venv .venv
.venv/Scripts/pip install -r requirements-dev.txt    # .venv/bin/pip on macOS/Linux
```

## How the suites avoid needing a real Supabase

Three of the layers would otherwise depend on a hosted database, which makes
them slow, flaky, and impossible to run offline or in parallel.

**Backend** — `backend/test-utils/supabaseHarness.js` is an in-memory
implementation of the slice of PostgREST the app uses: filters, ordering,
limits, `single()`, `maybeSingle()`, inserts, upserts and deletes. Tests seed
real tables and assert on real rows, so a route's authorization logic is
genuinely exercised rather than mocked away.

Column defaults are transcribed from `supabase/migrations` into
`COLUMN_DEFAULTS`. This is not a detail: the geofence breach cooldown filters on
`acknowledged = false` for a row it inserted without that column, and without
the default applied the cooldown appears broken when it is not.

**Frontend** — the Supabase client is mocked per test file. `src/test/setup.js`
installs the browser APIs jsdom lacks; SmritiSetu leans on camera, microphone,
geolocation, speech synthesis and speech recognition more than most apps, and
none of them exist in jsdom.

**End-to-end** — `e2e/fixtures/mockBackend.js` intercepts every request in the
browser: Supabase auth, PostgREST, Storage, and the Express API. A test shapes
the world with `arka.onApi()` / `arka.failApi()` and then asserts on
`arka.callsTo()` — the requests the app actually sent, not just what appeared on
screen.

Two things in that fixture are load-bearing and easy to get wrong:

- Access tokens must be **structurally valid JWTs**. `supabase.auth.setSession()`
  decodes the token locally and throws on anything that is not three base64url
  segments, so an opaque string breaks sign-in before any assertion runs.
- The session is seeded **once per tab**, guarded by a `sessionStorage` marker.
  An unguarded `addInitScript` re-runs on every navigation and would silently
  sign a user back in after they signed out — making a sign-out test incapable
  of failing.

## Visual regression

Baselines live in `e2e/visual.spec.js-snapshots/` and are platform-specific
(`-chromium-win32.png`). Rendering differs enough between operating systems that
a baseline captured on Windows will not match one captured on Linux, so CI needs
its own set committed.

Before comparing, the suite freezes the clock, disables animations and
transitions, hides the caret, and stops the loading skeleton's shimmer.
Everything left that can change the image is a real change.

To accept an intended change, review the diff in the HTML report first, then:

```bash
npm run e2e:visual:update
```

## Load testing

`backend/loadtest/server.js` boots the unmodified Express app against the
in-memory harness by pre-populating `require.cache` — no test-only branch in
application code. Numbers are therefore a floor: real latency is this plus the
database. A regression here is unambiguously the app's.

Measured on one Node process, in-memory:

| Scenario | Throughput | Mean | p99 |
|---|---|---|---|
| Health check | ~7,500 req/s | 6ms | 12ms |
| Authenticated read | ~3,600 req/s | 13ms | 21ms |
| Unauthenticated rejection | ~7,900 req/s | 6ms | 9ms |

Throughput stays flat from 100 to 800 concurrent connections; latency rises in
proportion and no request is ever answered incorrectly. What climbs past ~250
connections is socket churn — connections the OS refuses once the accept backlog
saturates. That is one process's capacity limit, not a defect, and the fix is
another instance. The stress profile therefore asserts the things that would
signal a real fault: answers stay correct, throughput does not collapse, and the
process is serving normally again once the flood stops.

## Accessibility

Scans run at WCAG 2.1 AA with nothing suppressed. An exception would need to be
argued for in a comment, and none has been.

Beyond axe, the suite checks the things axe cannot: one `main` landmark and one
`h1` per page, a visible focus indicator, a working skip link, and 44×44 CSS
pixel touch targets — a floor rather than a target for an audience with reduced
fine motor control.

## Security

`npm run security` covers four areas, each with a specific failure in mind:

1. **Dependencies** — `npm audit` across all three package trees, plus
   `pip-audit` if it is installed.
2. **Secrets** — credential patterns across **git-tracked files only**. A local
   `.env` is supposed to hold live credentials; flagging it would train people
   to ignore this scan.
3. **Env hygiene** — `.env` ignored and untracked, and `.env.example` carrying
   placeholders rather than real values.
4. **Configuration** — helmet installed, rate limiting present, body size
   capped, CORS not wildcarded alongside credentials, and the two shared secrets
   (`CARETAKER_INVITE_CODE`, `ML_SERVICE_TOKEN`) actually set and long enough.

HTTP-layer posture — headers, CORS rejection, error-body leakage, auth bypass
attempts, injection-shaped input — is asserted in
`backend/__tests__/security.headers.test.js` so it runs on every commit rather
than only before a release.

## Production monitoring

`monitoring/probe.mjs` runs from `.github/workflows/monitor.yml` every 15
minutes. Each check declares what its failure means for a person using SmritiSetu,
because an alert that says "check 7 failed" tells whoever is woken up nothing
about whether to get out of bed.

Exit codes are the interface: `0` healthy, `1` degraded, `2` someone should be
woken up. Only a `2` opens an incident issue, and an already-open incident is
commented on rather than duplicated for the duration of an outage.

## Adding tests

**A new route** — add an integration spec in `backend/__tests__/`. Seed the
harness, exercise the real router, and cover: the happy path, each authorization
refusal, validation rejections, and a database failure.

**A new page** — add it to `e2e/routes.js`. That one list drives the navigation,
crawl, accessibility and visual suites, so the page is picked up by all four at
once. A route in `App.jsx` that is missing from that list is a route nothing
tests.

**A new column default** — add it to `COLUMN_DEFAULTS` in the harness, or any
route filtering on it will behave differently in tests than in production.
