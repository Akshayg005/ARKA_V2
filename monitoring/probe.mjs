#!/usr/bin/env node
/**
 * Production synthetic monitoring.
 *
 * Automated tests answer "did we break it?". This answers "is it working right
 * now, for a real user, in production?" — which is a different question, and
 * the only one that catches an expired certificate, an exhausted connection
 * pool, a model that failed to load after a restart, or a dependency that went
 * down on its own schedule rather than ours.
 *
 * Every check states what it means for a *person* using SmritiSetu, because an alert
 * that says "check 7 failed" tells whoever is woken up nothing about whether to
 * get out of bed. On this product the distinction is real: a slow dashboard is
 * a nuisance, an SOS endpoint that does not answer is somebody's emergency.
 *
 *   node monitoring/probe.mjs --api https://api.arka.example --web https://arka.example
 *   node monitoring/probe.mjs --once --json          # for a cron or a Lambda
 *   node monitoring/probe.mjs --watch --interval 60  # continuous, locally
 */
import { argv, exit } from 'node:process'

const args = argv.slice(2)
const flag = name => args.includes(`--${name}`)
const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`)
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const API = (option('api', process.env.ARKA_API_URL || 'http://localhost:3001')).replace(/\/$/, '')
const WEB = (option('web', process.env.ARKA_WEB_URL || 'http://localhost:5173')).replace(/\/$/, '')
const ML = (option('ml', process.env.ARKA_ML_URL || '')).replace(/\/$/, '')
const INTERVAL = Number(option('interval', 60)) * 1000
const TIMEOUT = Number(option('timeout', 10)) * 1000

/**
 * Severity decides who gets woken up.
 *
 *   page — a patient cannot get help, or cannot use the app at all
 *   warn — degraded; a person would notice but is not in danger
 *   info — worth recording, not worth waking anyone for
 */
const PAGE = 'page'
const WARN = 'warn'
const INFO = 'info'

async function fetchWithTimeout(url, options = {}) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT)
    const started = Date.now()
    try {
        const response = await fetch(url, { ...options, signal: controller.signal })
        return { response, ms: Date.now() - started }
    } finally {
        clearTimeout(timer)
    }
}

/**
 * Each check returns { ok, severity, summary, detail?, ms? }.
 * A thrown error is treated as a failure at the check's declared severity.
 */
const CHECKS = [
    {
        name: 'api-reachable',
        severity: PAGE,
        impact: 'Nobody can sign in or use any feature.',
        async run() {
            const { response, ms } = await fetchWithTimeout(`${API}/api/health`)
            if (!response.ok) {
                return { ok: false, summary: `health check returned ${response.status}`, ms }
            }
            const body = await response.json()
            if (body.status !== 'healthy') {
                return { ok: false, summary: `health check reports "${body.status}"`, ms }
            }
            return { ok: true, summary: `healthy in ${ms}ms`, ms }
        }
    },
    {
        name: 'api-latency',
        severity: WARN,
        impact: 'The app feels slow. Users on poor connections may see timeouts.',
        // A patient tapping "get help" should not wait. 1s on the cheapest
        // endpoint means something upstream is already struggling.
        async run() {
            const { ms } = await fetchWithTimeout(`${API}/api/health`)
            if (ms > 1000) return { ok: false, summary: `health check took ${ms}ms (budget 1000ms)`, ms }
            return { ok: true, summary: `${ms}ms`, ms }
        }
    },
    {
        name: 'auth-rejects-anonymous',
        severity: PAGE,
        impact: 'If this fails open, one patient could see another patient’s data.',
        async run() {
            const { response, ms } = await fetchWithTimeout(`${API}/api/people`)
            if (response.status !== 401) {
                return {
                    ok: false,
                    summary: `unauthenticated read returned ${response.status}, expected 401`,
                    detail: 'authentication may be failing open — treat as a data exposure until proven otherwise',
                    ms
                }
            }
            return { ok: true, summary: 'anonymous access refused', ms }
        }
    },
    {
        name: 'auth-rejects-forged-token',
        severity: PAGE,
        impact: 'A forged token being accepted is a full account takeover.',
        async run() {
            const { response, ms } = await fetchWithTimeout(`${API}/api/people`, {
                headers: { Authorization: 'Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJhZG1pbiJ9.' }
            })
            if (response.status !== 401) {
                return { ok: false, summary: `forged token returned ${response.status}, expected 401`, ms }
            }
            return { ok: true, summary: 'forged token refused', ms }
        }
    },
    {
        name: 'security-headers',
        severity: WARN,
        impact: 'The app is exposed to clickjacking or content-sniffing attacks.',
        async run() {
            const { response, ms } = await fetchWithTimeout(`${API}/api/health`)
            const missing = []
            if (response.headers.get('x-content-type-options') !== 'nosniff') missing.push('X-Content-Type-Options')
            if (!response.headers.get('strict-transport-security')) missing.push('Strict-Transport-Security')
            if (!response.headers.get('x-frame-options') && !response.headers.get('content-security-policy')) {
                missing.push('X-Frame-Options or CSP')
            }
            if (response.headers.get('x-powered-by')) missing.push('X-Powered-By is still being sent')

            if (missing.length) return { ok: false, summary: `missing: ${missing.join(', ')}`, ms }
            return { ok: true, summary: 'headers present', ms }
        }
    },
    {
        name: 'rate-limiting-active',
        severity: WARN,
        impact: 'Credential stuffing against the login endpoint would go unthrottled.',
        async run() {
            // Deliberately modest: enough to trip the limiter, not enough to be
            // an attack in its own right. The limiter allows 20 per 15 minutes.
            const attempts = 25
            const results = []
            for (let i = 0; i < attempts; i += 1) {
                const { response } = await fetchWithTimeout(`${API}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        email: 'monitoring-probe@arka.invalid',
                        password: 'deliberately-wrong-password'
                    })
                })
                results.push(response.status)
            }
            const throttled = results.filter(s => s === 429).length
            if (throttled === 0) {
                return { ok: false, summary: `${attempts} failed logins, none throttled` }
            }
            return { ok: true, summary: `throttled after ${results.indexOf(429) + 1} attempts` }
        }
    },
    {
        name: 'web-app-loads',
        severity: PAGE,
        impact: 'The site is down. Nobody can reach SmritiSetu at all.',
        async run() {
            const { response, ms } = await fetchWithTimeout(WEB)
            if (!response.ok) return { ok: false, summary: `returned ${response.status}`, ms }
            const html = await response.text()
            if (!html.includes('<div id="root"')) {
                return { ok: false, summary: 'response is not the SmritiSetu shell', ms }
            }
            return { ok: true, summary: `served in ${ms}ms`, ms }
        }
    },
    {
        name: 'web-assets-resolve',
        severity: PAGE,
        impact: 'The page loads but stays blank — the JavaScript bundle is missing.',
        async run() {
            const { response } = await fetchWithTimeout(WEB)
            const html = await response.text()
            const script = html.match(/<script[^>]+src="([^"]+)"/)
            if (!script) return { ok: false, summary: 'no script tag in the served HTML' }

            const url = script[1].startsWith('http') ? script[1] : `${WEB}${script[1]}`
            const asset = await fetchWithTimeout(url)
            if (!asset.response.ok) {
                return { ok: false, summary: `bundle ${script[1]} returned ${asset.response.status}` }
            }
            return { ok: true, summary: 'bundle resolves', ms: asset.ms }
        }
    },
    {
        name: 'tls-certificate',
        severity: PAGE,
        impact: 'Browsers will refuse to open the site.',
        async run() {
            if (!WEB.startsWith('https://')) {
                return { ok: true, severity: INFO, summary: 'not HTTPS — skipped' }
            }
            // A handshake failure surfaces as a thrown fetch error, which the
            // runner reports at this check's severity.
            const { response, ms } = await fetchWithTimeout(WEB)
            return { ok: response.ok, summary: `TLS handshake succeeded in ${ms}ms`, ms }
        }
    }
]

