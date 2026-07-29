import { test, expect } from './fixtures/mockBackend.js'
import { PATIENT_ROUTES, CARETAKER_ROUTES, PUBLIC_ROUTES } from './routes.js'
import { settle, openMenu } from './helpers.js'

/**
 * Link and route crawling.
 *
 * Walks every reachable in-app link from every route and checks it goes
 * somewhere real. The failure this catches is the quiet one: a `to="/dashbaord"`
 * typo does not throw, it just lands on the catch-all redirect, so the app looks
 * fine and the button silently does the wrong thing.
 */

const KNOWN_ROUTES = new Set([
    '/',
    '/login',
    '/forgot-password',
    '/auth/callback',
    '/patient',
    '/patient/recognize',
    '/patient/objects',
    '/patient/medicines',
    '/patient/call',
    '/profile',
    '/settings',
    '/dashboard',
    '/dashboard/people',
    '/dashboard/care'
])

/**
 * Every link on the page, as { href, text }, including inside the open drawer.
 */
async function collectLinks(page) {
    return page.$$eval('a[href]', anchors =>
        anchors
            .filter(a => a.offsetParent !== null || a.closest('[role="dialog"]'))
            .map(a => ({
                href: a.getAttribute('href'),
                absolute: a.href,
                text: (a.textContent || a.getAttribute('aria-label') || '').trim().slice(0, 60),
                target: a.getAttribute('target'),
                rel: a.getAttribute('rel')
            }))
    )
}

/** Split a href into what we can check locally vs. what points off-site. */
function classify(link, origin) {
    const { href } = link
    if (!href || href === '#') return 'empty'
    if (href.startsWith('mailto:') || href.startsWith('tel:')) return 'protocol'
    if (href.startsWith('#')) return 'anchor'
    if (link.absolute.startsWith(origin)) return 'internal'
    return 'external'
}

const ALL_ROLE_ROUTES = [
    ...PUBLIC_ROUTES.map(r => ({ ...r, role: 'anonymous' })),
    ...PATIENT_ROUTES.map(r => ({ ...r, role: 'patient' })),
    ...CARETAKER_ROUTES.map(r => ({ ...r, role: 'caretaker' }))
]

test.describe('every in-app link points at a real route', () => {
    for (const { path, name, role } of ALL_ROLE_ROUTES) {
        test(`${name} (${role})`, async ({ page, arka }) => {
            if (role === 'patient') await arka.signIn((await import('./fixtures/mockBackend.js')).PATIENT)
            if (role === 'caretaker') await arka.signIn((await import('./fixtures/mockBackend.js')).CARETAKER)

            await page.goto(path)
            await settle(page)

            // The drawer holds most of the navigation, so open it before
            // collecting or the crawl misses the primary nav entirely.
            if (role !== 'anonymous') await openMenu(page)

            const origin = new URL(page.url()).origin
            const links = await collectLinks(page)
            const broken = []

            for (const link of links) {
                const kind = classify(link, origin)
                if (kind !== 'internal') continue

                const pathname = new URL(link.absolute).pathname
                if (!KNOWN_ROUTES.has(pathname)) {
                    broken.push(`"${link.text}" -> ${link.href} (no such route)`)
                }
            }

            expect(broken, `broken in-app links on ${path}`).toEqual([])
        })
    }
})

test.describe('link hygiene', () => {
    for (const { path, name, role } of ALL_ROLE_ROUTES) {
        test(`${name} (${role}) has no placeholder or dead links`, async ({ page, arka }) => {
            const { PATIENT, CARETAKER } = await import('./fixtures/mockBackend.js')
            if (role === 'patient') await arka.signIn(PATIENT)
            if (role === 'caretaker') await arka.signIn(CARETAKER)

            await page.goto(path)
            await settle(page)
            if (role !== 'anonymous') await openMenu(page)

            const links = await collectLinks(page)

            const placeholders = links.filter(l =>
                !l.href || l.href === '#' || l.href === 'javascript:void(0)' || l.href === 'undefined'
                || l.href.includes('undefined') || l.href.includes('null')
            )

            expect(
                placeholders.map(l => `"${l.text}" -> ${l.href}`),
                `placeholder links on ${path}`
            ).toEqual([])
        })
    }

    test('every anchor link has a target on the page', async ({ page }) => {
        await page.goto('/')
        await settle(page)

        const origin = new URL(page.url()).origin
        const links = await collectLinks(page)
        const dangling = []

        for (const link of links) {
            const kind = classify(link, origin)
            const hash = kind === 'anchor'
                ? link.href.slice(1)
                : (kind === 'internal' ? new URL(link.absolute).hash.slice(1) : '')
            if (!hash) continue

            const exists = await page.locator(`[id="${hash.replace(/"/g, '\\"')}"]`).count() > 0
            if (!exists) dangling.push(`"${link.text}" -> #${hash}`)
        }

        expect(dangling, 'anchors with no matching element').toEqual([])
    })

    test('links that open a new tab are given rel="noopener"', async ({ page }) => {
        await page.goto('/')
        await settle(page)

        const links = await collectLinks(page)
        const unsafe = links.filter(
            l => l.target === '_blank' && !(l.rel || '').includes('noopener')
        )

        expect(unsafe.map(l => l.href), 'target=_blank without noopener').toEqual([])
    })
})

test.describe('landing page in-page navigation', () => {
    test('each landing anchor scrolls to its section', async ({ page }) => {
        await page.goto('/')
        await settle(page)

        const anchors = (await collectLinks(page)).filter(l => l.href?.startsWith('#') && l.href !== '#')

        for (const anchor of anchors) {
            const id = anchor.href.slice(1)
            await expect(
                page.locator(`[id="${id.replace(/"/g, '\\"')}"]`),
                `section for ${anchor.href}`
            ).toBeAttached()
        }
    })
})

test.describe('no route leaves the user stranded', () => {
    for (const { path, name, role } of ALL_ROLE_ROUTES) {
        test(`${name} (${role}) offers a way onward`, async ({ page, arka }) => {
            const { PATIENT, CARETAKER } = await import('./fixtures/mockBackend.js')
            if (role === 'patient') await arka.signIn(PATIENT)
            if (role === 'caretaker') await arka.signIn(CARETAKER)

            await page.goto(path)
            await settle(page)

            // Somewhere to go, or something to press. A screen with neither is
            // a dead end — the exact thing a disoriented user cannot recover
            // from on their own.
            const links = await page.locator('a[href]:visible').count()
            const buttons = await page.locator('button:visible').count()

            expect(links + buttons, `no interactive elements on ${path}`).toBeGreaterThan(0)
        })
    }
})
