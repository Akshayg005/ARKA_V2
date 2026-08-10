import { test as base, expect } from '@playwright/test'

/**
 * Network interception for the E2E suite.
 *
 * Everything the app talks to — Supabase auth, PostgREST, Storage, and the
 * Express backend — is answered here, in the browser, before a packet leaves.
 *
 * The alternative was pointing the suite at a live Supabase project. That
 * sounds more realistic and is worse in practice: the tests then fail when the
 * network is slow, when someone else runs them at the same time, or when a
 * seeded row drifts. None of those failures say anything about SmritiSetu. What the
 * browser does with a given response is the part worth testing, and that is
 * exactly what this preserves.
 */

export const PATIENT = {
    id: '22222222-2222-4222-8222-222222222222',
    email: 'patient@arka.test',
    role: 'patient',
    full_name: 'Pat Ient',
    public_id: 'ARKA-P-K7M2QX',
    phone: '+44 7700 900000',
    caretaker_id: '11111111-1111-4111-8111-111111111111',
    emergency_contact_name: 'Deepa',
    emergency_contact_phone: '+44 7700 900123',
    avatar_path: null,
    face_consent_granted: true
}

export const CARETAKER = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'caretaker@arka.test',
    role: 'caretaker',
    full_name: 'Cara Taker',
    public_id: 'ARKA-C-99ZZ11',
    phone: '+44 7700 900999',
    avatar_path: null
}

const PERSON = {
    id: '55555555-5555-4555-8555-555555555555',
    patient_id: PATIENT.id,
    name: 'Deepa (daughter)',
    relationship: 'Daughter',
    notes: 'Visits on Sundays.',
    is_emergency_contact: true
}

const MEDICATION = {
    id: '77777777-7777-4777-8777-777777777777',
    patient_id: PATIENT.id,
    name: 'Donepezil',
    dosage: '5mg',
    times: ['08:00', '20:00'],
    is_active: true,
    instructions: 'One tablet after breakfast.'
}

const SAFE_ZONE = {
    id: '66666666-6666-4666-8666-666666666666',
    patient_id: PATIENT.id,
    name: 'Home',
    center_lat: 19.0596,
    center_lng: 72.8295,
    radius_meters: 200,
    is_active: true
}

const OBJECT_DESCRIPTION = {
    id: '88888888-8888-4888-8888-888888888888',
    patient_id: PATIENT.id,
    object_label: 'bottle',
    custom_description: 'Your blood pressure medicine.',
    importance_level: 5
}

const VOICE_INTENTS = [
    {
        intent_key: 'who_is_this',
        phrases: ['who is this', 'who is that'],
        target_feature: 'recognize',
        required_role: 'patient',
        required_permissions: [],
        priority: 10
    },
    {
        intent_key: 'call_family',
        phrases: ['call my daughter', 'call family'],
        target_feature: 'contacts',
        required_role: 'patient',
        required_permissions: [],
        priority: 20
    }
]

/**
 * The default response for each backend endpoint.
 *
 * Keys are matched as `METHOD /path` with a leading-prefix match, so a route
 * carrying an id still resolves. A test overrides any of these through
 * `arka.onApi()` rather than by re-declaring the whole table.
 */
