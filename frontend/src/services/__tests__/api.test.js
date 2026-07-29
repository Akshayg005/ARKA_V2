import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// The API client resolves a token per attempt. Mocking the module rather than
// the network lets a test make the token change mid-retry, which is the whole
// point of resolving it per attempt.
const getAccessToken = vi.fn(async () => 'token-1')
vi.mock('../supabase', () => ({
    getAccessToken: (...args) => getAccessToken(...args),
    supabase: {}
}))

const { api, APIError, localDate, localTime } = await import('../api')

/** Build a fetch Response stand-in. */
function jsonResponse(status, body = {}) {
    return {
        status,
        ok: status < 400,
        json: async () => body
    }
}

/** The Authorization header sent on call number `n` (0-indexed). */
function authOn(n) {
    return globalThis.fetch.mock.calls[n][1].headers.Authorization
}

beforeEach(() => {
    // Backoff sleeps for up to 4s between attempts. Faking timers keeps the
    // retry tests instant instead of making the suite wait it out.
    vi.useFakeTimers()
    globalThis.fetch = vi.fn()
    getAccessToken.mockReset()
    getAccessToken.mockResolvedValue('token-1')
})

afterEach(() => {
    vi.useRealTimers()
})

/** Run a request to completion, advancing past any backoff sleeps. */
async function settle(promise) {
    const result = promise.then(
        value => ({ status: 'fulfilled', value }),
        reason => ({ status: 'rejected', reason })
    )
    await vi.runAllTimersAsync()
    return result
}

