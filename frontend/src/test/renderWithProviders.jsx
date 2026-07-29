import { render } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { vi } from 'vitest'

/**
 * A stand-in auth context.
 *
 * Component tests care about what the UI does for a signed-in patient, a
 * caretaker, or nobody — not about how Supabase establishes that. Passing the
 * context value directly keeps each test's premise visible in its own body.
 */
export function makeAuth(overrides = {}) {
    return {
        user: null,
        profile: null,
        loading: false,
        session: null,
        supabase: {},
        signIn: vi.fn(async () => ({ user: { role: 'patient' }, session: { access_token: 't' } })),
        signUp: vi.fn(async () => ({ user: { role: 'patient' }, session: { access_token: 't' } })),
        signOut: vi.fn(async () => {}),
        fetchProfile: vi.fn(async () => null),
        getToken: vi.fn(async () => 'test-token'),
        ...overrides
    }
}

export const PATIENT = {
    user: { id: 'patient-1', email: 'patient@example.com' },
    profile: { id: 'patient-1', role: 'patient', full_name: 'Pat Ient', public_id: 'ARKA-P-K7M2QX' },
    session: { access_token: 'patient-token' }
}

export const CARETAKER = {
    user: { id: 'caretaker-1', email: 'caretaker@example.com' },
    profile: { id: 'caretaker-1', role: 'caretaker', full_name: 'Cara Taker', public_id: 'ARKA-C-99ZZ11' },
    session: { access_token: 'caretaker-token' }
}

/**
 * Render a component inside a router, capturing navigation so a test can assert
 * where the user was sent without needing a real browser history.
 */
export function renderWithRouter(ui, { route = '/', routes = [] } = {}) {
    const seen = { path: route }

    function LocationProbe() {
        return null
    }

    const result = render(
        <MemoryRouter initialEntries={[route]}>
            <Routes>
                <Route path={route} element={ui} />
                {routes.map(({ path, element }) => (
                    <Route key={path} path={path} element={element} />
                ))}
                <Route path="*" element={<LocationProbe />} />
            </Routes>
        </MemoryRouter>
    )

    return { ...result, seen }
}