const ML_CHECKS = [
    {
        name: 'ml-service-healthy',
        severity: WARN,
        impact: 'Face and object recognition stop working. The rest of SmritiSetu is unaffected.',
        async run() {
            const { response, ms } = await fetchWithTimeout(`${ML}/health`)
            if (!response.ok) return { ok: false, summary: `returned ${response.status}`, ms }
            const body = await response.json()

            const down = []
            if (!body.deepface_available) down.push('face embedding')
            if (!body.yolo_available) down.push('object detection')
            if (down.length) {
                return { ok: false, summary: `models not loaded: ${down.join(', ')}`, ms }
            }
            if (body.embedding_dim !== 512) {
                return {
                    ok: false,
                    summary: `embedding width is ${body.embedding_dim}, expected 512`,
                    detail: 'stored embeddings would no longer be comparable — recognition will silently mismatch',
                    ms
                }
            }
            return { ok: true, summary: `models loaded, up ${Math.round(body.uptime_seconds)}s`, ms }
        }
    },
    {
        name: 'ml-service-not-public',
        severity: PAGE,
        impact: 'Anyone on the internet could run inference on your hardware.',
        async run() {
            const { response, ms } = await fetchWithTimeout(`${ML}/embed`, {
                method: 'POST',
                body: new FormData()
            })
            // 401 is the wanted answer. 422 means it got past the token check
            // and only failed validation, which means the token is not set.
            if (response.status === 422) {
                return {
                    ok: false,
                    summary: 'inference endpoint accepted an unauthenticated request',
                    detail: 'ML_SERVICE_TOKEN is not set on the service',
                    ms
                }
            }
            return { ok: true, summary: 'inference requires the service token', ms }
        }
    }
]