describe('local date and time helpers', () => {
    afterEach(() => vi.useRealTimers())

    it('formats a date as YYYY-MM-DD', () => {
        expect(localDate(new Date(2026, 6, 28))).toBe('2026-07-28')
    })

    it('zero-pads single-digit months and days', () => {
        expect(localDate(new Date(2026, 0, 5))).toBe('2026-01-05')
    })

    it('formats time as zero-padded HH:MM', () => {
        expect(localTime(new Date(2026, 6, 28, 8, 5))).toBe('08:05')
        expect(localTime(new Date(2026, 6, 28, 20, 30))).toBe('20:30')
    })

    // The comment on localDate calls this out specifically: a UTC conversion
    // would shift the calendar day for anyone east of Greenwich late at night,
    // moving their whole medication schedule onto the wrong date.
    it('reports the local calendar day late at night, not the UTC one', () => {
        const lateAtNight = new Date(2026, 6, 28, 23, 30)
        expect(localDate(lateAtNight)).toBe('2026-07-28')
    })

    it('reports the local calendar day early in the morning', () => {
        const earlyMorning = new Date(2026, 6, 28, 0, 15)
        expect(localDate(earlyMorning)).toBe('2026-07-28')
    })

    it('handles a year boundary without rolling over', () => {
        expect(localDate(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31')
    })
})

describe('authentication on every request', () => {
    it('attaches a bearer token', async () => {
        globalThis.fetch.mockResolvedValue(jsonResponse(200, { ok: true }))

        await settle(api.health())

        expect(authOn(0)).toBe('Bearer token-1')
    })

    it('resolves a fresh token for each retry rather than reusing a stale one', async () => {
        getAccessToken
            .mockResolvedValueOnce('token-expired')
            .mockResolvedValueOnce('token-refreshed')

        globalThis.fetch
            .mockResolvedValueOnce(jsonResponse(503, { error: 'ML busy' }))
            .mockResolvedValueOnce(jsonResponse(200, { ok: true }))

        const result = await settle(api.health())

        expect(result.status).toBe('fulfilled')
        expect(authOn(0)).toBe('Bearer token-expired')
        expect(authOn(1)).toBe('Bearer token-refreshed')
    })
})

describe('request shaping', () => {
    it('sends JSON with the matching content type', async () => {
        globalThis.fetch.mockResolvedValue(jsonResponse(200, {}))

        await settle(api.people.create({ name: 'Deepa' }))

        const [url, init] = globalThis.fetch.mock.calls[0]
        expect(url).toBe('http://localhost:3001/api/people')
        expect(init.method).toBe('POST')
        expect(init.headers['Content-Type']).toBe('application/json')
        expect(JSON.parse(init.body)).toEqual({ name: 'Deepa' })
    })

    it('lets the browser set the boundary on multipart uploads', async () => {
        globalThis.fetch.mockResolvedValue(jsonResponse(200, {}))

        await settle(api.recognize.identify(new Blob(['img'])))

        const [, init] = globalThis.fetch.mock.calls[0]
        expect(init.headers['Content-Type']).toBeUndefined()
        expect(init.body).toBeInstanceOf(FormData)
    })

    it('percent-encodes a storage path into the download URL', async () => {
        globalThis.fetch.mockResolvedValue(jsonResponse(200, {}))

        await settle(api.upload.getDownloadUrl('voices', 'patient id/a b.webm'))

        const [url] = globalThis.fetch.mock.calls[0]
        expect(url).toContain('path=patient%20id%2Fa%20b.webm')
    })

    it('omits the optional patient filter when none is given', async () => {
        globalThis.fetch.mockResolvedValue(jsonResponse(200, {}))

        await settle(api.objects.list())

        expect(globalThis.fetch.mock.calls[0][0]).toBe('http://localhost:3001/api/objects')
    })

    it('includes the patient filter when one is given', async () => {
        globalThis.fetch.mockResolvedValue(jsonResponse(200, {}))

        await settle(api.objects.list('patient-1'))

        expect(globalThis.fetch.mock.calls[0][0]).toContain('?patient_id=patient-1')
    })

    it('sends the device date and time with a medication schedule request', async () => {
        globalThis.fetch.mockResolvedValue(jsonResponse(200, {}))
        vi.setSystemTime(new Date(2026, 6, 28, 9, 30))

        await settle(api.medications.schedule())

        const url = new URL(globalThis.fetch.mock.calls[0][0])
        expect(url.searchParams.get('date')).toBe('2026-07-28')
        expect(url.searchParams.get('now')).toBe('09:30')
    })
})

describe('client errors', () => {
    it.each([400, 401, 403, 404, 422, 429])('throws immediately on %i without retrying', async (status) => {
        globalThis.fetch.mockResolvedValue(
            jsonResponse(status, { error: 'nope', code: 'SOME_CODE' })
        )

        const result = await settle(api.health())

        expect(result.status).toBe('rejected')
        expect(result.reason).toBeInstanceOf(APIError)
        expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    })

    it('carries the status and code through so callers can branch on them', async () => {
        globalThis.fetch.mockResolvedValue(
            jsonResponse(403, { error: 'Patient not assigned to you', code: 'NOT_AUTHORIZED' })
        )

        const { reason } = await settle(api.patients.list())

        expect(reason.status).toBe(403)
        expect(reason.code).toBe('NOT_AUTHORIZED')
        expect(reason.message).toBe('Patient not assigned to you')
    })

    it('falls back to a generic message when the body is not JSON', async () => {
        globalThis.fetch.mockResolvedValue({
            status: 404,
            ok: false,
            json: async () => { throw new Error('not json') }
        })

        const { reason } = await settle(api.health())

        expect(reason.message).toMatch(/404/)
    })
})

describe('server errors and retry', () => {
    it('retries a 503 and succeeds when the service comes back', async () => {
        globalThis.fetch
            .mockResolvedValueOnce(jsonResponse(503, { error: 'ML starting' }))
            .mockResolvedValueOnce(jsonResponse(200, { objects: [] }))

        const result = await settle(api.health())

        expect(result.status).toBe('fulfilled')
        expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    })

    it('gives up after the retry budget and reports the failure', async () => {
        globalThis.fetch.mockResolvedValue(jsonResponse(503, { error: 'ML down' }))

        const result = await settle(api.health())

        expect(result.status).toBe('rejected')
        expect(result.reason.status).toBe(503)
        // Default budget is 2 retries — three attempts in total.
        expect(globalThis.fetch).toHaveBeenCalledTimes(3)
    })

    it('does not retry a 500, which is unlikely to fix itself', async () => {
        globalThis.fetch.mockResolvedValue(jsonResponse(500, { error: 'boom' }))

        const result = await settle(api.health())

        expect(result.status).toBe('rejected')
        expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    })

    it('retries a network failure', async () => {
        globalThis.fetch
            .mockRejectedValueOnce(new TypeError('Failed to fetch'))
            .mockResolvedValueOnce(jsonResponse(200, { ok: true }))

        const result = await settle(api.health())

        expect(result.status).toBe('fulfilled')
        expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    })

    it('rejects once the network stays down for the whole budget', async () => {
        globalThis.fetch.mockRejectedValue(new TypeError('Failed to fetch'))

        const result = await settle(api.health())

        expect(result.status).toBe('rejected')
        expect(globalThis.fetch).toHaveBeenCalledTimes(3)
    })

    // SOS is the one call a patient most needs to get through, so it is given a
    // larger budget than anything else in the client.
    it('gives SOS a bigger retry budget than an ordinary call', async () => {
        globalThis.fetch.mockRejectedValue(new TypeError('Failed to fetch'))

        await settle(api.sos.send({ lat: 1, lng: 2 }, 'help'))

        expect(globalThis.fetch).toHaveBeenCalledTimes(4)
    })

    it('eventually delivers an SOS that only succeeds on the last attempt', async () => {
        globalThis.fetch
            .mockRejectedValueOnce(new TypeError('Failed to fetch'))
            .mockRejectedValueOnce(new TypeError('Failed to fetch'))
            .mockRejectedValueOnce(new TypeError('Failed to fetch'))
            .mockResolvedValueOnce(jsonResponse(201, { alert: { id: 'a1' } }))

        const result = await settle(api.sos.send(null, 'help'))

        expect(result.status).toBe('fulfilled')
        expect(result.value.alert.id).toBe('a1')
    })

    it('limits recognition to a single retry, so a patient is not left waiting', async () => {
        globalThis.fetch.mockRejectedValue(new TypeError('Failed to fetch'))

        await settle(api.recognize.identify(new Blob(['img'])))

        expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    })

    it('backs off exponentially rather than hammering a struggling server', async () => {
        globalThis.fetch.mockResolvedValue(jsonResponse(503, {}))
        const sleeps = []
        const realTimeout = globalThis.setTimeout
        vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms) => {
            sleeps.push(ms)
            return realTimeout(fn, 0)
        })

        await settle(api.health())

        expect(sleeps).toEqual([1000, 2000])
    })
})