function defaultApiRoutes() {
    return {
        'GET /api/health': { status: 'healthy', version: '2.0.0' },

        // The signup photo gate. Defaults to "a face was found" so the ordinary
        // signup path works; tests that care override it with a rejection or an
        // outage.
        'POST /api/auth/check-face': { success: true, face_count: 1 },

        // Password reset. Defaults are the happy path; tests that care about a
        // rejection override the step they are exercising.
        'POST /api/auth/forgot-password': {
            message: 'We have sent a 6-digit code to that address.',
            email: PATIENT.email
        },
        'POST /api/auth/verify-reset-code': {
            message: 'Code accepted.',
            reset_token: 'e2e-reset-token'
        },
        'POST /api/auth/reset-password': {
            message: 'Your password has been changed. You can sign in with it now.'
        },
        'GET /api/profile': { profile: PATIENT },
        'PATCH /api/profile': { profile: PATIENT },
        'GET /api/profile/export': { profile: PATIENT, people: [PERSON] },
        'POST /api/profile/face-consent': { granted: true },

        'GET /api/people': { people: [PERSON] },
        'POST /api/people': { person: PERSON },
        'PUT /api/people': { person: PERSON },
        'DELETE /api/people': { message: 'Person deleted' },

        // The roster carries the relationship and notes the dashboard renders
        // to identify who a patient is.
        'GET /api/patients': {
            patients: [{
                ...PATIENT,
                care_relationship: 'Daughter',
                care_notes: 'Prefers to be called Pat.',
                care_started_at: '2026-01-01T00:00:00.000Z'
            }]
        },
        'GET /api/patients/lookup': {
            patient: {
                ...PATIENT,
                avatar_url: null,
                age: 78,
                phone_hint: '••• ••• 21'
            },
            already_in_your_care: false,
            caretaker_count: 0
        },

        // Reminders: empty by default, so a dashboard render does not depend on
        // any being scheduled, and nothing is ever spoken during a test run.
        'GET /api/reminders': { reminders: [] },
        'GET /api/reminders/due': { reminders: [] },

        // Longer than 'GET /api/patients', so the prefix matcher picks this
        // over the roster for the per-patient feed.
        [`GET /api/patients/${PATIENT.id}/activity`]: {
            locations: [{
                id: 'loc-1',
                lat: 19.0596,
                lng: 72.8295,
                accuracy: 12,
                created_at: new Date().toISOString()
            }],
            current_location: {
                id: 'loc-1',
                lat: 19.0596,
                lng: 72.8295,
                accuracy: 12,
                created_at: new Date().toISOString()
            },
            in_safe_zone: 'Home',
            safe_zones: [SAFE_ZONE],
            open_breaches: [],
            medications: [{
                id: 'dose-1',
                scheduled_time: '08:00',
                status: 'taken',
                medications: { name: 'Donepezil', dosage: '5mg' }
            }],
            recognitions: [{
                id: 'rec-1',
                matched: true,
                created_at: new Date().toISOString(),
                people: { name: 'Deepa (daughter)' }
            }],
            other_caretakers: [],
            unavailable: []
        },
        'POST /api/patients': { patient: PATIENT },
        'PATCH /api/patients': { patient: PATIENT },
        'DELETE /api/patients': { message: 'Released' },

        'GET /api/medications/schedule': {
            schedule: [
                { ...MEDICATION, scheduled_time: '08:00', status: 'taken' },
                { ...MEDICATION, scheduled_time: '20:00', status: 'pending' }
            ]
        },
        'GET /api/medications/adherence': { adherence: { taken: 12, missed: 2, rate: 0.86 } },
        'GET /api/medications': { medications: [MEDICATION] },
        'POST /api/medications': { medication: MEDICATION },
        'PUT /api/medications': { medication: MEDICATION },
        'DELETE /api/medications': { message: 'Stopped' },

        'GET /api/objects': { descriptions: [OBJECT_DESCRIPTION] },
        'POST /api/objects': { description: OBJECT_DESCRIPTION },
        'DELETE /api/objects': { message: 'Removed' },

        'GET /api/geofence/zones': { zones: [SAFE_ZONE] },
        'POST /api/geofence/zones': { zone: SAFE_ZONE },
        'DELETE /api/geofence/zones': { message: 'Zone deleted' },
        'POST /api/geofence/check-location': { in_safe_zone: true, current_zone: 'Home' },
        'GET /api/geofence/breaches': { breaches: [] },
        'PATCH /api/geofence/breaches': { breach: {} },
        'GET /api/geofence/history': { history: [] },

        'GET /api/sos': { alerts: [] },
        'POST /api/sos': { alert: { id: 'sos-1', status: 'active' } },
        'PATCH /api/sos': { alert: { id: 'sos-1', status: 'acknowledged' } },

        'GET /api/memories': { memories: [] },
        'POST /api/memories': { memory: { id: 'mem-1' } },
        'DELETE /api/memories': { message: 'Deleted' },

        'GET /api/voice/intents': { intents: VOICE_INTENTS, locale: 'en' },

        'POST /api/activity': { event: { id: 'act-1' } },
        'GET /api/activity/trend': { patient_id: PATIENT.id, days: [] },
        'GET /api/activity': {
            date: new Date().toISOString().slice(0, 10),
            patient_id: PATIENT.id,
            events: [
                {
                    id: 'act-1',
                    event_type: 'medication',
                    summary: 'Took Donepezil (5mg)',
                    detail: {},
                    event_time: '08:05'
                },
                {
                    id: 'act-2',
                    event_type: 'voice_command',
                    summary: 'Asked: “where are my glasses”',
                    detail: {},
                    event_time: '14:20'
                }
            ],
            groups: [
                { type: 'medication', label: 'Medicines', count: 1, events: [] },
                { type: 'voice_command', label: 'Asked Saathi', count: 1, events: [] }
            ],
            totals: { all: 2, medication: 1, voice_command: 1 },
            first_at: '08:05',
            last_at: '14:20'
        },

        'POST /api/recognize': {
            matched: true,
            person: PERSON,
            confidence: 0.91,
            distance: 0.19
        },
        'GET /api/recognize/logs': { logs: [] },

        'POST /api/ml/register': { message: 'Face registered', embedding_id: 'emb-1' },
        'POST /api/ml/upload-voice': { memory: { id: 'mem-1' } },
        'POST /api/ml/detect-objects': {
            objects: [
                { label: 'bottle', confidence: 0.93, custom_description: 'Your blood pressure medicine.' },
                { label: 'cup', confidence: 0.71 }
            ],
            count: 2
        },

        'POST /api/upload/signed-url': {
            signedUrl: 'https://e2e-test.supabase.co/storage/v1/upload/sign/faces/x',
            path: `${PATIENT.id}/photo.jpg`,
            token: 'upload-token'
        },
        'POST /api/upload/confirm': {
            signedUrl: 'https://e2e-test.supabase.co/storage/v1/object/sign/faces/x',
            path: `${PATIENT.id}/photo.jpg`
        },
        'GET /api/upload/download-url': {
            signedUrl: 'https://e2e-test.supabase.co/storage/v1/object/sign/voices/x'
        }
    }
}

