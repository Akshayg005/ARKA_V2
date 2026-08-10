#!/usr/bin/env node
/**
 * SmritiSetu launcher.
 *
 * Written in Node rather than shell so that one command behaves identically in
 * PowerShell, cmd.exe, Git Bash, WSL, macOS and Linux. Node is already a hard
 * requirement for the backend, so this adds no new dependency — and it removes
 * the "double-clicking start.sh opens a text editor" failure on Windows.
 *
 *   npm start                 start everything
 *   npm start -- --check      verify the environment and exit
 *   npm start -- --no-ml      skip the Python inference service
 *   npm start -- --install    force a dependency reinstall
 *   npm stop                  free the ports from a previous run
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, copyFileSync, readFileSync, appendFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOG_DIR = join(ROOT, '.logs');
const IS_WIN = process.platform === 'win32';

const PORTS = {
    ml: Number(process.env.ML_PORT) || 8000,
    api: Number(process.env.API_PORT) || 3001,
    web: Number(process.env.WEB_PORT) || 5173
};

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opts = {
    noMl: flag('--no-ml'),
    install: flag('--install'),
    check: flag('--check'),
    stop: flag('--stop'),
    help: flag('--help') || flag('-h')
};

const unknown = args.filter(a => !['--no-ml', '--install', '--check', '--stop', '--help', '-h'].includes(a));
if (unknown.length) {
    console.error(`unknown option: ${unknown.join(', ')} (try --help)`);
    process.exit(2);
}

// ---------------------------------------------------------------- output ----
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => useColor ? `\x1b[${code}m` : '';
const DIM = c(2), RED = c(31), GRN = c(32), YEL = c(33), BLU = c(34), BLD = c(1), RST = c(0);

const step = (m) => console.log(`${BLU}::${RST} ${BLD}${m}${RST}`);
const ok = (m) => console.log(`   ${GRN}ok${RST} ${m}`);
const warn = (m) => console.log(`   ${YEL}!!${RST} ${m}`);
const note = (m) => console.log(`      ${DIM}${m}${RST}`);
const die = (m) => { console.error(`   ${RED}xx${RST} ${m}`); process.exit(1); };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

if (opts.help) {
    console.log(`
${BLD}SmritiSetu${RST} — start the whole stack with one command.

  ${BLD}npm start${RST}                  start ml-service, backend and frontend
  ${BLD}npm run check${RST}              verify the environment and exit
  ${BLD}npm stop${RST}                   free the ports from a previous run
  ${BLD}npm run start:no-ml${RST}        skip the Python inference service
  ${BLD}npm run reinstall${RST}          force a dependency reinstall first

On Windows you can also double-click ${BLD}start.cmd${RST}.
On macOS, Linux, WSL or Git Bash, ${BLD}./start.sh${RST} does the same thing.

Ports are overridable:  ${DIM}WEB_PORT=3000 API_PORT=4000 npm start${RST}
Logs stream to ${DIM}.logs/${RST}
`);
    process.exit(0);
}

// --------------------------------------------------------------- helpers ----
function which(cmd) {
    const probe = spawnSync(IS_WIN ? 'where' : 'which', [cmd], { encoding: 'utf8', shell: false });
    if (probe.status !== 0) return null;

    const hits = (probe.stdout || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (!hits.length) return null;

    // `where npm` lists the extensionless shell script *before* npm.cmd, and
    // Windows cannot spawn an extensionless file directly — it fails ENOENT.
    // Always prefer a genuinely executable extension.
    if (IS_WIN) {
        const runnable = hits.find(h => /\.(cmd|bat|exe)$/i.test(h));
        return runnable || hits[0];
    }
    return hits[0];
}


/** First interpreter that is genuinely Python >= 3.9. */
function findPython() {
    for (const cmd of IS_WIN ? ['python', 'py', 'python3'] : ['python3', 'python']) {
        if (!which(cmd)) continue;
        const r = spawnSync(cmd, ['-c', 'import sys; print(sys.version_info[:2] >= (3,9))'], { encoding: 'utf8' });
        if (r.status === 0 && (r.stdout || '').trim() === 'True') return cmd;
    }
    return null;
}

function portInUse(port) {
    return new Promise(resolve => {
        const srv = createServer();
        srv.once('error', (e) => resolve(e.code === 'EADDRINUSE'));
        srv.once('listening', () => srv.close(() => resolve(false)));
        srv.listen(port, '127.0.0.1');
    });
}

async function httpOk(url) {
    try {
        const ctl = AbortSignal.timeout(3000);
        const res = await fetch(url, { signal: ctl });
        return res.ok;
    } catch {
        return false;
    }
}

