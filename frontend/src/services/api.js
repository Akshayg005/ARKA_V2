import { getAccessToken } from './supabase';

const API_BASE = import.meta.env.VITE_API_URL || '';

/**
 * Sleep utility for retry backoff.
 */
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Local calendar date as YYYY-MM-DD.
 * Deliberately not toISOString().slice(0,10) — that converts to UTC first, so
 * anyone east of Greenwich late at night, or west of it early in the morning,
 * would get the wrong day and their medication schedule would jump.
 */
export function localDate(d = new Date()) {
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local wall-clock time as HH:MM. */
export function localTime(d = new Date()) {
    const pad = n => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Make an API request with automatic auth, retry, and error handling.
 */
async function request(endpoint, options = {}, retries = 2) {
    const {
        method = 'GET',
        body,
        headers = {},
        isFormData = false,
        ...fetchOptions
    } = options;

    const config = {
        method,
        headers: {
            ...(!isFormData ? { 'Content-Type': 'application/json' } : {}),
            ...headers
        },
        ...fetchOptions
    };

    if (body) {
        config.body = isFormData ? body : JSON.stringify(body);
    }

    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            // Resolved per attempt, not once up front. A retry can outlive the
            // token it started with — most visibly on SOS, which retries three
            // times on the one call a patient most needs to succeed.
            const token = await getAccessToken();

            const response = await fetch(`${API_BASE}${endpoint}`, {
                ...config,
                headers: { ...config.headers, Authorization: `Bearer ${token}` }
            });

            // Don't retry client errors
            if (response.status >= 400 && response.status < 500) {
                const data = await response.json().catch(() => ({}));
                throw new APIError(data.error || `Request failed (${response.status})`, response.status, data.code);
            }

            // Retry server errors and 503 (ML unavailable)
            if (response.status >= 500) {
                const data = await response.json().catch(() => ({}));
                if (attempt < retries && response.status === 503) {
                    await sleep(1000 * Math.pow(2, attempt)); // Exponential backoff
                    continue;
                }
                throw new APIError(data.error || 'Server error', response.status, data.code);
            }

            return await response.json();
        } catch (err) {
            lastError = err;
            if (err instanceof APIError) throw err;
            if (attempt < retries) {
                await sleep(1000 * Math.pow(2, attempt));
                continue;
            }
        }
    }

    throw lastError || new APIError('Network error', 0, 'NETWORK_ERROR');
}

class APIError extends Error {
    constructor(message, status, code) {
        super(message);
        this.name = 'APIError';
        this.status = status;
        this.code = code;
    }
}

/**
 * API client organized by domain.
 */
