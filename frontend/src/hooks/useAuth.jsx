import { createContext, useContext, useState, useEffect, useCallback } from 'react'
import { supabase, getAccessToken } from '../services/supabase'

const AuthContext = createContext(null)

const apiBase = import.meta.env.VITE_API_URL || ''

/**
 * Reject if a promise has not settled in time.
 *
 * Startup must always reach a decision. auth-js waits on its storage lock
 * indefinitely, so a wedged lock would otherwise leave the whole app parked on
 * a loading state with no way forward.
 */
function withTimeout(promise, ms = 8000) {
    return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
    ])
}

export function AuthProvider({ children }) {
    const [user, setUser] = useState(null)
    const [profile, setProfile] = useState(null)
    const [loading, setLoading] = useState(true)
    const [session, setSession] = useState(null)

    /**
     * Forget this device's session. Synchronous on purpose — the UI must be
     * signed out before any network work is attempted, never after it.
     */
    const clearLocalSession = useCallback(() => {
        try {
            // Legacy key. Earlier builds mirrored the access token here for
            // api.js to read; it is no longer written, but a browser that ran
            // one of those builds still has a copy sitting in storage.
            localStorage.removeItem('token')

            // Supabase caches the session under its own key, so a reload
            // cannot silently restore what we just discarded.
            for (const key of Object.keys(localStorage)) {
                if (key.startsWith('sb-') && key.endsWith('-auth-token')) {
                    localStorage.removeItem(key)
                }
            }
        } catch { /* storage unavailable — nothing more we can do */ }

        setUser(null)
        setProfile(null)
        setSession(null)
    }, [])

    const fetchProfile = useCallback(async (userId) => {
        try {
            const { data, error } = await supabase
                .from('profiles')
                .select('*')
                .eq('id', userId)
                .single()

            if (!error && data) {
                // The avatars bucket is private, so the stored path is not
                // directly renderable. Resolve it here once so every consumer
                // of `profile` — the menu included — has a usable image.
                let avatarUrl = null
                if (data.avatar_path) {
                    const { data: signed } = await supabase.storage
                        .from('avatars')
                        .createSignedUrl(data.avatar_path, 60 * 60)
                    avatarUrl = signed?.signedUrl || null
                }

                const withAvatar = { ...data, avatar_url: avatarUrl }
                setProfile(withAvatar)
                return withAvatar
            }
            return null
        } catch (err) {
            console.error('Profile fetch error:', err)
            return null
        }
    }, [])

    useEffect(() => {
        let cancelled = false

        // Restore the session, but do not trust it. getSession() reads straight
        // from localStorage and happily returns a token the server has already
        // expired or revoked. Accepting one produced a stuck app: `user` was
        // set, so the router waited for a profile, while every request made
        // with that dead token — the profile fetch included — failed. The
        // result was a spinner that never resolved and a sign-out that 401'd.
        // getUser() is the check that actually asks the server.
        ;(async () => {
            try {
                const { data: { session } } = await withTimeout(supabase.auth.getSession())

                if (!session?.user) return

                // Timing out here is not proof the session is bad — it is far
                // more likely a slow network — so fall back to the cached user
                // rather than signing someone out on a bad connection. A truly
                // dead session still gets caught by the 401s that follow.
                const { data, error, timedOut } = await withTimeout(supabase.auth.getUser())
                    .then(r => ({ ...r, timedOut: false }))
                    .catch(() => ({ data: { user: null }, error: null, timedOut: true }))

                if (cancelled) return

                if (timedOut) {
                    setSession(session)
                    setUser(session.user)
                    fetchProfile(session.user.id)
                    return
                }

                if (error || !data?.user) {
                    // Dead session. Better to land on the sign-in page than to
                    // sit in a half-signed-in state nothing can recover from.
                    clearLocalSession()
                    supabase.auth.signOut({ scope: 'local' }).catch(() => {})
                    return
                }

                setSession(session)
                setUser(data.user)
                await fetchProfile(data.user.id)
            } catch {
                // Auth is unreachable or wedged. Fall through to the finally so
                // the app renders the signed-out state instead of a spinner
                // that never ends.
            } finally {
                if (!cancelled) setLoading(false)
            }
        })()

        // Listen for auth state changes.
        //
        // This callback is invoked by auth-js from inside its storage lock, and
        // the lock is not re-entrant across an await: a nested Supabase call
        // queues behind the very operation that is waiting for this callback to
        // return. Awaiting the profile fetch here therefore wedged the client
        // permanently — no API request could get a token again, so the app sat
        // on a loading spinner and the sign-out button did nothing.
        //
        // So the callback stays synchronous: state updates only, and every
        // Supabase call is deferred to a task that runs after the lock is
        // released.
        const { data: { subscription } } = supabase.auth.onAuthStateChange(
            (event, session) => {
                // INITIAL_SESSION replays whatever is cached in localStorage,
                // unvalidated. The bootstrap above already handled startup and
                // actually verified the token with the server, so honouring
                // this event would put the dead session straight back.
                if (event === 'INITIAL_SESSION') return

                setSession(session)
                setUser(session?.user || null)

                if (!session?.user) {
                    setProfile(null)
                    return
                }

                const userId = session.user.id

                setTimeout(async () => {
                    if (cancelled) return

                    const profileResult = await fetchProfile(userId)
                    if (cancelled || profileResult || event !== 'SIGNED_IN') return

                    // Profile not yet created by the signup trigger — watch for
                    // the insert rather than polling for it.
                    const channel = supabase
                        .channel('profile-creation')
                        .on(
                            'postgres_changes',
                            {
                                event: 'INSERT',
                                schema: 'public',
                                table: 'profiles',
                                filter: `id=eq.${userId}`
                            },
                            (payload) => {
                                setProfile(payload.new)
                                supabase.removeChannel(channel)
                            }
                        )
                        .subscribe()

                    // Safety net: if the trigger has not fired in 5s, retry once
                    // and give the channel back either way, so a failed retry
                    // cannot leak a subscription.
                    setTimeout(async () => {
                        const retry = cancelled ? null : await fetchProfile(userId)
                        if (retry || cancelled) supabase.removeChannel(channel)
                    }, 5000)
                }, 0)
            }
        )

        return () => {
            cancelled = true
            subscription.unsubscribe()
        }
    }, [fetchProfile, clearLocalSession])

    const signUp = async ({
        email, password, fullName, role, caretakerCode, careRelationship, phone,
        avatar, emergencyContactName, emergencyContactPhone
    }) => {
        const response = await fetch(`${apiBase}/api/auth/signup`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email,
                password,
                full_name: fullName,
                role,
                caretaker_code: caretakerCode || undefined,
                care_relationship: careRelationship || undefined,
                phone: phone || undefined,
                avatar,
                emergency_contact_name: emergencyContactName || undefined,
                emergency_contact_phone: emergencyContactPhone || undefined
            })
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data.error || 'Unable to create account')

        if (data.session?.access_token && data.session?.refresh_token) {
            const { data: sessionData, error } = await supabase.auth.setSession(data.session)
            if (error) throw error
            return { user: data.user, session: sessionData.session }
        }

        return { user: data.user, session: null }
    }

    const signIn = async ({ email, password }) => {
        const response = await fetch(`${apiBase}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password })
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data.error || 'Unable to sign in')

        const { data: sessionData, error } = await supabase.auth.setSession({
            access_token: data.access_token,
            refresh_token: data.refresh_token
        })
        if (error) throw error

        return { user: data.user, session: sessionData.session }
    }

    /**
     * Signing out must always succeed locally.
     *
     * Nothing here may sit behind a network round trip. An expired or revoked
     * token is the most likely reason someone is signing out in the first
     * place, and in that state a server-scoped sign-out stalls inside auth-js
     * while it tries to refresh a token the server has already rejected. So the
     * device is cleared first and unconditionally; revocation is best-effort
     * cleanup that happens afterwards and cannot hold the user hostage.
     */
    const signOut = async () => {
        // Read synchronously from state. Awaiting anything before the teardown
        // below reopens the original bug: if that await never settles — and a
        // contended auth lock is exactly such an await — the button does
        // nothing at all, sending no request and clearing no state.
        const token = session?.access_token

        // 1. This device, immediately. `scope: 'local'` never touches the
        //    network, so it cannot hang on a rejected token.
        clearLocalSession()
        supabase.auth.signOut({ scope: 'local' }).catch(() => {})

        // 2. Server-side revocation, best-effort. The backend signs out every
        //    session for this user, so one call covers the other devices too.
        //    Bounded, because an unreachable backend must not stall sign-out.
        if (token) {
            try {
                await fetch(`${apiBase}/api/auth/logout`, {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${token}` },
                    signal: AbortSignal.timeout(4000)
                })
            } catch { /* offline, slow or already-dead token — local sign-out stands */ }
        }
    }

    const value = {
        user,
        profile,
        loading,
        session,
        supabase,
        signUp,
        signIn,
        signOut,
        fetchProfile,
        // Async, and deliberately not a cached `token` value. A render-time
        // snapshot goes stale the moment Supabase rotates the token, which is
        // exactly the bug this replaced; ask for it at the point of use.
        getToken: getAccessToken
    }

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    )
}

export function useAuth() {
    const context = useContext(AuthContext)
    if (!context) {
        throw new Error('useAuth must be used within an AuthProvider')
    }
    return context
}