/** Kill a process and everything it spawned — vite and nodemon both fork. */
function killTree(pid) {
    if (!pid) return;
    try {
        if (IS_WIN) {
            spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
            try { process.kill(-pid, 'SIGTERM'); } catch { process.kill(pid, 'SIGTERM'); }
        }
    } catch { /* already gone */ }
}

/** Whatever is holding this port, end it. Used by --stop and port conflicts. */
function freePort(port) {
    if (IS_WIN) {
        const r = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' });
        const pids = new Set();
        for (const line of (r.stdout || '').split(/\r?\n/)) {
            const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)/);
            if (m && Number(m[1]) === port) pids.add(m[2]);
        }
        for (const pid of pids) spawnSync('taskkill', ['/PID', pid, '/T', '/F'], { stdio: 'ignore' });
        return pids.size > 0;
    }

    const r = spawnSync('lsof', ['-ti', `tcp:${port}`], { encoding: 'utf8' });
    const pids = (r.stdout || '').split('\n').filter(Boolean);
    for (const pid of pids) { try { process.kill(Number(pid), 'SIGKILL'); } catch { /* gone */ } }
    return pids.length > 0;
}

/** Read one key from a .env file, tolerating CRLF and surrounding quotes. */
function envValue(file, key) {
    if (!existsSync(file)) return '';
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
        const m = line.match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`));
        if (m) return m[1].trim().replace(/^["']|["']$/g, '');
    }
    return '';
}

function seedEnv(dir, label) {
    const env = join(dir, '.env');
    const example = join(dir, '.env.example');
    if (existsSync(env)) return true;
    if (existsSync(example)) {
        copyFileSync(example, env);
        warn(`created ${label}/.env from .env.example — fill in your keys`);
        return false;
    }
    warn(`${label}/.env is missing and there is no .env.example`);
    return false;
}

// ---------------------------------------------------------------- --stop ----
if (opts.stop) {
    console.log(`\n${BLU}::${RST} ${BLD}stopping any running SmritiSetu services${RST}`);
    let freed = 0;
    for (const [name, port] of Object.entries(PORTS)) {
        if (freePort(port)) { ok(`freed port ${port} (${name})`); freed++; }
    }
    console.log(freed ? '' : `   ${DIM}nothing was running${RST}\n`);
    process.exit(0);
}

// ============================================================== preflight ===
console.log(`\n${BLD}SmritiSetu${RST} ${DIM}— Alzheimer's Recognition & Knowledge Assistant${RST}`);
console.log(`${DIM}${ROOT}${RST}\n`);

step('checking prerequisites');

const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 18) die(`Node 18+ required (running ${process.version})`);
ok(`node ${process.version}`);

if (!which('npm')) die('npm not found (it ships with Node.js)');

let startMl = !opts.noMl;
let python = null;
if (startMl) {
    python = findPython();
    if (python) {
        const v = spawnSync(python, ['-c', 'import sys;print(".".join(map(str,sys.version_info[:3])))'], { encoding: 'utf8' });
        ok(`python ${(v.stdout || '').trim()}`);
    } else {
        warn('no Python 3.9+ found — starting without the ML service');
        note('face recognition and object detection will return 503');
        startMl = false;
    }
}

// ------------------------------------------------------------------ env ----
step('checking configuration');

let incomplete = false;
if (!seedEnv(join(ROOT, 'backend'), 'backend')) incomplete = true;
if (!seedEnv(join(ROOT, 'frontend'), 'frontend')) incomplete = true;
if (startMl) seedEnv(join(ROOT, 'ml-service'), 'ml-service');

const beEnv = join(ROOT, 'backend', '.env');
const feEnv = join(ROOT, 'frontend', '.env');

for (const key of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) {
    const v = envValue(beEnv, key);
    if (!v || v.includes('your-')) { warn(`backend/.env: ${key} is not set`); incomplete = true; }
}
for (const key of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']) {
    const v = envValue(feEnv, key);
    if (!v || v.includes('your-')) { warn(`frontend/.env: ${key} is not set`); incomplete = true; }
}

if (!envValue(beEnv, 'CARETAKER_INVITE_CODE')) {
    warn('CARETAKER_INVITE_CODE is not set — every caretaker signup will be rejected');
    note('generate one: node -e "console.log(require(\'crypto\').randomBytes(24).toString(\'hex\'))"');
}