export const api = {
    // Authentication
    auth: {
        checkFace: async (imageBlob) => {
            const formData = new FormData();
            formData.append('image', imageBlob, 'capture.jpg');
            return request('/api/auth/check-face', {
                method: 'POST',
                body: formData,
                isFormData: true
            });
        },

        signup: (payload) =>
            request('/api/auth/signup', { method: 'POST', body: payload }),

        login: (email, password) =>
            request('/api/auth/login', {
                method: 'POST',
                body: { email, password }
            }),

        refresh: (refresh_token) =>
            request('/api/auth/refresh', {
                method: 'POST',
                body: { refresh_token }
            }),

        logout: () =>
            request('/api/auth/logout', { method: 'POST' }),

        // Password reset. No retries on any of them: each either sends an email
        // or spends one of a small number of verification attempts, and quietly
        // doing that two more times on a slow connection is worse than showing
        // the error.
        forgotPassword: (email) =>
            request('/api/auth/forgot-password', { method: 'POST', body: { email } }, 0),

        verifyResetCode: (email, code) =>
            request('/api/auth/verify-reset-code', { method: 'POST', body: { email, code } }, 0),

        resetPassword: (reset_token, password) =>
            request('/api/auth/reset-password', {
                method: 'POST',
                body: { reset_token, password }
            }, 0)
    },

    // People CRUD
    people: {
        list: () => request('/api/people'),

        get: (id) => request(`/api/people/${id}`),

        create: (data) =>
            request('/api/people', {
                method: 'POST',
                body: data
            }),

        update: (id, data) =>
            request(`/api/people/${id}`, {
                method: 'PUT',
                body: data
            }),

        delete: (id) =>
            request(`/api/people/${id}`, { method: 'DELETE' })
    },

    // Face Recognition
    recognize: {
        identify: async (imageBlob) => {
            const formData = new FormData();
            formData.append('image', imageBlob, 'capture.jpg');

            return request('/api/recognize', {
                method: 'POST',
                body: formData,
                isFormData: true
            }, 1); // Only 1 retry for recognition
        },

        logs: (patientId = null) => {
            const params = patientId ? `?patient_id=${patientId}` : '';
            return request(`/api/recognize/logs${params}`);
        }
    },

    // Inference service passthrough. These take files, so they post FormData
    // rather than JSON — but they still go through `request`, so they pick up
    // the same live token and error handling as everything else.
    ml: {
        register: (personId, faceFile) => {
            const form = new FormData();
            form.append('person_id', personId);
            form.append('file', faceFile);
            return request('/api/ml/register', { method: 'POST', body: form, isFormData: true }, 1);
        },

        uploadVoice: (personId, audioBlob, description = 'Voice memory', isPrimary = true) => {
            const form = new FormData();
            form.append('person_id', personId);
            form.append('description', description);
            form.append('is_primary', String(isPrimary));
            form.append('file', audioBlob, 'memory.webm');
            return request('/api/ml/upload-voice', { method: 'POST', body: form, isFormData: true }, 1);
        },

        detectObjects: (imageBlob) => {
            const form = new FormData();
            form.append('file', imageBlob, 'capture.jpg');
            return request('/api/ml/detect-objects', { method: 'POST', body: form, isFormData: true }, 1);
        }
    },

    // SOS Alerts
    sos: {
        send: (location = null, message = '') =>
            request('/api/sos', {
                method: 'POST',
                body: { location, message }
            }, 3), // 3 retries for SOS — critical path

        list: (status = null) => {
            const params = status ? `?status=${status}` : '';
            return request(`/api/sos${params}`);
        },

        acknowledge: (alertId) =>
            request(`/api/sos/${alertId}/acknowledge`, { method: 'PATCH' }),

        resolve: (alertId) =>
            request(`/api/sos/${alertId}/resolve`, { method: 'PATCH' })
    },

    // Voice Memories
    memories: {
        list: (personId) => request(`/api/memories/${personId}`),

        create: (data) =>
            request('/api/memories', {
                method: 'POST',
                body: data
            }),

        delete: (id) =>
            request(`/api/memories/${id}`, { method: 'DELETE' })
    },

    // File Upload
    upload: {
        // patient_id is required — the backend uses it to scope the storage
        // path and to confirm the caller is that patient's caretaker.
        getSignedUrl: (bucket, filename, contentType, patient_id) =>
            request('/api/upload/signed-url', {
                method: 'POST',
                body: { bucket, filename, contentType, patient_id }
            }),

        confirm: (bucket, path) =>
            request('/api/upload/confirm', {
                method: 'POST',
                body: { bucket, path }
            }),

        getDownloadUrl: (bucket, path) =>
            request(`/api/upload/download-url?bucket=${bucket}&path=${encodeURIComponent(path)}`)
    },

    // Geofence
    geofence: {
        createZone: (data) =>
            request('/api/geofence/zones', {
                method: 'POST',
                body: data
            }),

        getZones: (patientId) =>
            request(`/api/geofence/zones/${patientId}`),

        deleteZone: (zoneId) =>
            request(`/api/geofence/zones/${zoneId}`, { method: 'DELETE' }),

        checkLocation: (lat, lng, accuracy) =>
            request('/api/geofence/check-location', {
                method: 'POST',
                body: { lat, lng, accuracy }
            }),

        getBreaches: (acknowledged = null) => {
            const params = acknowledged !== null ? `?acknowledged=${acknowledged}` : '';
            return request(`/api/geofence/breaches${params}`);
        },

        acknowledgeBreach: (id) =>
            request(`/api/geofence/breaches/${id}/acknowledge`, { method: 'PATCH' })
    },

    // The signed-in user's own profile
    profile: {
        get: () => request('/api/profile'),
        update: (data) => request('/api/profile', { method: 'PATCH', body: data }),

        faceConsent: (granted, version = '1.0') =>
            request('/api/profile/face-consent', { method: 'POST', body: { granted, version } }),

        exportData: () => request('/api/profile/export'),

        // Irreversible, so it is given no retries: a network error must surface
        // as "we do not know whether that worked" rather than being quietly
        // attempted three times.
        deleteAccount: () => request('/api/profile', { method: 'DELETE' }, 0)
    },

    /**
     * The patient's day.
     *
     * `record` is deliberately forgiving — see recordActivity below. Reads are
     * ordinary calls; a caretaker seeing an error is better than a caretaker
     * seeing an empty day that looks like nothing happened.
     */
    activity: {
        record: (event_type, summary, detail = {}) => {
            const now = new Date()
            return request('/api/activity', {
                method: 'POST',
                body: {
                    event_type,
                    summary,
                    detail,
                    // The patient's own device decides which day this belongs
                    // to, for the same reason doses do.
                    date: localDate(now),
                    time: localTime(now)
                }
            }, 1)
        },

        day: (patientId = null, date = null) => {
            const params = new URLSearchParams()
            if (patientId) params.set('patient_id', patientId)
            params.set('date', date || localDate(new Date()))
            return request(`/api/activity?${params}`)
        },

        trend: (patientId = null, days = 14) => {
            const params = new URLSearchParams({ days: String(days) })
            if (patientId) params.set('patient_id', patientId)
            return request(`/api/activity/trend?${params}`)
        }
    },

    // Voice intent dictionary — data, not code, so new phrasings ship without
    // a redeploy.
    voice: {
        intents: () => request('/api/voice/intents')
    },

    // Patients under this caretaker's care
    patients: {
        list: () => request('/api/patients'),

        // By ID, not by name. The ID names exactly one person; a name names
        // however many people happen to share it. No retries — a mistyped ID
        // should come back as "no patient has that ID" immediately rather than
        // after three attempts.
        lookup: (publicId) =>
            request(`/api/patients/lookup?public_id=${encodeURIComponent(publicId)}`, {}, 0),

        claim: (id, care_relationship) =>
            request(`/api/patients/${id}/claim`, {
                method: 'POST',
                body: care_relationship ? { care_relationship } : {}
            }),

        updateCare: (id, data) =>
            request(`/api/patients/${id}/care`, { method: 'PATCH', body: data }),

        release: (id) =>
            request(`/api/patients/${id}/claim`, { method: 'DELETE' }),
            
        activity: (id) =>
            request(`/api/patients/${id}/activity`)
    },

    // Medications
    medications: {
        // The patient's own device is the authority on what day and time it is,
        // so both are sent explicitly rather than inferred on the server.
        schedule: (patientId = null) => {
            const now = new Date()
            const params = new URLSearchParams({
                date: localDate(now),
                now: localTime(now)
            })
            if (patientId) params.set('patient_id', patientId)
            return request(`/api/medications/schedule?${params}`)
        },

        record: (medicationId, scheduledTime, status = 'taken') =>
            request(`/api/medications/${medicationId}/record`, {
                method: 'POST',
                body: { date: localDate(new Date()), scheduled_time: scheduledTime, status }
            }),

        list: (patientId = null) =>
            request(`/api/medications${patientId ? `?patient_id=${patientId}` : ''}`),

        create: (data) =>
            request('/api/medications', { method: 'POST', body: data }),

        update: (id, data) =>
            request(`/api/medications/${id}`, { method: 'PUT', body: data }),

        stop: (id) =>
            request(`/api/medications/${id}`, { method: 'DELETE' }),

        adherence: (patientId = null, days = 14) => {
            const params = new URLSearchParams({ days: String(days) })
            if (patientId) params.set('patient_id', patientId)
            return request(`/api/medications/adherence?${params}`)
        }
    },

    /**
     * Reminders the patient's device reads aloud.
     *
     * `due` and `announced` are the pair that makes a reminder actually happen,
     * so they are treated the way the SOS path is: `due` is polled and can
     * safely fail, but `announced` must land — a reminder spoken and never
     * recorded would be said again on the next poll, over and over.
     */
    reminders: {
        list: (patientId = null, scope = 'upcoming') => {
            const params = new URLSearchParams({ scope })
            if (patientId) params.set('patient_id', patientId)
            if (scope === 'upcoming') params.set('from_date', localDate(new Date()))
            return request(`/api/reminders?${params}`)
        },

        // The patient's device is the authority on what time it is, exactly as
        // it is for medication slots.
        due: (patientId = null) => {
            const now = new Date()
            const params = new URLSearchParams({
                date: localDate(now),
                now: localTime(now)
            })
            if (patientId) params.set('patient_id', patientId)
            return request(`/api/reminders/due?${params}`, {}, 1)
        },

        create: (data) =>
            request('/api/reminders', { method: 'POST', body: data }),

        update: (id, data) =>
            request(`/api/reminders/${id}`, { method: 'PATCH', body: data }),

        remove: (id) =>
            request(`/api/reminders/${id}`, { method: 'DELETE' }),

        markAnnounced: (id) =>
            request(`/api/reminders/${id}/announced`, { method: 'POST' }, 3),

        acknowledge: (id) =>
            request(`/api/reminders/${id}/acknowledge`, { method: 'POST' }, 2)
    },

    // Custom object descriptions
    objects: {
        list: (patientId = null) =>
            request(`/api/objects${patientId ? `?patient_id=${patientId}` : ''}`),

        save: (data) =>
            request('/api/objects', { method: 'POST', body: data }),

        delete: (id) =>
            request(`/api/objects/${id}`, { method: 'DELETE' })
    },

    // Health Check
    health: () => request('/api/health')
};

/**
 * Record something the patient did, without ever getting in the way of it.
 *
 * Every call site is on a path the patient actually cares about — asking
 * Saathi a question, recognising a face, taking a medicine. Journalling is a
 * side effect of those, so a failure to journal must never surface to the
 * patient, block the thing they asked for, or reject a promise that nobody is
 * positioned to handle. It is deliberately fire-and-forget and deliberately
 * swallows its errors.
 *
 * A caretaker seeing a slightly incomplete day is a much smaller harm than a
 * patient seeing "Something went wrong" because a log write timed out.
 */
export function recordActivity(eventType, summary, detail = {}) {
    try {
        return api.activity.record(eventType, summary, detail).catch(err => {
            // Visible to a developer, invisible to the patient.
            console.debug('Activity not recorded:', eventType, err?.message)
        })
    } catch (err) {
        console.debug('Activity not recorded:', eventType, err?.message)
        return Promise.resolve()
    }
}

export { APIError };
