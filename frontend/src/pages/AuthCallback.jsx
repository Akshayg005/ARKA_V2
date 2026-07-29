import { useEffect, useState } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import { CheckCircle, AlertCircle } from 'lucide-react'

/**
 * Where email confirmation links land.
 *
 * Supabase appends the session to the URL — as a hash fragment (implicit flow)
 * or a `?code=` query (PKCE) depending on project settings — and the JS client
 * picks it up automatically. All this page has to do is wait for that to
 * settle, then send the person to the right home screen. Without it the link
 * lands on whatever the project's Site URL happens to be, which starts out as
 * localhost:3000 and simply refuses to connect.
 */
function AuthCallback() {
    const { user, profile, loading } = useAuth()
    const navigate = useNavigate()
    const [state, setState] = useState('working')

    // Surface the error Supabase puts in the fragment rather than spinning.
    const [failure] = useState(() => {
        const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
        const query = new URLSearchParams(window.location.search)
        const description = hash.get('error_description') || query.get('error_description')
        return description ? description.replace(/\+/g, ' ') : null
    })

    useEffect(() => {
        if (failure) {
            setState('failed')
            return
        }

        if (loading) return

        if (!user) {
            // The client had nothing to consume — usually an already-used or
            // expired link. Sending them to sign in is the useful next step.
            const t = setTimeout(() => navigate('/login', { replace: true }), 2500)
            setState('expired')
            return () => clearTimeout(t)
        }

        setState('confirmed')
        const t = setTimeout(() => {
            navigate(profile?.role === 'caretaker' ? '/dashboard' : '/patient', { replace: true })
        }, 1200)
        return () => clearTimeout(t)
    }, [user, profile, loading, failure, navigate])

    return (
        <main id="main" className="page page--center">
            <div className="shell shell--tight" style={{ textAlign: 'center' }}>

                {state === 'working' && (
                    <>
                        <span className="spinner spinner--lg" style={{ margin: '0 auto' }} />
                        <p className="lead" style={{ marginTop: 'var(--s6)', marginInline: 'auto' }}>
                            Confirming your email…
                        </p>
                    </>
                )}

                {state === 'confirmed' && (
                    <div className="reveal">
                        <CheckCircle size={34} style={{ color: 'var(--sage)', margin: '0 auto' }} aria-hidden="true" />
                        <h1 className="display display--m" style={{ marginTop: 'var(--s5)' }}>
                            You&rsquo;re all set.
                        </h1>
                        <p className="lead" style={{ marginTop: 'var(--s3)', marginInline: 'auto' }}>
                            Taking you in…
                        </p>
                    </div>
                )}

                {state === 'expired' && (
                    <div className="reveal">
                        <AlertCircle size={34} style={{ color: 'var(--honey)', margin: '0 auto' }} aria-hidden="true" />
                        <h1 className="display display--m" style={{ marginTop: 'var(--s5)' }}>
                            That link has expired.
                        </h1>
                        <p className="lead" style={{ marginTop: 'var(--s3)', marginInline: 'auto' }}>
                            Confirmation links can only be used once. Signing in normally will
                            work if your email is already confirmed.
                        </p>
                        <Link to="/login" className="btn btn--primary btn--lg" style={{ marginTop: 'var(--s6)' }}>
                            Go to sign in
                        </Link>
                    </div>
                )}

                {state === 'failed' && (
                    <div className="reveal">
                        <AlertCircle size={34} style={{ color: 'var(--signal)', margin: '0 auto' }} aria-hidden="true" />
                        <h1 className="display display--m" style={{ marginTop: 'var(--s5)' }}>
                            Something went wrong.
                        </h1>
                        <p className="notice notice--error" style={{ marginTop: 'var(--s5)', textAlign: 'left' }}>
                            {failure}
                        </p>
                        <Link to="/login" className="btn btn--primary btn--lg" style={{ marginTop: 'var(--s6)' }}>
                            Go to sign in
                        </Link>
                    </div>
                )}

            </div>
        </main>
    )
}

export default AuthCallback
