import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { api, recordActivity } from '../services/api'
import PageSkeleton, { CardsSkeleton } from '../components/Skeleton'
import { ArrowLeft, Phone, User, Star } from 'lucide-react'

/**
 * One-tap calling.
 *
 * Recalling a phone number, or navigating a contacts app, is exactly the kind
 * of task this illness takes away first. Recognising a face is one of the last.
 * So the call list is faces: tap the person, the phone dials.
 */
function Contacts() {
    const [contacts, setContacts] = useState([])
    const [loading, setLoading] = useState(true)

    useEffect(() => {
        let cancelled = false

        async function load() {
            try {
                const { people } = await api.people.list()
                const callable = (people || [])
                    .filter(p => p.phone)
                    .sort((a, b) => {
                        // Emergency contacts first, then alphabetical — a stable
                        // order matters more here than anywhere else in the app,
                        // because people navigate by position once they learn it.
                        if (a.is_emergency_contact !== b.is_emergency_contact) {
                            return a.is_emergency_contact ? -1 : 1
                        }
                        return a.name.localeCompare(b.name)
                    })
                if (!cancelled) setContacts(callable)
            } catch (err) {
                console.error('Load contacts error:', err)
            } finally {
                if (!cancelled) setLoading(false)
            }
        }

        load()
        return () => { cancelled = true }
    }, [])

    if (loading) {
        return (
            <PageSkeleton label="Loading your contacts">
                <CardsSkeleton count={4} />
            </PageSkeleton>
        )
    }

    return (
        <main id="main" className="page">
            <div className="shell shell--narrow">

                <Link to="/patient" className="link link--arrow muted" style={{ fontSize: 'var(--text-sm)' }}>
                    <ArrowLeft size={15} aria-hidden="true" />
                    Home
                </Link>

                <h1 className="display display--m" style={{ marginTop: 'var(--s5)' }}>
                    Call someone
                </h1>

                {contacts.length === 0 ? (
                    <div className="empty">
                        <Phone size={30} className="muted" aria-hidden="true" />
                        <div>
                            <h2 className="display display--s">No phone numbers yet</h2>
                            <p className="prose" style={{ marginTop: 'var(--s2)' }}>
                                Your caretaker can add phone numbers to the people you know, and
                                they will appear here.
                            </p>
                        </div>
                    </div>
                ) : (
                    <>
                        <p className="lead" style={{ marginTop: 'var(--s3)' }}>
                            Tap a person to call them.
                        </p>

                        <ul className="stagger" style={{ listStyle: 'none', marginTop: 'var(--s8)', display: 'grid', gap: 'var(--s4)' }}>
                            {contacts.map((person, i) => (
                                <li key={person.id} style={{ '--i': i }}>
                                    <a
                                        href={`tel:${person.phone.replace(/[^\d+]/g, '')}`}
                                        // Records the intent to call, which is
                                        // all the browser can observe — whether
                                        // the call connected happens in the
                                        // dialer, out of our reach.
                                        onClick={() => recordActivity(
                                            'call',
                                            person.relationship
                                                ? `Called ${person.name} (${person.relationship})`
                                                : `Called ${person.name}`,
                                            { person_id: person.id, note: 'Opened the dialer' }
                                        )}
                                        className="calm-action"
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            minHeight: '140px',
                                            gap: 'var(--s5)'
                                        }}
                                        aria-label={`Call ${person.name}${person.relationship ? `, your ${person.relationship}` : ''}`}
                                    >
                                        <ContactPortrait person={person} />

                                        <span style={{ flex: 1, minWidth: 0 }}>
                                            <span
                                                className="calm-action__title"
                                                style={{ display: 'block', marginTop: 0 }}
                                            >
                                                {person.name}
                                            </span>
                                            {person.relationship && (
                                                <span className="calm-action__hint" style={{ display: 'block' }}>
                                                    {person.relationship}
                                                </span>
                                            )}
                                            <span className="muted" style={{ display: 'block', fontSize: 'var(--text-sm)', marginTop: 'var(--s1)' }}>
                                                {person.phone}
                                            </span>
                                        </span>

                                        {person.is_emergency_contact && (
                                            <Star
                                                size={18}
                                                aria-label="Emergency contact"
                                                style={{ color: 'var(--clay)', flexShrink: 0 }}
                                            />
                                        )}

                                        <Phone
                                            size={30}
                                            aria-hidden="true"
                                            style={{ color: 'var(--clay)', flexShrink: 0 }}
                                        />
                                    </a>
                                </li>
                            ))}
                        </ul>
                    </>
                )}

                <p className="muted" style={{ marginTop: 'var(--s8)', fontSize: 'var(--text-md)' }}>
                    If nobody answers and you need help, go back and press
                    &ldquo;Get help now&rdquo;.
                </p>

            </div>
        </main>
    )
}

/** Face if we have one, initial otherwise — never an empty grey box. */
function ContactPortrait({ person }) {
    const [src, setSrc] = useState(null)
    const [failed, setFailed] = useState(false)

    useEffect(() => {
        if (!person.image_path) return
        let cancelled = false

        api.upload.getDownloadUrl('faces', person.image_path)
            .then(({ signedUrl }) => { if (!cancelled) setSrc(signedUrl) })
            .catch(() => { if (!cancelled) setFailed(true) })

        return () => { cancelled = true }
    }, [person.image_path])

    const box = {
        width: 112, height: 112, flexShrink: 0,
        borderRadius: 'var(--r-sm)',
        background: 'var(--paper-sunken)',
        overflow: 'hidden',
        display: 'flex', alignItems: 'center', justifyContent: 'center'
    }

    if (src && !failed) {
        return (
            <span style={box}>
                <img
                    src={src}
                    alt=""
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    onError={() => setFailed(true)}
                />
            </span>
        )
    }

    return (
        <span style={box}>
            {person.name
                ? <span className="display" style={{ fontSize: '2.5rem', color: 'var(--ink-muted)' }}>
                    {person.name.trim()[0].toUpperCase()}
                  </span>
                : <User size={26} className="muted" aria-hidden="true" />}
        </span>
    )
}

export default Contacts
