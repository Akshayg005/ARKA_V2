import { useState, useRef, useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../services/api'
import PasswordField from '../components/PasswordField'
import { Mail, KeyRound, ArrowRight, ArrowLeft, Check, RotateCw } from 'lucide-react'

/**
 * Resetting a forgotten password.
 *
 * Three separate steps rather than one long form. Each one is short enough to
 * hold in your head, and — more importantly — the code is checked before the
 * new password is asked for. Combining them means typing a password twice and
 * only then being told the code was wrong, which is the version of this flow
 * everybody has been annoyed by at least once.
 *
 * The address is checked first, so someone who mistyped their email finds out
 * straight away rather than waiting for a message that was never going to
 * arrive.
 */

const STEPS = ['email', 'code', 'password']

function ForgotPassword() {
    const navigate = useNavigate()

    const [step, setStep] = useState('email')
    const [email, setEmail] = useState('')
    const [code, setCode] = useState('')
    const [password, setPassword] = useState('')
    const [confirmPassword, setConfirmPassword] = useState('')

    // A real session token. Kept in component state only — never written to
    // localStorage, because it can set the account's password.
    const [resetToken, setResetToken] = useState('')

    const [error, setError] = useState('')
    const [notice, setNotice] = useState('')
    const [busy, setBusy] = useState(false)

    const codeRef = useRef(null)
    const passwordRef = useRef(null)

    // Move focus to whatever the user now has to fill in. Without this, each
    // step lands them at the top of a page with no obvious next action.
    useEffect(() => {
        if (step === 'code') codeRef.current?.focus()
        if (step === 'password') passwordRef.current?.querySelector('input')?.focus()
    }, [step])

    const stepNumber = STEPS.indexOf(step) + 1

    const submitEmail = async (event) => {
        event.preventDefault()
        setBusy(true)
        setError('')
        setNotice('')

        try {
            await api.auth.forgotPassword(email.trim())
            setStep('code')
            setNotice(`We have sent a 6-digit code to ${email.trim()}.`)
        } catch (err) {
            // The backend distinguishes "no such account" from everything else,
            // so the user is told which of those it is.
            setError(err.code === 'USER_NOT_FOUND'
                ? 'No account exists for that email address. Check the spelling, or create an account.'
                : err.message || 'Could not start the reset. Please try again.')
        } finally {
            setBusy(false)
        }
    }

    const submitCode = async (event) => {
        event.preventDefault()
        setBusy(true)
        setError('')
        setNotice('')

        try {
            const { reset_token } = await api.auth.verifyResetCode(email.trim(), code.trim())
            setResetToken(reset_token)
            setStep('password')
        } catch (err) {
            setError(err.message || 'That code is not right. Please check and try again.')
        } finally {
            setBusy(false)
        }
    }

    const submitPassword = async (event) => {
        event.preventDefault()

        // Checked here rather than server-side: the server has no reason to see
        // a password that the user has already told us they mistyped.
        if (password !== confirmPassword) {
            setError('Those two passwords do not match.')
            return
        }

        setBusy(true)
        setError('')

        try {
            await api.auth.resetPassword(resetToken, password)
            // Nothing sensitive lingers in memory once it has been used.
            setResetToken('')
            navigate('/login', {
                replace: true,
                state: { notice: 'Your password has been changed. Please sign in with it.' }
            })
        } catch (err) {
            setError(err.message || 'Could not set the new password. Please try again.')
            if (err.code === 'RESET_EXPIRED') {
                // The token is spent. Sending them back to the start is the only
                // thing that can work, so do it rather than leaving them on a
                // form whose submit button will always fail.
                setResetToken('')
                setStep('email')
                setCode('')
            }
        } finally {
            setBusy(false)
        }
    }

    const resendCode = async () => {
        setBusy(true)
        setError('')
        try {
            await api.auth.forgotPassword(email.trim())
            setNotice('We have sent another code.')
            setCode('')
        } catch (err) {
            setError(err.message || 'Could not send another code.')
        } finally {
            setBusy(false)
        }
    }

    return (
        <main id="main" className="page">
            <div className="shell shell--narrow">

                <Link to="/login" className="link link--arrow muted" style={{ fontSize: 'var(--text-sm)' }}>
                    <ArrowLeft size={15} aria-hidden="true" />
                    Back to sign in
                </Link>

                <div className="masthead" style={{ marginTop: 'var(--s5)' }}>
                    <div>
                        <p className="eyebrow eyebrow--clay">
                            Step {stepNumber} of 3
                        </p>
                        <h1 className="display display--l masthead__title">
                            {step === 'email' && <>Forgotten your <em>password?</em></>}
                            {step === 'code' && <>Check your <em>email.</em></>}
                            {step === 'password' && <>Choose a new <em>password.</em></>}
                        </h1>
                    </div>
                </div>

                <div className="panel panel--pad" style={{ maxWidth: '470px' }}>
                    {error && (
                        <div className="notice notice--error" style={{ marginBottom: 'var(--s5)' }} role="alert">
                            {error}
                        </div>
                    )}

                    {notice && !error && (
                        <div className="notice notice--ok" style={{ marginBottom: 'var(--s5)' }} role="status">
                            {notice}
                        </div>
                    )}

                    {/* ---- Step 1: which account ------------------------------ */}
                    {step === 'email' && (
                        <form onSubmit={submitEmail} className="stack" style={{ '--gap': 'var(--s5)' }}>
                            <p className="muted">
                                Enter the email address you signed up with. If we find an account,
                                we will send you a 6-digit code.
                            </p>

                            <div className="field">
                                <label className="label" htmlFor="reset-email">Email</label>
                                <div className="input-affix">
                                    <Mail size={16} aria-hidden="true" />
                                    <input
                                        id="reset-email"
                                        type="email"
                                        value={email}
                                        onChange={(e) => { setEmail(e.target.value); setError('') }}
                                        className="input"
                                        placeholder="you@example.com"
                                        autoComplete="email"
                                        required
                                        autoFocus
                                    />
                                </div>
                            </div>

                            <button type="submit" className="btn btn--primary btn--lg btn--block" disabled={busy}>
                                {busy
                                    ? <><span className="spinner spinner--onDark" /> Checking</>
                                    : <>Send me a code <ArrowRight size={16} aria-hidden="true" /></>}
                            </button>
                        </form>
                    )}

                    {/* ---- Step 2: prove you can read the inbox --------------- */}
                    {step === 'code' && (
                        <form onSubmit={submitCode} className="stack" style={{ '--gap': 'var(--s5)' }}>
                            <p className="muted">
                                Enter the 6-digit code we sent to <strong>{email}</strong>.
                                It expires after an hour.
                            </p>

                            <div className="field">
                                <label className="label" htmlFor="reset-code">Verification code</label>
                                <div className="input-affix">
                                    <KeyRound size={16} aria-hidden="true" />
                                    <input
                                        ref={codeRef}
                                        id="reset-code"
                                        type="text"
                                        value={code}
                                        // Digits only, capped at six: the field cannot
                                        // hold anything the server would reject.
                                        onChange={(e) => {
                                            setCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                                            setError('')
                                        }}
                                        className="input mono"
                                        style={{ letterSpacing: '0.35em', fontSize: 'var(--text-lg)' }}
                                        placeholder="000000"
                                        inputMode="numeric"
                                        autoComplete="one-time-code"
                                        maxLength={6}
                                        required
                                    />
                                </div>
                            </div>

                            <button
                                type="submit"
                                className="btn btn--primary btn--lg btn--block"
                                disabled={busy || code.length !== 6}
                            >
                                {busy
                                    ? <><span className="spinner spinner--onDark" /> Checking</>
                                    : <>Check the code <ArrowRight size={16} aria-hidden="true" /></>}
                            </button>

                            <div className="row row--between row--wrap" style={{ gap: 'var(--s3)' }}>
                                <button type="button" className="link" onClick={resendCode} disabled={busy}>
                                    <RotateCw size={14} aria-hidden="true" /> Send another code
                                </button>
                                <button
                                    type="button"
                                    className="link muted"
                                    onClick={() => { setStep('email'); setCode(''); setError(''); setNotice('') }}
                                >
                                    Use a different email
                                </button>
                            </div>
                        </form>
                    )}

                    {/* ---- Step 3: the new password -------------------------- */}
                    {step === 'password' && (
                        <form onSubmit={submitPassword} className="stack" style={{ '--gap': 'var(--s5)' }}>
                            <p className="row muted" style={{ gap: 'var(--s2)' }}>
                                <Check size={15} aria-hidden="true" style={{ color: 'var(--clay)' }} />
                                Code accepted. Choose a new password for <strong>{email}</strong>.
                            </p>

                            <div ref={passwordRef}>
                                <PasswordField
                                    id="new-password"
                                    label="New password"
                                    value={password}
                                    onChange={(e) => { setPassword(e.target.value); setError('') }}
                                    placeholder="At least 6 characters"
                                    autoComplete="new-password"
                                    minLength={6}
                                />
                            </div>

                            <PasswordField
                                id="confirm-password"
                                label="Confirm new password"
                                value={confirmPassword}
                                onChange={(e) => { setConfirmPassword(e.target.value); setError('') }}
                                placeholder="Type it once more"
                                autoComplete="new-password"
                                minLength={6}
                            />

                            <p className="muted" style={{ fontSize: 'var(--text-xs)' }}>
                                Changing your password signs you out everywhere else.
                            </p>

                            <button type="submit" className="btn btn--primary btn--lg btn--block" disabled={busy}>
                                {busy
                                    ? <><span className="spinner spinner--onDark" /> Saving</>
                                    : <>Set new password <ArrowRight size={16} aria-hidden="true" /></>}
                            </button>
                        </form>
                    )}
                </div>
            </div>
        </main>
    )
}

export default ForgotPassword
