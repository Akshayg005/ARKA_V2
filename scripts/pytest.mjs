#!/usr/bin/env node
/**
 * Run the ML service test suite through whichever Python is available.
 *
 * The suite needs the service's own virtualenv — it imports deepface, numpy and
 * fastapi, none of which are on a bare system Python. Rather than failing with
 * a stack trace about a missing module, this looks for the venv, and if it is
 * not there says what to run to create it.
 *
 * Skipping is deliberate rather than silent: `npm test` should not be blocked
 * on a machine where nobody has set up the Python side, but the reason has to
 * be visible in the output.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const ML = join(ROOT, 'ml-service')

const venvPython = process.platform === 'win32'
    ? join(ML, '.venv', 'Scripts', 'python.exe')
    : join(ML, '.venv', 'bin', 'python')

if (!existsSync(venvPython)) {
    console.log('ML tests skipped: no virtualenv at ml-service/.venv')
    console.log('  create it with:')
    console.log('    cd ml-service')
    console.log('    python -m venv .venv')
    console.log(`    ${process.platform === 'win32' ? '.venv\\Scripts\\pip' : '.venv/bin/pip'} install -r requirements-dev.txt`)
    process.exit(0)
}

const probe = spawnSync(venvPython, ['-m', 'pytest', '--version'], { cwd: ML, encoding: 'utf8' })
if (probe.status !== 0) {
    console.log('ML tests skipped: pytest is not installed in ml-service/.venv')
    console.log('  install it with:')
    console.log(`    ${process.platform === 'win32' ? '.venv\\Scripts\\pip' : '.venv/bin/pip'} install -r requirements-dev.txt`)
    process.exit(0)
}

const result = spawnSync(venvPython, ['-m', 'pytest', ...process.argv.slice(2)], {
    cwd: ML,
    stdio: 'inherit'
})

process.exit(result.status ?? 1)
