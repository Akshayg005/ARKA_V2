import { Link } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import {
    ArrowRight, ArrowDown, Camera, Volume2, Phone,
    Pill, MapPin, ShieldCheck, Heart
} from 'lucide-react'

const CAPABILITIES = [
    {
        icon: Camera,
        title: 'Recognise a face',
        body: 'Point the camera at someone. SmritiSetu says who they are in one plain line — no menus, no guessing.'
    },
    {
        icon: Volume2,
        title: 'Hear their story',
        body: 'Every person carries a short recording made by someone who loves them. It plays the moment they are recognised.'
    },
    {
        icon: Pill,
        title: 'Take the right pill, once',
        body: 'A dose appears only when it is due, with one button. Once confirmed it says so — pressing twice cannot log two doses.'
    },
    {
        icon: Phone,
        title: 'Call by face',
        body: 'Numbers go early in this illness. Faces go last. So the call list is faces — tap a person, the phone dials.'
    },
    {
        icon: MapPin,
        title: 'Stay within reach',
        body: 'Safe zones let a caretaker know if someone wanders, with a location and a directions link.'
    },
    {
        icon: Heart,
        title: 'Ask for help',
        body: 'One button tells the caretaker something is wrong and shares where they are. It works even without location.'
    }
]

function Landing() {
    const { user, profile } = useAuth()

    const destination = !user ? '/login' : profile?.role === 'patient' ? '/patient' : '/dashboard'
    const cta = !user ? 'Get started' : profile?.role === 'patient' ? 'Go to my home' : 'Go to dashboard'

    return (
        <main id="main" className="page">
            <div className="shell">

                {/* ---- Hero ------------------------------------------------- */}
                <section style={{ paddingBottom: 'var(--s20)' }}>
                    <p className="eyebrow eyebrow--clay reveal">
                        <Heart size={14} aria-hidden="true" />
                        Memory care, made gentle
                    </p>

                    <h1
                        className="display display--xl reveal"
                        style={{ marginTop: 'var(--s6)', maxWidth: '15ch', animationDelay: '60ms' }}
                    >
                        Every face, <em>remembered.</em>
                    </h1>

                    <p
                        className="lead reveal"
                        style={{ marginTop: 'var(--s8)', maxWidth: '48ch', fontSize: 'var(--text-lg)', animationDelay: '120ms' }}
                    >
                        A kind companion for people living with Alzheimer&rsquo;s — and for the
                        families who look after them. It remembers the things that are hard to
                        hold on to, and stays quiet the rest of the time.
                    </p>

                    <div
                        className="row row--wrap reveal"
                        style={{ marginTop: 'var(--s10)', gap: 'var(--s5)', animationDelay: '180ms' }}
                    >
                        <Link to={destination} className="btn btn--primary btn--lg">
                            {cta}
                            <ArrowRight size={17} aria-hidden="true" />
                        </Link>
                        <a href="#what-it-does" className="btn btn--ghost btn--lg">
                            See what it does
                            <ArrowDown size={16} aria-hidden="true" />
                        </a>
                    </div>
                </section>

                {/* ---- Capabilities ------------------------------------------ */}
                <section id="what-it-does">
                    <div className="row row--between row--wrap" style={{ marginBottom: 'var(--s8)', gap: 'var(--s4)' }}>
                        <h2 className="display display--m" style={{ maxWidth: '18ch' }}>
                            Six things it does well.
                        </h2>
                        <p className="prose" style={{ maxWidth: '34ch', marginBottom: 'var(--s1)' }}>
                            Each one replaces something this illness takes away, and nothing else
                            competes for attention.
                        </p>
                    </div>

                    <div className="grid grid--cards stagger">
                        {CAPABILITIES.map(({ icon: Icon, title, body }, i) => (
                            <article key={title} className="feature" style={{ '--i': i }}>
                                <span className="feature__icon">
                                    <Icon size={24} aria-hidden="true" />
                                </span>
                                <h3 className="display display--s">{title}</h3>
                                <p className="prose" style={{ marginTop: 'var(--s3)' }}>{body}</p>
                            </article>
                        ))}
                    </div>
                </section>

                {/* ---- Two audiences ----------------------------------------- */}
                <section id="who-its-for" style={{ marginTop: 'var(--s24)' }}>
                    <h2 className="display display--m" style={{ maxWidth: '20ch' }}>
                        Two people, two <em>very different</em> screens.
                    </h2>

                    <div className="columns columns--2" style={{ marginTop: 'var(--s8)' }}>
                        <div className="panel panel--pad">
                            <p className="eyebrow eyebrow--clay">For the patient</p>
                            <p className="prose" style={{ marginTop: 'var(--s4)', fontSize: 'var(--text-md)' }}>
                                Big targets, one decision per screen, and plain words. The home
                                screen names the day, shows a medicine only when it is due, and
                                keeps help one press away. Nothing blinks, counts down, or asks
                                them to remember where anything lives.
                            </p>
                        </div>

                        <div className="panel panel--pad">
                            <p className="eyebrow eyebrow--clay">For the caretaker</p>
                            <p className="prose" style={{ marginTop: 'var(--s4)', fontSize: 'var(--text-md)' }}>
                                A dense, capable dashboard: live alerts, adherence history, safe
                                zones on a map, and everything for one person in one place.
                                Detail here, calm there — the same data, shaped for who is
                                holding the phone.
                            </p>
                        </div>
                    </div>
                </section>

                {/* ---- Privacy ------------------------------------------------ */}
                <section id="privacy" style={{ marginTop: 'var(--s24)' }}>
                    <div
                        className="panel panel--pad"
                        style={{
                            display: 'grid',
                            gap: 'var(--s8)',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
                            alignItems: 'center',
                            padding: 'var(--s10)',
                            background: 'linear-gradient(150deg, var(--sage-wash), var(--paper-raised) 62%)'
                        }}
                    >
                        <div>
                            <span
                                className="feature__icon"
                                style={{ background: 'var(--paper-raised)', color: 'var(--sage)' }}
                            >
                                <ShieldCheck size={24} aria-hidden="true" />
                            </span>
                            <h2 className="display display--m" style={{ maxWidth: '14ch' }}>
                                Faces and voices stay private.
                            </h2>
                        </div>

                        <div className="stack" style={{ '--gap': 'var(--s4)' }}>
                            <p className="prose">
                                Photographs and recordings live in private storage and are reached
                                only through links that expire within the hour. Every record is
                                scoped to one patient and their assigned caretaker — enforced in
                                the database itself, not just in the interface.
                            </p>
                            <p className="mono muted">
                                Row-level security · Signed URLs · Role-scoped access
                            </p>
                        </div>
                    </div>
                </section>

                {/* ---- Close --------------------------------------------------- */}
                <section style={{ marginTop: 'var(--s24)', textAlign: 'center' }}>
                    <h2 className="display display--l" style={{ maxWidth: '18ch', marginInline: 'auto' }}>
                        Start with one face.
                    </h2>
                    <p className="lead" style={{ marginTop: 'var(--s5)', marginInline: 'auto', textAlign: 'center' }}>
                        Add a photograph, record a few words, and the rest follows.
                    </p>
                    <Link
                        to={destination}
                        className="btn btn--primary btn--lg"
                        style={{ marginTop: 'var(--s8)' }}
                    >
                        {cta}
                        <ArrowRight size={17} aria-hidden="true" />
                    </Link>
                </section>

                <footer
                    style={{
                        marginTop: 'var(--s24)',
                        paddingTop: 'var(--s6)',
                        borderTop: '1px solid var(--rule)'
                    }}
                >
                    <div className="row row--between row--wrap" style={{ gap: 'var(--s4)' }}>
                        <span className="mono muted"><em>SmritiSetu</em> · स्मृतिसेतु — Memory Care</span>
                        <span className="mono muted">Made with care, for people who give it</span>
                    </div>
                </footer>

            </div>
        </main>
    )
}

export default Landing
