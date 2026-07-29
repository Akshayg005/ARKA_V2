/**
 * The route map, kept in one place so the navigation, crawl, accessibility and
 * visual suites all cover exactly the same surface. A route added to App.jsx
 * and not added here is a route nothing tests — so this list is the checklist.
 */

export const PUBLIC_ROUTES = [
    { path: '/', name: 'landing' },
    { path: '/login', name: 'login' },
    { path: '/forgot-password', name: 'forgot-password' }
]

export const PATIENT_ROUTES = [
    { path: '/patient', name: 'patient-home' },
    { path: '/patient/recognize', name: 'recognize' },
    { path: '/patient/objects', name: 'object-recognize' },
    { path: '/patient/medicines', name: 'medicines' },
    { path: '/patient/call', name: 'contacts' },
    { path: '/profile', name: 'patient-profile' },
    { path: '/settings', name: 'patient-settings' }
]

export const CARETAKER_ROUTES = [
    { path: '/dashboard', name: 'dashboard' },
    { path: '/dashboard/people', name: 'manage-people' },
    { path: '/dashboard/care', name: 'care-plan' },
    { path: '/profile', name: 'caretaker-profile' },
    { path: '/settings', name: 'caretaker-settings' }
]

/** Routes each role must be redirected away from. */
export const FORBIDDEN_FOR_PATIENT = ['/dashboard', '/dashboard/people', '/dashboard/care']
export const FORBIDDEN_FOR_CARETAKER = [
    '/patient',
    '/patient/recognize',
    '/patient/objects',
    '/patient/medicines',
    '/patient/call'
]

export const ALL_ROUTES = [...PUBLIC_ROUTES, ...PATIENT_ROUTES, ...CARETAKER_ROUTES]

/**
 * Console messages that are noise rather than defects.
 *
 * Kept deliberately short. Every entry here is a class of real error the suite
 * can no longer see, so anything added needs a reason next to it.
 */
export const IGNORED_CONSOLE = [
    /React Router Future Flag Warning/i,
    /Download the React DevTools/i,
    // Third-party CSS and tiles are stubbed out by the fixture, so the browser
    // reports them as failed loads.
    /Failed to load resource/i,
    /net::ERR_/i,
    // The realtime websocket has no mock — the app degrades to polling, which
    // is the behaviour under test elsewhere.
    /WebSocket/i,
    /realtime/i
]

export function isRealError(message) {
    return !IGNORED_CONSOLE.some(pattern => pattern.test(message))
}