/** A 1x1 transparent PNG, for any request that expects image bytes back. */
const PIXEL_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
)

/** base64url, without the padding a JWT must not carry. */
function b64url(value) {
    return Buffer.from(JSON.stringify(value))
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
}

/**
 * A structurally valid, unsigned JWT.
 *
 * auth-js decodes the access token locally inside `setSession()` to read its
 * expiry, and throws AuthInvalidJwtError on anything that is not three
 * base64url segments. An opaque string therefore breaks sign-in before a single
 * assertion runs. Nothing verifies the signature here, so a fixed placeholder
 * is enough — this is a shape requirement, not a security one.
 */
export function makeJwt(profile) {
    const now = Math.floor(Date.now() / 1000)
    const header = b64url({ alg: 'HS256', typ: 'JWT' })
    const payload = b64url({
        sub: profile.id,
        email: profile.email,
        role: 'authenticated',
        user_role: profile.role,
        aud: 'authenticated',
        iat: now,
        exp: now + 60 * 60 * 24,
        app_metadata: { provider: 'email' },
        user_metadata: { role: profile.role, full_name: profile.full_name }
    })
    return `${header}.${payload}.e2e-not-a-real-signature`
}

/** Recover which fixture user a bearer token belongs to, by its subject claim. */
function profileFromToken(authorizationHeader) {
    const token = (authorizationHeader || '').replace(/^Bearer\s+/i, '')
    const [, payload] = token.split('.')
    if (!payload) return null
    try {
        const claims = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'))
        return [PATIENT, CARETAKER].find(p => p.id === claims.sub) || null
    } catch {
        return null
    }
}

function sessionFor(profile) {
    return {
        access_token: makeJwt(profile),
        refresh_token: `e2e-refresh-token-${profile.role}`,
        token_type: 'bearer',
        expires_in: 3600,
        // Far enough out that the client never tries to refresh mid-test.
        expires_at: Math.floor(Date.now() / 1000) + 60 * 60 * 24,
        user: {
            id: profile.id,
            aud: 'authenticated',
            role: 'authenticated',
            email: profile.email,
            email_confirmed_at: '2026-01-01T00:00:00Z',
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
            app_metadata: { provider: 'email' },
            user_metadata: { role: profile.role, full_name: profile.full_name },
            identities: []
        }
    }
}

/**
 * The controller a test uses to shape the mocked world.
 */
