import { createClient } from '@supabase/supabase-js'

/**
 * The one Supabase client for the whole app.
 *
 * It lives here rather than inside the auth hook so that non-React code —
 * api.js in particular — can reach the current session without a second client
 * or a hand-maintained copy of the token. Two clients would mean two session
 * caches racing each other over the same storage key.
 */
export const supabase = createClient(
    import.meta.env.VITE_SUPABASE_URL,
    import.meta.env.VITE_SUPABASE_ANON_KEY
)

/**
 * The live session, mirrored synchronously from auth events.
 *
 * This listener must stay synchronous. auth-js fires subscribers from inside
 * its storage lock, and any Supabase call awaited in a callback waits on the
 * very operation holding that lock — a circular wait that hangs the client for
 * good. Assigning a variable is safe; awaiting anything here is not.
 */
let cachedSession = null
supabase.auth.onAuthStateChange((_event, session) => {
    cachedSession = session
})

/** Treat a token within a minute of expiry as already expired. */
const SKEW_MS = 60_000

/**
 * The access token for the current session, or '' when signed out.
 *
 * Prefers the mirrored session and only falls back to getSession() — which
 * takes the lock, and refreshes when needed — once the token is close to
 * expiring. That keeps the common path lock-free: this runs on every single
 * API request, and contending for the auth lock each time is what made the app
 * freeze. It is still not the old stale-copy bug, because the mirror is
 * replaced on every auth event and bypassed entirely once near expiry.
 */
export async function getAccessToken() {
    const expiresAtMs = (cachedSession?.expires_at ?? 0) * 1000
    if (cachedSession?.access_token && expiresAtMs - Date.now() > SKEW_MS) {
        return cachedSession.access_token
    }

    try {
        const { data: { session } } = await supabase.auth.getSession()
        cachedSession = session
        return session?.access_token || ''
    } catch {
        return ''
    }
}