const beToken = envValue(beEnv, 'ML_SERVICE_TOKEN');
const mlToken = envValue(join(ROOT, 'ml-service', '.env'), 'ML_SERVICE_TOKEN');
if (!beToken) {
    warn('ML_SERVICE_TOKEN is not set — the ML service will accept requests from anyone');
} else if (mlToken && beToken !== mlToken) {
    warn('ML_SERVICE_TOKEN differs between backend/.env and ml-service/.env');
    note('the backend\'s calls to the ML service would be rejected with 401');
}

if (incomplete) {
    console.log('');
    die('configuration incomplete — fill in the values above, then run again');
}
ok('environment looks complete');

// ---------------------------------------------------------------- ports ----
step('checking ports');
for (const [name, port] of [['backend', PORTS.api], ['frontend', PORTS.web]]) {
    if (await portInUse(port)) {
        die(`port ${port} (${name}) is already in use — run "npm stop" to clear a previous run`);
    }
}
if (startMl && await portInUse(PORTS.ml)) {
    warn(`port ${PORTS.ml} is in use — assuming an ML service is already running`);
    startMl = false;
}
ok('ports free');

if (opts.check) {
    console.log(`\n${GRN}environment is ready${RST} — run ${BLD}npm start${RST}\n`);
    process.exit(0);
}

// --------------------------------------------------------- dependencies ----
step('installing dependencies');
mkdirSync(LOG_DIR, { recursive: true });

function run(cmd, cmdArgs, cwd, logFile) {
    const r = spawnSync(cmd, cmdArgs, { cwd, encoding: 'utf8', shell: false });
    appendFileSync(logFile, (r.stdout || '') + (r.stderr || ''));
    return r.status === 0;
}

/**
 * Run a shell command line.
 *
 * Needed only for npm: since Node 20 (CVE-2024-27980) a .cmd shim on Windows
 * cannot be spawned without a shell. Passed as one string rather than an args
 * array, because the deprecation warning about unescaped arguments applies to
 * the array form. The project path never appears in the string — it goes
 * through `cwd` — so spaces in it stay harmless.
 */
function runShell(commandLine, cwd, logFile) {
    const r = spawnSync(commandLine, { cwd, encoding: 'utf8', shell: true });
    appendFileSync(logFile, (r.stdout || '') + (r.stderr || ''));
    return r.status === 0;
}

/**
 * Resolve a package's executable JS entry so it can be run with Node directly.
 * This sidesteps npm, .cmd shims and shells altogether for the long-running
 * services — one less moving part on every platform.
 */
function localBin(pkgDir, pkg, relative) {
    const p = join(pkgDir, 'node_modules', pkg, relative);
    return existsSync(p) ? p : null;
}

for (const [dir, label] of [['backend', 'backend'], ['frontend', 'frontend']]) {
    const path = join(ROOT, dir);
    if (opts.install || !existsSync(join(path, 'node_modules'))) {
        note(`npm install (${label}) — this can take a minute`);
        const log = join(LOG_DIR, `install-${label}.log`);
        if (!runShell('npm install --no-fund --no-audit', path, log)) {
            die(`npm install failed for ${label} — see ${log}`);
        }
    }
    ok(`${label} dependencies`);
}

let pythonRun = python;
if (startMl) {
    const mlDir = join(ROOT, 'ml-service');
    const venv = join(mlDir, '.venv');
    const log = join(LOG_DIR, 'install-ml.log');

    if (!existsSync(venv)) {
        note('creating the ml-service virtualenv');
        if (!run(python, ['-m', 'venv', '.venv'], mlDir, log)) {
            warn('could not create a virtualenv — using the system interpreter');
        }
    }

    const candidates = [join(venv, 'bin', 'python'), join(venv, 'Scripts', 'python.exe')];
    pythonRun = candidates.find(existsSync) || python;

    const hasDeps = spawnSync(pythonRun, ['-c', 'import fastapi, uvicorn'], { stdio: 'ignore' }).status === 0;
    if (opts.install || !hasDeps) {
        note('pip install — the first run downloads model weights, this is slow');
        run(pythonRun, ['-m', 'pip', 'install', '--upgrade', 'pip', '--quiet'], mlDir, log);
        if (!run(pythonRun, ['-m', 'pip', 'install', '-r', 'requirements.txt', '--quiet'], mlDir, log)) {
            warn('ML dependencies failed to install — starting without the ML service');
            note(`see ${log}`);
            startMl = false;
        }
    }
    if (startMl) ok('ml-service dependencies');
}

// -------------------------------------------------------------- startup ----
step('starting services');

const children = [];
let shuttingDown = false;

