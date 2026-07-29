import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/**
 * Route guard tests.
 *
 * Every page is stubbed to a single identifying string. That is deliberate:
 * these tests are about *which* page a given user reaches, and rendering the
 * real pages would drag their data fetching into a question about routing.
 */

let authState
const signOut = vi.fn()
vi.mock('../hooks/useAuth', () => ({
    useAuth: () => authState,
    AuthProvider: ({ children }) => children
}))

vi.mock('../hooks/useSmoothAnchor', () => ({ useSmoothAnchor: () => {} }))
vi.mock('../components/Navbar', () => ({ default: () => <nav>navbar</nav> }))
vi.mock('../components/ScrollToTop', () => ({ default: () => null }))

const stub = name => ({ default: () => <div>{name} page</div> })
vi.mock('../pages/Landing', () => stub('landing'))
vi.mock('../pages/Login', () => stub('login'))
vi.mock('../pages/AuthCallback', () => stub('auth-callback'))
vi.mock('../pages/PatientHome', () => stub('patient-home'))
vi.mock('../pages/Recognize', () => stub('recognize'))
vi.mock('../pages/ObjectRecognize', () => stub('object-recognize'))
vi.mock('../pages/Medicines', () => stub('medicines'))
vi.mock('../pages/Contacts', () => stub('contacts'))
vi.mock('../pages/CaretakerDashboard', () => stub('dashboard'))
vi.mock('../pages/ManagePeople', () => stub('manage-people'))
vi.mock('../pages/CarePlan', () => stub('care-plan'))
vi.mock('../pages/Profile', () => stub('profile'))
vi.mock('../pages/Settings', () => stub('settings'))

// App mounts its own BrowserRouter, so the entry point is the URL bar.
const App = (await import('../App')).default

function visit(path) {
    window.history.pushState({}, '', path)
    return render(<App />)
}

const SIGNED_OUT = { user: null, profile: null, loading: false, signOut }
const LOADING = { user: null, profile: null, loading: true, signOut }
const PATIENT = {
    user: { id: 'p1' },
    profile: { id: 'p1', role: 'patient' },
    loading: false,
    signOut
}
const CARETAKER = {
    user: { id: 'c1' },
    profile: { id: 'c1', role: 'caretaker' },
    loading: false,
    signOut
}
/** Signed in, but the profile row has not arrived yet. */
const PROFILE_PENDING = { user: { id: 'p1' }, profile: null, loading: false, signOut }

const PATIENT_ROUTES = [
    ['/patient', 'patient-home'],
    ['/patient/recognize', 'recognize'],
    ['/patient/objects', 'object-recognize'],
    ['/patient/medicines', 'medicines'],
    ['/patient/call', 'contacts']
]

const CARETAKER_ROUTES = [
    ['/dashboard', 'dashboard'],
    ['/dashboard/people', 'manage-people'],
    ['/dashboard/care', 'care-plan']
]

const SHARED_ROUTES = [
    ['/profile', 'profile'],
    ['/settings', 'settings']
]

beforeEach(() => {
    authState = SIGNED_OUT
    signOut.mockReset()
})

describe('public routes', () => {
    it.each([
        ['/', 'landing'],
        ['/login', 'login'],
        ['/auth/callback', 'auth-callback']
    ])('%s renders without a session', async (path, expected) => {
        visit(path)

        expect(await screen.findByText(`${expected} page`)).toBeInTheDocument()
    })

    it('renders the landing page for a signed-in user too', async () => {
        authState = PATIENT
        visit('/')

        expect(await screen.findByText('landing page')).toBeInTheDocument()
    })
})

describe('unknown routes', () => {
    it.each(['/nope', '/patient/nope', '/dashboard/nope/deeper', '/admin'])(
        'redirects %s to the landing page',
        async (path) => {
            visit(path)

            expect(await screen.findByText('landing page')).toBeInTheDocument()
        }
    )
})

describe('signed-out visitors', () => {
    it.each([...PATIENT_ROUTES, ...CARETAKER_ROUTES, ...SHARED_ROUTES])(
        'sends an anonymous visitor from %s to the sign-in page',
        async (path) => {
            visit(path)

            expect(await screen.findByText('login page')).toBeInTheDocument()
        }
    )

    it('shows a placeholder rather than the sign-in page while the session is still loading', async () => {
        authState = LOADING
        visit('/patient')

        expect(screen.queryByText('login page')).not.toBeInTheDocument()
        expect(screen.queryByText('patient-home page')).not.toBeInTheDocument()
    })
})