class MockBackend {
    constructor(page) {
        this.page = page
        this.apiRoutes = defaultApiRoutes()
        this.overrides = new Map()
        this.tables = {
            profiles: [PATIENT, CARETAKER],
            people: [PERSON],
            medications: [MEDICATION],
            safe_zones: [SAFE_ZONE],
            object_descriptions: [OBJECT_DESCRIPTION],
            sos_alerts: [],
            voice_memories: [],
            geofence_breaches: []
        }
        this.currentProfile = null
        /** Every backend call the app made, for assertions about side effects. */
        this.calls = []
    }

    /** Override one endpoint. `handler` may be a body object or a function. */
    onApi(key, handler) {
        this.overrides.set(key, handler)
    }

    /** Make an endpoint fail, so a test can assert the UI's error path. */
    failApi(key, status = 500, body = { error: 'Something went wrong', code: 'INTERNAL_ERROR' }) {
        this.overrides.set(key, { __status: status, ...body })
    }

    /** Calls recorded for a given `METHOD /path` prefix. */
    callsTo(prefix) {
        return this.calls.filter(c => `${c.method} ${c.path}`.startsWith(prefix))
    }

    _resolveApi(method, path) {
        const key = `${method} ${path}`
        for (const source of [this.overrides, new Map(Object.entries(this.apiRoutes))]) {
            if (source.has(key)) return source.get(key)
        }
        // Longest matching prefix, so `/api/people/<id>` falls back to `/api/people`.
        let best = null
        let bestLength = -1
        for (const source of [this.overrides, new Map(Object.entries(this.apiRoutes))]) {
            for (const [routeKey, value] of source) {
                const [routeMethod, routePath] = routeKey.split(' ')
                if (routeMethod !== method) continue
                if (path.startsWith(routePath) && routePath.length > bestLength) {
                    best = value
                    bestLength = routePath.length
                }
            }
            if (best !== null) return best
        }
        return null
    }

    async install() {
        const page = this.page

        // The app is served from 127.0.0.1:4173 but calls the API on
        // localhost:3001, so every request here is cross-origin. Playwright's
        // route.fulfill does not add CORS headers, and Chromium still enforces
        // them on an intercepted response — so without these the browser
        // refuses to let the page read the body and fetch rejects with a bare
        // "Failed to fetch".
        //
        // JSON requests hid this for a long time: they trigger a preflight,
        // which the catch-all below answers, and the retry logic in api.js
        // masked the rest. A multipart POST is a "simple" request with no
        // preflight, so the face check was the first call to fail outright —
        // and it failed as "we could not check", which is exactly the state
        // that silently accepts any photo.
        const CORS_HEADERS = {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Max-Age': '600'
        }

        /** route.fulfill, with the headers a real CORS-enabled backend sends. */
        const fulfill = (route, response = {}) => route.fulfill({
            ...response,
            headers: { ...CORS_HEADERS, ...(response.headers || {}) }
        })
        this._fulfill = fulfill

        // ---- Supabase auth -------------------------------------------------
        await page.route('**/auth/v1/**', async route => {
            const url = new URL(route.request().url())
            const method = route.request().method()

            // Which user a request is for is carried by the bearer token, so a
            // caretaker session and a patient session stay distinct.
            const auth = route.request().headers()['authorization'] || ''
            const profile = profileFromToken(auth) || this.currentProfile || PATIENT

            if (url.pathname.endsWith('/token')) {
                return fulfill(route, { json: sessionFor(profile) })
            }
            if (url.pathname.endsWith('/user')) {
                if (method === 'GET' && !auth) {
                    return fulfill(route, { status: 401, json: { message: 'invalid claim' } })
                }
                return fulfill(route, { json: sessionFor(profile).user })
            }
            if (url.pathname.endsWith('/logout')) {
                return fulfill(route, { status: 204, body: '' })
            }
            if (url.pathname.endsWith('/signup')) {
                return fulfill(route, { json: sessionFor(profile) })
            }
            return fulfill(route, { json: {} })
        })

        // ---- Supabase PostgREST -------------------------------------------
        await page.route('**/rest/v1/**', async route => {
            const url = new URL(route.request().url())
            const table = url.pathname.split('/rest/v1/')[1]?.split('?')[0]
            const rows = this.tables[table] || []

            // PostgREST filters arrive as `?id=eq.<value>`. Only the equality
            // filters the app actually uses are honoured.
            let filtered = rows
            for (const [key, value] of url.searchParams) {
                if (key.startsWith('select') || key.startsWith('order') || key === 'limit') continue
                if (value.startsWith('eq.')) {
                    const wanted = value.slice(3)
                    filtered = filtered.filter(r => String(r[key]) === wanted)
                }
            }

            // `.single()` asks for one object rather than an array.
            const wantsSingle = (route.request().headers()['accept'] || '')
                .includes('vnd.pgrst.object')

            if (wantsSingle) {
                if (filtered.length === 0) {
                    return fulfill(route, {
                        status: 406,
                        json: { code: 'PGRST116', message: 'No rows found' }
                    })
                }
                return fulfill(route, { json: filtered[0] })
            }

            return fulfill(route, { json: filtered })
        })

        // ---- Supabase Storage ---------------------------------------------
        await page.route('**/storage/v1/**', async route => {
            const url = route.request().url()
            if (url.includes('/sign/') || url.includes('createSignedUrl')) {
                return fulfill(route, {
                    json: { signedURL: '/storage/v1/object/public/avatars/x.png' }
                })
            }
            return fulfill(route, {
                status: 200,
                contentType: 'image/png',
                body: PIXEL_PNG
            })
        })

        // ---- The Express backend -------------------------------------------
        await page.route('**/api/**', async route => {
            const request = route.request()
            const url = new URL(request.url())
            const method = request.method()
            const path = url.pathname

            // Preflight. Answered before anything is recorded — an OPTIONS is
            // the browser asking permission, not the app making a call, and
            // counting it would double every JSON request in `calls`.
            if (method === 'OPTIONS') {
                return fulfill(route, { status: 204, body: '' })
            }

            let postData = null
            try {
                postData = request.postDataJSON()
            } catch {
                postData = request.postData()
            }
            this.calls.push({ method, path, query: url.search, body: postData })

            const handler = this._resolveApi(method, path)

            if (handler === null) {
                return fulfill(route, {
                    status: 404,
                    json: { error: 'Endpoint not mocked', code: 'NOT_MOCKED', path }
                })
            }

            const body = typeof handler === 'function'
                ? await handler({ method, path, url, body: postData })
                : handler

            const { __status, ...rest } = body || {}
            return fulfill(route, {
                status: __status || (method === 'POST' ? 201 : 200),
                json: rest
            })
        })

        // ---- Anything else -------------------------------------------------
        // Google Fonts and Maps are third-party and slow; nothing asserted here
        // depends on them, and letting them through makes runs flaky.
        await page.route(
            /fonts\.(googleapis|gstatic)\.com|maps\.googleapis\.com/,
            route => fulfill(route, { status: 200, body: '', contentType: 'text/css' })
        )
    }