function launch(name, cmd, cmdArgs, cwd) {
    const out = join(LOG_DIR, `${name}.log`);
    try { unlinkSync(out); } catch { /* first run */ }

    const child = spawn(cmd, cmdArgs, {
        cwd,
        shell: false,
        detached: !IS_WIN,          // own process group on POSIX, so we can kill the tree
        stdio: ['ignore', 'pipe', 'pipe']
    });

    child.stdout.on('data', d => appendFileSync(out, d));
    child.stderr.on('data', d => appendFileSync(out, d));
    child.on('exit', (code) => {
        if (!shuttingDown && code !== 0 && code !== null) {
            warn(`${name} exited (code ${code}) — see ${out}`);
            shutdown(1);
        }
    });

    children.push({ name, child, log: out });
    return child;
}

async function waitFor(name, url, child, seconds, log) {
    for (let i = 0; i < seconds; i++) {
        if (child.exitCode !== null) {
            console.log('');
            warn(`${name} exited during startup — last lines of ${log}:`);
            try {
                const lines = readFileSync(log, 'utf8').trim().split('\n').slice(-15);
                lines.forEach(l => console.log(`      ${l}`));
            } catch { /* no log yet */ }
            return false;
        }
        if (await httpOk(url)) {
            // Cursor control only when a terminal is attached; otherwise the
            // escape codes end up literally in a redirected log file.
            if (useColor) process.stdout.write('\r\x1b[K');
            ok(`${name} ready  ${DIM}${url}${RST}`);
            return true;
        }
        if (useColor) process.stdout.write(`\r   ${DIM}··${RST} waiting for ${name} (${i + 1}s)`);
        await sleep(1000);
    }
    if (useColor) process.stdout.write('\r\x1b[K');
    warn(`${name} did not answer within ${seconds}s — continuing anyway`);
    note(`check ${log}`);
    return true;
}

function shutdown(code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${BLU}::${RST} ${BLD}stopping${RST}`);
    for (const { child } of children) killTree(child.pid);
    // Backstop: a detached grandchild can outlive its parent.
    setTimeout(() => {
        for (const port of Object.values(PORTS)) freePort(port);
        ok('all services stopped');
        process.exit(code);
    }, 400);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

if (startMl) {
    const ml = launch('ml-service', pythonRun,
        ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(PORTS.ml)],
        join(ROOT, 'ml-service'));
    // DeepFace downloads model weights on the first run; be patient.
    await waitFor('ml-service', `http://127.0.0.1:${PORTS.ml}/health`, ml, 180, join(LOG_DIR, 'ml-service.log'));
}

// Run the local binaries with this same Node rather than going through npm:
// no shell, no .cmd shim, no PATH lookup, and one less process in the tree.
const backendDir = join(ROOT, 'backend');
const nodemon = localBin(backendDir, 'nodemon', 'bin/nodemon.js');
const be = nodemon
    ? launch('backend', process.execPath, [nodemon, '--quiet', 'src/server.js'], backendDir)
    : launch('backend', process.execPath, ['src/server.js'], backendDir);
if (!await waitFor('backend', `http://127.0.0.1:${PORTS.api}/api/health`, be, 45, join(LOG_DIR, 'backend.log'))) {
    shutdown(1);
}

// Bind explicitly: vite's default "localhost" resolves to ::1 on some Windows
// setups, which the IPv4 health probe would never reach.
const frontendDir = join(ROOT, 'frontend');
const viteBin = localBin(frontendDir, 'vite', 'bin/vite.js');
if (!viteBin) die('vite is missing from frontend/node_modules — run "npm run reinstall"');

const fe = launch('frontend', process.execPath,
    [viteBin, '--host', '127.0.0.1', '--port', String(PORTS.web), '--strictPort'],
    frontendDir);
await waitFor('frontend', `http://127.0.0.1:${PORTS.web}/`, fe, 45, join(LOG_DIR, 'frontend.log'));

// ---------------------------------------------------------------- ready ----
console.log('');
console.log(`  ${BLD}SmritiSetu is running${RST}`);
console.log('');
console.log(`    app          ${BLD}http://localhost:${PORTS.web}${RST}`);
console.log(`    api          ${DIM}http://localhost:${PORTS.api}/api/health${RST}`);
console.log(startMl
    ? `    ml           ${DIM}http://localhost:${PORTS.ml}/health${RST}`
    : `    ml           ${YEL}not running — recognition returns 503${RST}`);
console.log('');
console.log(`    ${DIM}logs: .logs/*.log     stop: Ctrl-C${RST}`);
console.log('');

// Keep the process alive; children own the work from here.
process.stdin.resume();
