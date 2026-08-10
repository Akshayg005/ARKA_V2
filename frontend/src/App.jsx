import { useState, useEffect } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider, useAuth } from './hooks/useAuth'
import { useSmoothAnchor } from './hooks/useSmoothAnchor'
import Navbar from './components/Navbar'
import ScrollToTop from './components/ScrollToTop'
import ReminderAnnouncer from './components/ReminderAnnouncer'
import PageSkeleton, { RowsSkeleton } from './components/Skeleton'
import Landing from './pages/Landing'
import Login from './pages/Login'
import AuthCallback from './pages/AuthCallback'
import ForgotPassword from './pages/ForgotPassword'
import PatientHome from './pages/PatientHome'
import Recognize from './pages/Recognize'
import ObjectRecognize from './pages/ObjectRecognize'
import Medicines from './pages/Medicines'
import Contacts from './pages/Contacts'
import CaretakerDashboard from './pages/CaretakerDashboard'
import ManagePeople from './pages/ManagePeople'
import CarePlan from './pages/CarePlan'
import Profile from './pages/Profile'
import Settings from './pages/Settings'

/**
 * Where each role belongs when it lands somewhere it may not be.
 *
 * A lookup rather than a ternary, so a role that is not in it is visibly
 * unhandled instead of quietly falling through to the caretaker dashboard.
 */
const HOME_FOR_ROLE = {
    patient: '/patient',
    caretaker: '/dashboard'
}

function ProtectedRoute({ children, allowedRoles }) {
    const { user, profile, loading, signOut } = useAuth()

    // How long to keep waiting for a profile before assuming it is not coming.
    // Without a bound this wait was unbounded: a session the server had already
    // rejected still set `user`, so the profile fetch failed silently and the
    // page sat on a spinner forever with no way out. Waiting is right; waiting
    // indefinitely is what people reported as the app freezing.
    const [waitedTooLong, setWaitedTooLong] = useState(false)

    useEffect(() => {
        if (!user || profile) {
            setWaitedTooLong(false)
            return
        }
        const timer = setTimeout(() => setWaitedTooLong(true), 8000)
        return () => clearTimeout(timer)
    }, [user, profile])

    if (loading) {
        return (
            <PageSkeleton label="Loading">
                <RowsSkeleton count={3} />
            </PageSkeleton>
        )
    }

    if (!user) {
        return <Navigate to="/login" replace />
    }

    // The profile arrives a moment after the session on a fresh signup. Sending
    // the user to "/" in that window would bounce them off their own home page.
    if (allowedRoles && !profile) {
        if (!waitedTooLong) {
            return (
                <PageSkeleton label="Loading your account">
                    <RowsSkeleton count={3} />
                </PageSkeleton>
            )
        }

        // Always leave a way out. A caretaker stuck here can at least sign back
        // in; a patient is not left staring at a screen that does nothing.
        return (
            <div className="page page--center">
                <div className="notice notice--error" role="alert" style={{ maxWidth: '42ch' }}>
                    <p>We could not load your account details.</p>
                    <p className="muted" style={{ fontSize: 'var(--text-sm)', marginTop: 'var(--s2)' }}>
                        Your session may have expired. Signing in again usually fixes this.
                    </p>
                    <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        style={{ marginTop: 'var(--s4)' }}
                        onClick={() => signOut()}
                    >
                        Sign out
                    </button>
                </div>
            </div>
        )
    }

    if (allowedRoles && !allowedRoles.includes(profile.role)) {
        const home = HOME_FOR_ROLE[profile.role]

        // A role with no home of its own cannot be redirected anywhere.
        //
        // This used to send anything unrecognised to /dashboard, which then
        // rejected it and sent it to /dashboard again — a loop that rendered
        // nothing at all. The user got a blank white page, with no error and no
        // way out. `profiles.role` is constrained to two values today, so this
        // was unreachable, but it would have been the silent result of adding a
        // third.
        if (!home) {
            return (
                <div className="page page--center">
                    <div className="notice notice--error" role="alert" style={{ maxWidth: '42ch' }}>
                        <p>This account cannot open that page.</p>
                        <p className="muted" style={{ fontSize: 'var(--text-sm)', marginTop: 'var(--s2)' }}>
                            Its account type is not one SmritiSetu recognises. Signing in again may
                            help; if it does not, whoever set the account up will need to look
                            at it.
                        </p>
                        <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            style={{ marginTop: 'var(--s4)' }}
                            onClick={() => signOut()}
                        >
                            Sign out
                        </button>
                    </div>
                </div>
            )
        }

        return <Navigate to={home} replace />
    }

    return children
}

const patientOnly = (element) => (
    <ProtectedRoute allowedRoles={['patient']}>{element}</ProtectedRoute>
)

const caretakerOnly = (element) => (
    <ProtectedRoute allowedRoles={['caretaker']}>{element}</ProtectedRoute>
)

function AppRoutes() {
    // Registered once for the whole app so every in-page #link glides.
    useSmoothAnchor()

    return (
        <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/login" element={<Login />} />
            <Route path="/auth/callback" element={<AuthCallback />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />

            <Route path="/patient" element={patientOnly(<PatientHome />)} />
            <Route path="/patient/recognize" element={patientOnly(<Recognize />)} />
            <Route path="/patient/objects" element={patientOnly(<ObjectRecognize />)} />
            <Route path="/patient/medicines" element={patientOnly(<Medicines />)} />
            <Route path="/patient/call" element={patientOnly(<Contacts />)} />

            {/* Both roles have a profile; the page adapts to which. */}
            <Route path="/profile" element={
                <ProtectedRoute allowedRoles={['patient', 'caretaker']}><Profile /></ProtectedRoute>
            } />

            {/* Both roles have settings; the page adapts to which. */}
            <Route path="/settings" element={
                <ProtectedRoute allowedRoles={['patient', 'caretaker']}><Settings /></ProtectedRoute>
            } />

            <Route path="/dashboard" element={caretakerOnly(<CaretakerDashboard />)} />
            <Route path="/dashboard/people" element={caretakerOnly(<ManagePeople />)} />
            <Route path="/dashboard/care" element={caretakerOnly(<CarePlan />)} />

            <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
    )
}

function App() {
    return (
        <BrowserRouter>
            <AuthProvider>
                <ScrollToTop />
                <a href="#main" className="skip-link">Skip to content</a>
                <Navbar />
                <AppRoutes />
                {/* Outside the routes: a reminder set for five o'clock has to
                    arrive at five o'clock whatever page the patient is on. */}
                <ReminderAnnouncer />
            </AuthProvider>
        </BrowserRouter>
    )
}

export default App
