import { defineConfig, devices } from '@playwright/test'

/**
 * Playwright configuration for the SmritiSetu end-to-end suite.
 *
 * The suite drives the real frontend but never reaches Supabase or the Express
 * backend: every request is intercepted in the browser (see
 * e2e/fixtures/mockBackend.js). That makes a run hermetic — no credentials, no
 * seeded rows, no cross-talk between two people running it at once — which is
 * what lets it be a gate rather than a thing people rerun until it goes green.
 */
const PORT = 4173
const BASE_URL = `http://127.0.0.1:${PORT}`

export default defineConfig({
    testDir: './e2e',
    // A hung page should fail the test, not the whole run's time budget.
    timeout: 30_000,
    expect: {
        timeout: 7_000,
        toHaveScreenshot: {
            // Anti-aliasing and font hinting differ enough between machines to
            // trip a byte-exact comparison on renders that look identical.
            maxDiffPixelRatio: 0.02,
            animations: 'disabled'
        }
    },
    fullyParallel: true,
    // A committed `test.only` silently shrinks the suite to one test; on CI
    // that is a failure, not a preference.
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 2 : 0,
    workers: process.env.CI ? 2 : undefined,
    reporter: process.env.CI
        ? [['github'], ['html', { open: 'never' }], ['json', { outputFile: 'e2e-results.json' }]]
        : [['list'], ['html', { open: 'never' }]],

    use: {
        baseURL: BASE_URL,
        trace: 'on-first-retry',
        screenshot: 'only-on-failure',
        video: 'retain-on-failure',
        // Deterministic viewport: visual snapshots are meaningless otherwise.
        viewport: { width: 1280, height: 800 },
        // The app asks for these on load. Granting them up front stops a
        // browser permission prompt from blocking the page.
        permissions: ['geolocation'],
        geolocation: { latitude: 19.0596, longitude: 72.8295 },
        locale: 'en-GB',
        timezoneId: 'Europe/London'
    },

    projects: [
        {
            name: 'chromium',
            use: {
                ...devices['Desktop Chrome'],
                launchOptions: {
                    args: [
                        // Camera and microphone are core features here; a fake
                        // device lets the capture flows run unattended.
                        '--use-fake-ui-for-media-stream',
                        '--use-fake-device-for-media-stream'
                    ]
                }
            }
        },
        {
            // A patient using SmritiSetu is far more likely to be on a phone than a
            // laptop, so the mobile layout is a first-class target.
            name: 'mobile-chrome',
            use: { ...devices['Pixel 7'] },
            testIgnore: /visual\.spec\.js/
        }
    ],

    webServer: {
        // `--mode e2e` picks up frontend/.env.e2e, which points the Supabase
        // client at a host that only ever gets intercepted.
        //
        // `--host 127.0.0.1` is not cosmetic: Vite's default binds `localhost`,
        // which resolves to ::1 first on Windows, so polling 127.0.0.1 never
        // sees the server come up and the run dies on a webServer timeout.
        command: 'npm --prefix frontend run dev -- --mode e2e --port 4173 --strictPort --host 127.0.0.1',
        url: BASE_URL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        stdout: 'ignore',
        stderr: 'pipe'
    }
})
