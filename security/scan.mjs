#!/usr/bin/env node
/**
 * Pre-release security scan.
 *
 * Four checks, each of which has a specific failure in mind:
 *
 *   1. dependencies  — a known CVE reachable from installed code
 *   2. secrets       — a credential committed to the repository
 *   3. env hygiene   — a .env file that is not ignored, or an example that
 *                      carries a real value
 *   4. configuration — a deployment setting that is safe locally and dangerous
 *                      in production
 *
 * Exits non-zero when anything at or above the chosen severity is found, so it
 * can gate a release rather than produce a report nobody reads.
 *
 *   node security/scan.mjs                 # fail on high and critical
 *   node security/scan.mjs --level moderate
 *   node security/scan.mjs --json
 */
import { execSync } from 'node:child_process'
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const args = process.argv.slice(2)
const flag = name => args.includes(`--${name}`)
const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`)
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const FAIL_LEVEL = option('level', 'high')
const SEVERITY_ORDER = ['info', 'low', 'moderate', 'high', 'critical']
const findings = []

function record(severity, area, message, detail) {
    findings.push({ severity, area, message, detail })
}

function atOrAbove(severity, threshold) {
    return SEVERITY_ORDER.indexOf(severity) >= SEVERITY_ORDER.indexOf(threshold)
}

function run(command, cwd) {
    try {
        return { ok: true, out: execSync(command, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
    } catch (err) {
        // Several of these tools exit non-zero *because* they found something,
        // so stdout still holds the report and must not be discarded.
        return { ok: false, out: err.stdout || '', err: err.stderr || err.message }
    }
}

// ============================================================
// 1. Dependency vulnerabilities
// ============================================================

const NODE_PACKAGES = [
    { name: 'workspace', dir: ROOT },
    { name: 'backend', dir: join(ROOT, 'backend') },
    { name: 'frontend', dir: join(ROOT, 'frontend') }
]

/** Parse `npm audit --json`, returning a map of package -> vulnerability. */
function auditPackages(dir, productionOnly) {
    const command = productionOnly ? 'npm audit --omit=dev --json' : 'npm audit --json'
    const { out } = run(command, dir)
    if (!out.trim()) return null

    try {
        return JSON.parse(out).vulnerabilities || {}
    } catch {
        return null
    }
}

/**
 * Dependency vulnerabilities, split by whether the package actually ships.
 *
 * A CVE in jest or vite is not the same risk as one in axios. The build tools
 * never reach a user, and blocking a release on them means the gate is red
 * permanently — at which point people stop reading it, which costs more than
 * the vulnerabilities do.
 *
 * So production dependencies are reported at their real severity and block a
 * release; dev-only ones are reported at "low" and do not. They are still
 * listed, because a compromised build tool is a real supply-chain concern —
 * just not one that should stop a deploy at two in the morning.
 */
function scanNodeDependencies() {
    for (const pkg of NODE_PACKAGES) {
        if (!existsSync(join(pkg.dir, 'package.json'))) continue

        const all = auditPackages(pkg.dir, false)
        const production = auditPackages(pkg.dir, true)

        if (all === null) {
            record('info', 'dependencies', `${pkg.name}: could not read npm audit output`)
            continue
        }

        // `--omit=dev` failing is not fatal; without it everything is treated
        // as shipping, which errs toward reporting more rather than less.
        const shipped = new Set(Object.keys(production || all))

        for (const [name, vuln] of Object.entries(all)) {
            const severity = vuln.severity || 'low'
            const ships = shipped.has(name)
            const via = (vuln.via || [])
                .map(v => (typeof v === 'string' ? v : v.title))
                .filter(Boolean)

            record(
                ships ? severity : 'low',
                'dependencies',
                ships
                    ? `${pkg.name}: ${name} (${severity})`
                    : `${pkg.name}: ${name} (${severity}, build-time only)`,
                ships
                    ? (via.join('; ') || 'transitive')
                    : `does not ship to users — ${via.join('; ') || 'transitive'}`
            )
        }
    }
}

function scanPythonDependencies() {
    const mlDir = join(ROOT, 'ml-service')
    if (!existsSync(mlDir)) return

    const python = process.platform === 'win32'
        ? join(mlDir, '.venv', 'Scripts', 'python.exe')
        : join(mlDir, '.venv', 'bin', 'python')

    if (!existsSync(python)) {
        record('info', 'dependencies', 'ml-service: no virtualenv found, skipping pip audit')
        return
    }

    const probe = run(`"${python}" -m pip_audit --version`, mlDir)
    if (!probe.ok) {
        record(
            'info',
            'dependencies',
            'ml-service: pip-audit is not installed',
            'install it with: pip install pip-audit'
        )
        return
    }

    const { out } = run(`"${python}" -m pip_audit --format json`, mlDir)
    try {
        const report = JSON.parse(out)
        for (const dep of report.dependencies || []) {
            for (const vuln of dep.vulns || []) {
                record(
                    'high',
                    'dependencies',
                    `ml-service: ${dep.name} ${dep.version} — ${vuln.id}`,
                    (vuln.fix_versions || []).join(', ') || 'no fix published'
                )
            }
        }
    } catch {
        record('info', 'dependencies', 'ml-service: could not parse pip-audit output')
    }
}

// ============================================================
// 2. Committed secrets
// ============================================================

/**
 * Patterns for credentials that would be a real incident if committed.
 *
 * Deliberately specific. A generic /secret|token|key/ matcher produces enough
 * noise that the scan stops being read, which is worse than not running it.
 */
const SECRET_PATTERNS = [
    {
        name: 'Supabase service_role JWT',
        // The service key bypasses row-level security entirely.
        pattern: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]*(?:c2VydmljZV9yb2xl|InNlcnZpY2Vfcm9sZSI)[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+/,
        severity: 'critical'
    },
    { name: 'AWS access key id', pattern: /\bAKIA[0-9A-Z]{16}\b/, severity: 'critical' },
    { name: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, severity: 'critical' },
    { name: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/, severity: 'high' },
    { name: 'Slack token', pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/, severity: 'high' },
    { name: 'Stripe secret key', pattern: /\bsk_live_[0-9a-zA-Z]{24,}\b/, severity: 'critical' },
    { name: 'private key block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/, severity: 'critical' },
    { name: 'generic JWT', pattern: /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/, severity: 'high' }
]

const SKIP_DIRS = new Set([
    'node_modules', '.git', 'dist', 'build', 'coverage', '.venv',
    'test-results', 'playwright-report', '__pycache__', '.pytest_cache',
    'temp_uploads'
])

const SKIP_EXTENSIONS = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svg',
    '.pt', '.onnx', '.h5', '.pb', '.bin', '.woff', '.woff2', '.ttf',
    '.mp4', '.webm', '.pdf', '.zip', '.lock'
])

function* walk(dir) {
    for (const entry of readdirSync(dir)) {
        if (SKIP_DIRS.has(entry)) continue
        const full = join(dir, entry)
        let stats
        try {
            stats = statSync(full)
        } catch {
            continue
        }
        if (stats.isDirectory()) {
            yield* walk(full)
        } else if (stats.size < 2 * 1024 * 1024) {
            const dot = entry.lastIndexOf('.')
            const ext = dot >= 0 ? entry.slice(dot).toLowerCase() : ''
            if (!SKIP_EXTENSIONS.has(ext)) yield full
        }
    }
}

/** Files that are allowed to contain credential-shaped strings. */
function isExempt(relativePath) {
    const parts = relativePath.split(sep)
    // Test fixtures deliberately carry fake tokens; flagging them trains people
    // to ignore this scan.
    if (parts.includes('e2e') || parts.includes('__tests__') || parts.includes('tests')) return true
    if (parts.includes('test-utils') || parts.includes('security')) return true
    if (relativePath.endsWith('.env.example')) return true
    if (relativePath.endsWith('.env.test') || relativePath.endsWith('.env.e2e')) return true
    return false
}

/**
 * The set of files git actually tracks.
 *
 * A secret only leaks when it is committed. A local .env is *supposed* to hold
 * live credentials — that is what it is for — so scanning the working tree
 * flags every developer's machine as critical and the scan stops meaning
 * anything. Tracked files are the ones that leave the laptop.
 *
 * Returns null outside a git checkout, in which case the walk falls back to the
 * whole tree, since nothing can be ruled out.
 */
function trackedFiles() {
    const result = run('git ls-files', ROOT)
    if (!result.ok) return null
    return new Set(
        result.out
            .split('\n')
            .map(f => f.trim())
            .filter(Boolean)
            .map(f => f.split('/').join(sep))
    )
}

function scanForSecrets() {
    const tracked = trackedFiles()
    if (!tracked) {
        record(
            'info',
            'secrets',
            'not a git checkout — scanning the whole working tree',
            'findings may include files that would never be committed'
        )
    }

    for (const file of walk(ROOT)) {
        const rel = relative(ROOT, file)
        if (tracked && !tracked.has(rel)) continue
        if (isExempt(rel)) continue

        let content
        try {
            content = readFileSync(file, 'utf8')
        } catch {
            continue
        }
        if (content.includes(' ')) continue

        for (const { name, pattern, severity } of SECRET_PATTERNS) {
            const match = content.match(pattern)
            if (!match) continue

            const line = content.slice(0, match.index).split('\n').length
            record(
                severity,
                'secrets',
                `${name} in ${rel}:${line}`,
                // Never print the credential itself — this output goes to CI logs.
                `matched ${match[0].length} characters, redacted`
            )
        }
    }
}

// ============================================================
// 3. Environment file hygiene
// ============================================================

function scanEnvFiles() {
    const gitignorePath = join(ROOT, '.gitignore')
    const gitignore = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf8') : ''

    const ignoresEnv = gitignore.split('\n').some(line => {
        const trimmed = line.trim()
        return trimmed === '.env' || trimmed === '*.env' || trimmed === '**/.env'
    })

    if (!ignoresEnv) {
        record(
            'critical',
            'env',
            '.env is not listed in .gitignore',
            'a developer running `git add .` would commit live credentials'
        )
    }

    // A .env tracked by git is already leaked, regardless of what .gitignore
    // says now — ignoring a file does not untrack it.
    const tracked = run('git ls-files', ROOT)
    if (tracked.ok) {
        for (const file of tracked.out.split('\n').map(f => f.trim()).filter(Boolean)) {
            const base = file.split('/').pop()
            if (base === '.env' || (base.startsWith('.env.') && !base.endsWith('.example')
                && !base.endsWith('.test') && !base.endsWith('.e2e'))) {
                record('critical', 'env', `${file} is tracked by git`, 'remove it from the index and rotate its contents')
            }
        }
    }

    // An example file with a real-looking value gets copied verbatim.
    for (const dir of [ROOT, join(ROOT, 'backend'), join(ROOT, 'frontend'), join(ROOT, 'ml-service')]) {
        const example = join(dir, '.env.example')
        if (!existsSync(example)) continue

        const content = readFileSync(example, 'utf8')
        for (const line of content.split('\n')) {
            const match = line.match(/^([A-Z0-9_]+)\s*=\s*(.+)$/)
            if (!match) continue
            const [, key, rawValue] = match
            const value = rawValue.trim()
            if (!value) continue

            const looksReal = /^eyJ/.test(value)
                || /^AIza/.test(value)
                || (value.length > 30 && !/your|example|change|placeholder|xxx|<|\.\.\./i.test(value))

            if (looksReal) {
                record(
                    'high',
                    'env',
                    `${relative(ROOT, example)} sets ${key} to what looks like a real value`,
                    'example files are copied verbatim; use an obvious placeholder'
                )
            }
        }
    }
}

// ============================================================
// 4. Deployment configuration
// ============================================================

function scanConfiguration() {
    const serverPath = join(ROOT, 'backend', 'src', 'server.js')
    if (!existsSync(serverPath)) return

    const server = readFileSync(serverPath, 'utf8')

    if (!server.includes('helmet(')) {
        record('high', 'config', 'backend does not install helmet', 'security headers would be absent')
    }
    if (!server.includes('rateLimit(')) {
        record('high', 'config', 'backend has no rate limiting')
    }
    if (!/limit:\s*['"]\d+[mk]b['"]/i.test(server)) {
        record('moderate', 'config', 'no explicit body size limit on the JSON parser')
    }

    // A wildcard CORS origin alongside credentials is the combination that
    // lets any site make authenticated requests as the signed-in user.
    if (/origin:\s*['"]\*['"]/.test(server) && /credentials:\s*true/.test(server)) {
        record('critical', 'config', 'CORS allows any origin while sending credentials')
    }

    for (const envFile of [
        join(ROOT, 'backend', '.env'),
        join(ROOT, 'ml-service', '.env')
    ]) {
        if (!existsSync(envFile)) continue
        const content = readFileSync(envFile, 'utf8')
        const where = relative(ROOT, envFile)

        const inviteCode = content.match(/^CARETAKER_INVITE_CODE\s*=\s*(.*)$/m)
        if (inviteCode && inviteCode[1].trim().length > 0 && inviteCode[1].trim().length < 16) {
            record('high', 'config', `${where}: CARETAKER_INVITE_CODE is short enough to guess`)
        }
        if (inviteCode && inviteCode[1].trim().length === 0) {
            record('moderate', 'config', `${where}: CARETAKER_INVITE_CODE is empty — every caretaker signup will 403`)
        }

        const mlToken = content.match(/^ML_SERVICE_TOKEN\s*=\s*(.*)$/m)
        if (mlToken && mlToken[1].trim().length === 0) {
            record(
                'high',
                'config',
                `${where}: ML_SERVICE_TOKEN is empty`,
                'the inference service binds 0.0.0.0 and would accept anonymous requests'
            )
        }
    }
}

// ============================================================
// Report
// ============================================================

function main() {
    scanNodeDependencies()
    scanPythonDependencies()
    scanForSecrets()
    scanEnvFiles()
    scanConfiguration()

    const blocking = findings.filter(f => atOrAbove(f.severity, FAIL_LEVEL))

    if (flag('json')) {
        console.log(JSON.stringify({ findings, blocking: blocking.length, failLevel: FAIL_LEVEL }, null, 2))
        process.exitCode = blocking.length > 0 ? 1 : 0
        return
    }

    console.log(`SmritiSetu security scan — failing at "${FAIL_LEVEL}" and above\n`)

    const byArea = {}
    for (const finding of findings) {
        (byArea[finding.area] ||= []).push(finding)
    }

    for (const area of ['dependencies', 'secrets', 'env', 'config']) {
        const items = byArea[area] || []
        console.log(`${area} (${items.length})`)
        if (items.length === 0) {
            console.log('  clean')
        }
        for (const item of items.sort(
            (a, b) => SEVERITY_ORDER.indexOf(b.severity) - SEVERITY_ORDER.indexOf(a.severity)
        )) {
            console.log(`  [${item.severity.padEnd(8)}] ${item.message}`)
            if (item.detail) console.log(`             ${item.detail}`)
        }
        console.log('')
    }

    const counts = SEVERITY_ORDER.map(
        s => `${s}: ${findings.filter(f => f.severity === s).length}`
    ).join('  ')
    console.log('='.repeat(64))
    console.log(counts)

    if (blocking.length > 0) {
        console.log(`\n${blocking.length} finding(s) at or above "${FAIL_LEVEL}" — release blocked.`)
        process.exitCode = 1
    } else {
        console.log(`\nNothing at or above "${FAIL_LEVEL}". Clear to release.`)
    }
}

main()
