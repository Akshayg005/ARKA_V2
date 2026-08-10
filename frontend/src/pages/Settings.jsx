import { useState, useEffect, useCallback } from 'react'
import { useAuth } from '../hooks/useAuth'
import { api } from '../services/api'
import PageSkeleton, { RowsSkeleton } from '../components/Skeleton'
import { readVoicePrefs, writeVoicePrefs, isSpeechRecognitionSupported } from '../services/voicePrefs'
import { ScanFace, Mic, Download, ShieldCheck, AlertTriangle } from 'lucide-react'

const CONSENT_VERSION = '1.0'

function Settings() {
    const { profile, fetchProfile, user } = useAuth()
    const [me, setMe] = useState(null)
    const [loading, setLoading] = useState(true)
    const [busy, setBusy] = useState('')
    const [error, setError] = useState('')
    const [voice, setVoice] = useState(readVoicePrefs)

    const load = useCallback(async () => {
        try {
            const { profile: data } = await api.profile.get()
            setMe(data)
        } catch (err) {
            setError(err.message || 'Could not load your settings')
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => { load() }, [load])

    const consentGiven = Boolean(me?.face_consent_at) && !me?.face_consent_revoked_at

    const setConsent = async (granted) => {
        setBusy('consent')
        setError('')
        try {
            await api.profile.faceConsent(granted, CONSENT_VERSION)
            await load()
            if (user) await fetchProfile(user.id)
        } catch (err) {
            setError(err.message || 'Could not record your choice')
        } finally {
            setBusy('')
        }
    }

    const updateVoice = (patch) => {
        const next = { ...voice, ...patch }
        setVoice(next)
        writeVoicePrefs(next)
    }

    const exportData = async () => {
        setBusy('export')
        setError('')
        try {
            const data = await api.profile.exportData()
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
            const url = URL.createObjectURL(blob)
            const a = document.createElement('a')
            a.href = url
            a.download = `smritisetu-my-data-${new Date().toISOString().slice(0, 10)}.json`
            a.click()
            URL.revokeObjectURL(url)
        } catch (err) {
            setError(err.message || 'Could not prepare your data')
        } finally {
            setBusy('')
        }
    }

    if (loading) {
        return (
            <PageSkeleton label="Loading your settings">
                <RowsSkeleton count={3} />
            </PageSkeleton>
        )
    }

    const isPatient = profile?.role === 'patient'

    return (
        <main id="main" className="page">
            <div className="shell shell--narrow">
                <div className="masthead">
                    <div>
                        <p className="eyebrow">Settings</p>
                        <h1 className="display display--l masthead__title">Settings</h1>
                        <p className="masthead__sub">Privacy, voice and your data.</p>
                    </div>
                </div>

                {error && <div className="notice notice--error" role="alert">{error}</div>}

                {/* ---- Face recognition consent ------------------------------- */}
                <section style={{ marginTop: 'var(--s10)' }}>
                    <p className="eyebrow" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                        <ScanFace size={14} aria-hidden="true" />
                        Face recognition
                    </p>

                    <div className="panel panel--pad" style={{ marginTop: 'var(--s5)' }}>
                        <p className="prose">
                            SmritiSetu can turn a photo of a face into a numeric fingerprint so it can
                            recognise that person later. The fingerprint is stored; the original
                            photo is not kept for matching.
                        </p>
                        <p className="prose muted" style={{ marginTop: 'var(--s3)', fontSize: 'var(--text-sm)' }}>
                            This is biometric data. Nothing is enrolled until you agree, and you
                            can withdraw at any time — withdrawing stops any new faces being
                            added.
                        </p>

                        <div className="row" style={{ gap: 'var(--s3)', marginTop: 'var(--s5)' }}>
                            {consentGiven ? (
                                <>
                                    <span className="tag tag--ok">
                                        <ShieldCheck size={13} aria-hidden="true" /> Agreed
                                    </span>
                                    <button
                                        type="button"
                                        className="btn btn--ghost btn--sm"
                                        onClick={() => setConsent(false)}
                                        disabled={busy === 'consent'}
                                    >
                                        Withdraw consent
                                    </button>
                                </>
                            ) : (
                                <>
                                    <span className="tag tag--warn">
                                        <AlertTriangle size={13} aria-hidden="true" /> Not agreed
                                    </span>
                                    <button
                                        type="button"
                                        className="btn btn--primary btn--sm"
                                        onClick={() => setConsent(true)}
                                        disabled={busy === 'consent'}
                                    >
                                        I agree
                                    </button>
                                </>
                            )}
                        </div>
                    </div>
                </section>

                {/* ---- Saathi (patients only) --------------------------------- */}
                {isPatient && (
                    <section style={{ marginTop: 'var(--s12)' }}>
                        <p className="eyebrow" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                            <Mic size={14} aria-hidden="true" />
                            Saathi, your helper
                        </p>

                        <div className="panel panel--pad" style={{ marginTop: 'var(--s5)' }}>
                            {!isSpeechRecognitionSupported() ? (
                                <p className="notice notice--warn">
                                    This browser cannot listen for speech. Saathi still works by
                                    holding the microphone button, and every feature can be tapped
                                    directly from the home screen.
                                </p>
                            ) : (
                                <>
                                    <label className="row row--between" style={{ gap: 'var(--s4)', cursor: 'pointer' }}>
                                        <span>
                                            <span style={{ fontWeight: 600 }}>Listen for “Hey Saathi”</span>
                                            <span className="muted" style={{ display: 'block', fontSize: 'var(--text-sm)' }}>
                                                Saathi waits quietly for its name. Uses more battery.
                                            </span>
                                        </span>
                                        <input
                                            type="checkbox"
                                            checked={voice.wakeWordEnabled}
                                            onChange={(e) => updateVoice({ wakeWordEnabled: e.target.checked })}
                                            style={{ width: 22, height: 22, flexShrink: 0 }}
                                        />
                                    </label>

                                    <hr className="rule" style={{ margin: 'var(--s5) 0' }} />

                                    <label className="row row--between" style={{ gap: 'var(--s4)', cursor: 'pointer' }}>
                                        <span>
                                            <span style={{ fontWeight: 600 }}>Speak answers aloud</span>
                                            <span className="muted" style={{ display: 'block', fontSize: 'var(--text-sm)' }}>
                                                Turn off if you would rather only read them.
                                            </span>
                                        </span>
                                        <input
                                            type="checkbox"
                                            checked={voice.speakResponses}
                                            onChange={(e) => updateVoice({ speakResponses: e.target.checked })}
                                            style={{ width: 22, height: 22, flexShrink: 0 }}
                                        />
                                    </label>
                                </>
                            )}

                            <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 'var(--s5)' }}>
                                Speech is processed by your browser’s speech service, which may send
                                audio to the browser maker. Turn listening off to stop this entirely.
                            </p>
                        </div>
                    </section>
                )}

                {/* ---- Your data ---------------------------------------------- */}
                <section style={{ marginTop: 'var(--s12)', marginBottom: 'var(--s16)' }}>
                    <p className="eyebrow" style={{ paddingBottom: 'var(--s4)', borderBottom: '1px solid var(--rule)' }}>
                        <Download size={14} aria-hidden="true" />
                        Your data
                    </p>

                    <div className="panel panel--pad" style={{ marginTop: 'var(--s5)' }}>
                        <p className="prose">
                            Download everything SmritiSetu holds about you — your profile, your people,
                            your medicines and your care record.
                        </p>
                        <button
                            type="button"
                            className="btn btn--ghost"
                            onClick={exportData}
                            disabled={busy === 'export'}
                            style={{ marginTop: 'var(--s5)' }}
                        >
                            {busy === 'export'
                                ? <><span className="spinner" /> Preparing</>
                                : <><Download size={15} aria-hidden="true" /> Download my data</>}
                        </button>
                    </div>
                </section>
            </div>
        </main>
    )
}

export default Settings