describe('patient access', () => {
    it.each(PATIENT_ROUTES)('lets a patient reach %s', async (path, expected) => {
        authState = PATIENT
        visit(path)

        expect(await screen.findByText(`${expected} page`)).toBeInTheDocument()
    })

    it.each(CARETAKER_ROUTES)('redirects a patient away from %s', async (path) => {
        authState = PATIENT
        visit(path)

        expect(await screen.findByText('patient-home page')).toBeInTheDocument()
    })

    it.each(SHARED_ROUTES)('lets a patient reach the shared route %s', async (path, expected) => {
        authState = PATIENT
        visit(path)

        expect(await screen.findByText(`${expected} page`)).toBeInTheDocument()
    })
})

describe('caretaker access', () => {
    it.each(CARETAKER_ROUTES)('lets a caretaker reach %s', async (path, expected) => {
        authState = CARETAKER
        visit(path)

        expect(await screen.findByText(`${expected} page`)).toBeInTheDocument()
    })

    it.each(PATIENT_ROUTES)('redirects a caretaker away from %s', async (path) => {
        authState = CARETAKER
        visit(path)

        expect(await screen.findByText('dashboard page')).toBeInTheDocument()
    })

    it.each(SHARED_ROUTES)('lets a caretaker reach the shared route %s', async (path, expected) => {
        authState = CARETAKER
        visit(path)

        expect(await screen.findByText(`${expected} page`)).toBeInTheDocument()
    })
})

describe('an unrecognised role', () => {
    // Unreachable today: profiles.role carries CHECK (role IN ('patient',
    // 'caretaker')). Covered anyway because the old failure mode was silent —
    // an unknown role was sent to /dashboard, which rejected it and sent it to
    // /dashboard again, rendering nothing at all. Whoever adds a third role
    // should get an explanation, not a white page.
    const UNKNOWN_ROLE = () => ({
        user: { id: 'x' },
        profile: { id: 'x', role: 'admin' },
        loading: false,
        signOut
    })

    it('never reaches a page it is not allowed on', async () => {
        authState = UNKNOWN_ROLE()
        visit('/patient')

        await waitFor(() => {
            expect(screen.queryByText('patient-home page')).not.toBeInTheDocument()
        })
    })

    it('explains the problem instead of rendering nothing', async () => {
        authState = UNKNOWN_ROLE()
        visit('/patient')

        expect(await screen.findByRole('alert')).toHaveTextContent(
            /account cannot open that page/i
        )
    })

    it('offers a way out', async () => {
        authState = UNKNOWN_ROLE()
        const user = userEvent.setup()
        visit('/patient')

        await user.click(await screen.findByRole('button', { name: /sign out/i }))

        await waitFor(() => expect(signOut).toHaveBeenCalled())
    })

    it('does not loop between the two dashboards', async () => {
        authState = UNKNOWN_ROLE()
        visit('/dashboard')

        // The old code redirected /dashboard to /dashboard forever.
        expect(await screen.findByRole('alert')).toBeInTheDocument()
        expect(screen.queryByText('dashboard page')).not.toBeInTheDocument()
    })

    it('still lets a known role through', async () => {
        authState = PATIENT
        visit('/patient')

        expect(await screen.findByText('patient-home page')).toBeInTheDocument()
    })
})

describe('waiting for a profile', () => {
    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
    })

    it('waits rather than bouncing the user off their own page', () => {
        authState = PROFILE_PENDING
        visit('/patient')

        expect(screen.queryByText('landing page')).not.toBeInTheDocument()
        expect(screen.queryByText('login page')).not.toBeInTheDocument()
        expect(screen.queryByText('patient-home page')).not.toBeInTheDocument()
    })

    // Waiting is right; waiting forever is the freeze users reported.
    it('gives up after 8 seconds and offers a way out', async () => {
        authState = PROFILE_PENDING
        visit('/patient')

        await act(async () => {
            vi.advanceTimersByTime(8100)
        })

        expect(await screen.findByRole('alert')).toHaveTextContent(
            /could not load your account details/i
        )
        expect(screen.getByRole('button', { name: /sign out/i })).toBeInTheDocument()
    })

    it('does not give up early', async () => {
        authState = PROFILE_PENDING
        visit('/patient')

        await act(async () => {
            vi.advanceTimersByTime(7000)
        })

        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('signs the user out when they take the way out', async () => {
        vi.useRealTimers()
        vi.useFakeTimers({ shouldAdvanceTime: true })
        authState = PROFILE_PENDING
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
        visit('/patient')

        await act(async () => {
            vi.advanceTimersByTime(8100)
        })
        await user.click(await screen.findByRole('button', { name: /sign out/i }))

        await waitFor(() => expect(signOut).toHaveBeenCalled())
    })
})

describe('page furniture', () => {
    it('offers a skip link ahead of the navigation', async () => {
        visit('/')

        const skip = await screen.findByText(/skip to content/i)
        expect(skip).toHaveAttribute('href', '#main')
    })

    it('renders the navbar on every page', async () => {
        authState = CARETAKER
        visit('/dashboard')

        expect(await screen.findByText('navbar')).toBeInTheDocument()
    })
})
