import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Link, NavLink, useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import {
    Home, User, Users, LogOut, Pill, Phone, HeartPulse, UserCircle, Settings, X
} from 'lucide-react'

// The patient's own screens keep "Home" always reachable — getting lost inside
// an app is the same problem as getting lost in a building.
const PATIENT_LINKS = [
    { to: '/patient', label: 'Home', icon: Home, end: true },
    { to: '/patient/recognize', label: 'Faces', icon: User },
    { to: '/patient/call', label: 'Call', icon: Phone },
    { to: '/patient/medicines', label: 'Medicines', icon: Pill },
    { to: '/profile', label: 'My details', icon: UserCircle },
    { to: '/settings', label: 'Settings', icon: Settings }
]

const CARETAKER_LINKS = [
    { to: '/dashboard', label: 'Dashboard', icon: Home, end: true },
    { to: '/dashboard/people', label: 'People', icon: Users },
    { to: '/dashboard/care', label: 'Care plan', icon: HeartPulse },
    { to: '/profile', label: 'Profile', icon: UserCircle },
    { to: '/settings', label: 'Settings', icon: Settings }
]

function Navbar() {
    const { user, profile, signOut } = useAuth()
    const navigate = useNavigate()
    const location = useLocation()

    const [open, setOpen] = useState(false)
    const drawerRef = useRef(null)
    const triggerRef = useRef(null)

    const role = profile?.role
    const links = role === 'patient' ? PATIENT_LINKS : role === 'caretaker' ? CARETAKER_LINKS : []

    // Any navigation closes the drawer, including the browser back button.
    useEffect(() => { setOpen(false) }, [location.pathname])

    // While the drawer is open it owns the screen: Escape closes it, the page
    // behind does not scroll, and focus starts inside rather than left behind
    // on the button.
    useEffect(() => {
        if (!open) return

        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                setOpen(false)
                triggerRef.current?.focus()
            }
        }

        const previousOverflow = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        document.addEventListener('keydown', onKeyDown)

        drawerRef.current?.querySelector('a, button')?.focus()

        return () => {
            document.body.style.overflow = previousOverflow
            document.removeEventListener('keydown', onKeyDown)
        }
    }, [open])

    const handleLogout = async () => {
        try {
            await signOut()
            navigate('/login')
        } catch (err) {
            console.error('Logout error:', err)
        }
    }

    return (
        <>
        <header className="masthead-nav">
            <div className={`shell masthead-nav__inner${user ? ' masthead-nav__inner--authed' : ''}`}>
                {!user ? (
                    <>
                        <Link to="/" className="wordmark" aria-label="SmritiSetu — home">SmritiSetu</Link>
                        <nav aria-label="Primary">
                            <ul className="navlist">
                                {/* Router links, not bare anchors: these target
                                    sections on the landing page, so they must
                                    navigate there first when you are elsewhere. */}
                                <li><Link to="/#what-it-does" className="navlink">What it does</Link></li>
                                <li><Link to="/#privacy" className="navlink">Privacy</Link></li>
                                <li style={{ marginLeft: 'var(--s3)' }}>
                                    <Link to="/login" className="btn btn--primary btn--sm">Sign in</Link>
                                </li>
                            </ul>
                        </nav>
                    </>
                ) : (
                    <>
                        <button
                            ref={triggerRef}
                            type="button"
                            className="hamburger"
                            aria-expanded={open}
                            aria-controls="main-drawer"
                            aria-label={open ? 'Close menu' : 'Open menu'}
                            onClick={() => setOpen(v => !v)}
                        >
                            <span className="hamburger__box" aria-hidden="true">
                                <span className="hamburger__bar" />
                                <span className="hamburger__bar" />
                                <span className="hamburger__bar" />
                            </span>
                        </button>

                        <Link to="/" className="wordmark" aria-label="SmritiSetu — home">SmritiSetu</Link>

                        {/* Invisible spacer to balance the 3-column grid so SmritiSetu stays centered */}
                        <span className="hamburger-spacer" aria-hidden="true" />
                    </>
                )}
            </div>
        </header>

        {user && open && createPortal(
            <>
                <div className="drawer__scrim" onClick={() => setOpen(false)} aria-hidden="true" />

                <nav
                    id="main-drawer"
                    ref={drawerRef}
                    className="drawer"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Menu"
                >
                    <div className="drawer__head">
                        <div className="row drawer__who" style={{ gap: 'var(--s3)' }}>
                            {profile?.avatar_url
                                ? <img className="drawer__avatar" src={profile.avatar_url} alt="" />
                                : <span className="drawer__avatar" aria-hidden="true" />}
                            <div style={{ minWidth: 0 }}>
                                <p style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {profile?.full_name || 'Your account'}
                                </p>
                                <p className="muted" style={{ fontSize: 'var(--text-xs)', textTransform: 'capitalize' }}>
                                    {role || '—'}
                                </p>
                            </div>
                        </div>

                        <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={() => { setOpen(false); triggerRef.current?.focus() }}
                            aria-label="Close menu"
                        >
                            <X size={16} aria-hidden="true" />
                        </button>
                    </div>

                    <ul className="drawer__list">
                        {links.map(({ to, label, icon: Icon, end }) => (
                            <li key={to}>
                                <NavLink
                                    to={to}
                                    end={end}
                                    className={({ isActive }) => `drawer__link${isActive ? ' is-active' : ''}`}
                                >
                                    <Icon size={19} aria-hidden="true" />
                                    <span>{label}</span>
                                </NavLink>
                            </li>
                        ))}
                    </ul>

                    <div className="drawer__foot">
                        <button
                            type="button"
                            onClick={handleLogout}
                            className="drawer__link drawer__link--danger"
                        >
                            <LogOut size={19} aria-hidden="true" />
                            <span>Sign out</span>
                        </button>
                    </div>
                </nav>
            </>,
            document.body
        )}
        </>
    )
}

export default Navbar