    /**
     * Put a signed-in session for `profile` into storage before the app boots.
     *
     * The seeding is deliberately once-per-tab. An unguarded init script runs
     * again on every navigation, which would silently re-sign-in a user who had
     * just signed out — making a sign-out test incapable of failing. The marker
     * lives in sessionStorage because that survives navigation within the tab
     * but not the tab itself, which is exactly the lifetime wanted here.
     */
    async signIn(profile) {
        this.currentProfile = profile
        const session = sessionFor(profile)

        await this.page.addInitScript(
            ({ key, value, marker }) => {
                if (window.sessionStorage.getItem(marker)) return
                window.sessionStorage.setItem(marker, '1')
                window.localStorage.setItem(key, value)
            },
            {
                key: 'sb-e2e-test-auth-token',
                value: JSON.stringify(session),
                marker: '__arka_e2e_session_seeded'
            }
        )
    }

    /** True when a session is present in storage. */
    async isSignedIn() {
        return this.page.evaluate(
            () => window.localStorage.getItem('sb-e2e-test-auth-token') !== null
        )
    }

}

export const test = base.extend({
    arka: async ({ page }, use) => {
        const backend = new MockBackend(page)
        await backend.install()
        await use(backend)
    },

    /** A page already signed in as a patient. */
    patientPage: async ({ page, arka }, use) => {
        await arka.signIn(PATIENT)
        await use(page)
    },

    /** A page already signed in as a caretaker. */
    caretakerPage: async ({ page, arka }, use) => {
        await arka.signIn(CARETAKER)
        await use(page)
    }
})

export { expect }
export const FIXTURES = { PATIENT, CARETAKER, PERSON, MEDICATION, SAFE_ZONE, OBJECT_DESCRIPTION }