async function runCheck(check) {
    const started = Date.now()
    try {
        const result = await check.run()
        return {
            name: check.name,
            severity: result.severity || check.severity,
            impact: check.impact,
            ...result,
            ms: result.ms ?? Date.now() - started
        }
    } catch (err) {
        return {
            name: check.name,
            severity: check.severity,
            impact: check.impact,
            ok: false,
            summary: err.name === 'AbortError'
                ? `no response within ${TIMEOUT / 1000}s`
                : err.message,
            ms: Date.now() - started
        }
    }
}

async function runAll() {
    const checks = ML ? [...CHECKS, ...ML_CHECKS] : CHECKS
    const results = await Promise.all(checks.map(runCheck))

    const failures = results.filter(r => !r.ok)
    const paging = failures.filter(r => r.severity === PAGE)

    return {
        timestamp: new Date().toISOString(),
        targets: { api: API, web: WEB, ml: ML || null },
        results,
        summary: {
            total: results.length,
            passed: results.length - failures.length,
            failed: failures.length,
            paging: paging.length
        }
    }
}

function printReport(report) {
    console.log(`\n${report.timestamp}`)
    console.log(`api ${report.targets.api}  web ${report.targets.web}${report.targets.ml ? `  ml ${report.targets.ml}` : ''}`)
    console.log('-'.repeat(72))

    for (const r of report.results) {
        const mark = r.ok ? 'ok  ' : (r.severity === PAGE ? 'PAGE' : 'WARN')
        console.log(`${mark}  ${r.name.padEnd(26)} ${r.summary}`)
        if (!r.ok) {
            console.log(`      impact: ${r.impact}`)
            if (r.detail) console.log(`      ${r.detail}`)
        }
    }

    console.log('-'.repeat(72))
    const { passed, total, paging } = report.summary
    console.log(`${passed}/${total} healthy${paging > 0 ? `  —  ${paging} PAGING` : ''}`)
}

async function main() {
    if (flag('watch')) {
        console.log(`Probing every ${INTERVAL / 1000}s. Ctrl-C to stop.`)
        // eslint-disable-next-line no-constant-condition
        while (true) {
            const report = await runAll()
            if (flag('json')) console.log(JSON.stringify(report))
            else printReport(report)
            await new Promise(resolve => setTimeout(resolve, INTERVAL))
        }
    }

    const report = await runAll()
    if (flag('json')) {
        console.log(JSON.stringify(report, null, 2))
    } else {
        printReport(report)
    }

    // Exit code carries the severity so a cron wrapper can decide whether to
    // page: 0 healthy, 1 degraded, 2 someone should be woken up.
    if (report.summary.paging > 0) exit(2)
    if (report.summary.failed > 0) exit(1)
    exit(0)
}

main()
