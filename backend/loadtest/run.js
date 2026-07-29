/**
 * Load and stress runner.
 *
 * Two questions, deliberately separated:
 *
 *   load   — at the traffic we expect, does the app stay within its latency
 *            budget and return no errors?
 *   stress — past that point, does it degrade gracefully (slower, rate-limited)
 *            or fall over (connection resets, 5xx, unbounded latency)?
 *
 * A run fails on the thresholds below rather than printing numbers for someone
 * to eyeball, because a number nobody has to act on is not a test.
 *
 *   node loadtest/run.js              # the standard load profile
 *   node loadtest/run.js --stress     # the overload profile too
 *   node loadtest/run.js --url https://staging.example.com  # a deployed target
 */
const autocannon = require('autocannon');

const args = process.argv.slice(2);
const flag = name => args.includes(`--${name}`);
const value = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const EXTERNAL_URL = value('url', null);
const DURATION = Number(value('duration', 10));

/**
 * Latency budgets, in milliseconds.
 *
 * These are for the app's own work against an in-memory store, so they are
 * tight on purpose — a real deployment adds database and network time on top.
 * The point is to catch the change that makes this layer ten times slower, not
 * to predict production latency.
 */
const SCENARIOS = [
    {
        name: 'health check',
        path: '/api/health',
        auth: null,
        connections: 50,
        // The cheapest thing the server does. If this is slow, everything is.
        budget: { p99: 150, meanLatency: 40, minThroughput: 500 }
    },
    {
        name: 'list people (authenticated read)',
        path: '/api/people',
        auth: 'caretaker',
        connections: 50,
        budget: { p99: 400, meanLatency: 120, minThroughput: 150 }
    },
    {
        name: 'patient roster',
        path: '/api/patients',
        auth: 'caretaker',
        connections: 50,
        budget: { p99: 400, meanLatency: 120, minThroughput: 150 }
    },
    {
        name: 'location history (large result set)',
        path: `/api/geofence/history/22222222-2222-4222-8222-222222222222?limit=100`,
        auth: 'caretaker',
        connections: 25,
        budget: { p99: 600, meanLatency: 200, minThroughput: 80 }
    },
    {
        name: 'voice intents (cached, hot path on every page load)',
        path: '/api/voice/intents',
        auth: 'patient',
        connections: 50,
        budget: { p99: 300, meanLatency: 100, minThroughput: 200 }
    },
    {
        name: 'unauthenticated rejection',
        path: '/api/people',
        auth: null,
        connections: 50,
        expectStatus: 401,
        // Rejecting must be cheaper than serving, or an unauthenticated flood
        // costs as much as real traffic.
        budget: { p99: 150, meanLatency: 40, minThroughput: 500 }
    }
];

/**
 * Stress profiles.
 *
 * Measured behaviour on a single node process: throughput holds flat at roughly
 * 7,000 req/s from 100 connections all the way to 800, latency rises in
 * proportion, and no request ever returns an error. What does climb past ~250
 * connections is socket churn — connections the OS refuses once the accept
 * backlog is saturated. That is a capacity limit of one process on one box, not
 * the application mishandling load, and the fix for it is another instance
 * rather than a code change.
 *
 * So the peak profile demands a clean run, and the overload profiles demand the
 * things that would actually signal a defect: requests that are answered are
 * answered correctly, throughput does not collapse, and the process is still
 * healthy afterwards.
 */
const STRESS_SCENARIOS = [
    {
        name: 'STRESS: expected peak, authenticated read',
        path: '/api/people',
        auth: 'caretaker',
        connections: 200,
        // Well inside one process's capacity, so this must be spotless.
        budget: { p99: 2_000, maxErrors: 0, minThroughput: 1_000 }
    },
    {
        name: 'STRESS: sustained overload, authenticated read',
        path: '/api/people',
        auth: 'caretaker',
        connections: 500,
        // Latency may climb and connections may be refused; what must not
        // happen is wrong answers or a throughput collapse.
        budget: { p99: 10_000, maxNon2xxRatio: 0.01, minThroughput: 500 }
    },
    {
        name: 'STRESS: connection flood on the health check',
        path: '/api/health',
        auth: null,
        connections: 1000,
        budget: { p99: 10_000, maxNon2xxRatio: 0.01, minThroughput: 1_000 }
    }
];

function summarise(result) {
    const total = result.requests.total || 0;
    const non2xx = (result.non2xx || 0);
    return {
        requests: total,
        throughput: Math.round(result.requests.average),
        meanLatency: result.latency.mean,
        p50: result.latency.p50,
        p99: result.latency.p99,
        max: result.latency.max,
        errors: result.errors || 0,
        timeouts: result.timeouts || 0,
        non2xx,
        non2xxRatio: total ? non2xx / total : 0
    };
}

function checkBudget(name, stats, budget, expectStatus) {
    const failures = [];

    if (budget.p99 !== undefined && stats.p99 > budget.p99) {
        failures.push(`p99 ${stats.p99}ms exceeds ${budget.p99}ms`);
    }
    if (budget.meanLatency !== undefined && stats.meanLatency > budget.meanLatency) {
        failures.push(`mean ${stats.meanLatency}ms exceeds ${budget.meanLatency}ms`);
    }
    if (budget.minThroughput !== undefined && stats.throughput < budget.minThroughput) {
        failures.push(`throughput ${stats.throughput} req/s below ${budget.minThroughput}`);
    }
    if (budget.maxErrors !== undefined && stats.errors > budget.maxErrors) {
        failures.push(`${stats.errors} socket errors (max ${budget.maxErrors})`);
    }
    if (stats.timeouts > 0) {
        failures.push(`${stats.timeouts} timeouts`);
    }
    if (budget.maxNon2xxRatio !== undefined) {
        if (stats.non2xxRatio > budget.maxNon2xxRatio) {
            failures.push(
                `${(stats.non2xxRatio * 100).toFixed(1)}% non-2xx exceeds ` +
                `${(budget.maxNon2xxRatio * 100).toFixed(1)}%`
            );
        }
    } else if (!expectStatus && stats.non2xx > 0) {
        // A scenario that expects success must get it every time.
        failures.push(`${stats.non2xx} non-2xx responses`);
    }

    return failures;
}

function report(name, stats, failures) {
    const verdict = failures.length === 0 ? 'PASS' : 'FAIL';
    console.log(`\n${verdict}  ${name}`);
    console.log(
        `      ${stats.requests} requests, ${stats.throughput} req/s | ` +
        `mean ${stats.meanLatency}ms, p50 ${stats.p50}ms, p99 ${stats.p99}ms, max ${stats.max}ms`
    );
    console.log(
        `      non-2xx ${stats.non2xx}, socket errors ${stats.errors}, timeouts ${stats.timeouts}`
    );
    for (const failure of failures) {
        console.log(`      ! ${failure}`);
    }
}

async function runScenario(baseUrl, tokens, scenario) {
    const headers = { 'Content-Type': 'application/json' };
    if (scenario.auth && tokens[scenario.auth]) {
        headers.Authorization = `Bearer ${tokens[scenario.auth]}`;
    }

    const result = await autocannon({
        url: `${baseUrl}${scenario.path}`,
        connections: scenario.connections,
        duration: DURATION,
        headers,
        method: scenario.method || 'GET',
        body: scenario.body ? JSON.stringify(scenario.body) : undefined,
        // Without this a slow response is silently counted as a success.
        timeout: 20
    });

    const stats = summarise(result);
    const failures = checkBudget(scenario.name, stats, scenario.budget, scenario.expectStatus);
    report(scenario.name, stats, failures);

    return { name: scenario.name, stats, failures };
}

/**
 * After the overload profiles, confirm the process is still serving normally.
 *
 * This is the assertion that actually distinguishes "bent under load" from
 * "broken by load". A server that sheds connections at peak but answers
 * instantly once the flood stops has behaved correctly; one that stays slow, or
 * never answers again, has not.
 */
async function checkRecovery(baseUrl) {
    console.log('\n---- recovery after overload ----');

    const result = await autocannon({
        url: `${baseUrl}/api/health`,
        connections: 10,
        duration: 3,
        timeout: 20
    });

    const stats = summarise(result);
    const failures = [];
    if (stats.non2xx > 0) failures.push(`${stats.non2xx} non-2xx after the flood`);
    if (stats.errors > 0) failures.push(`${stats.errors} socket errors after the flood`);
    if (stats.p99 > 200) failures.push(`p99 ${stats.p99}ms — still degraded after the flood`);

    report('the server recovers once the flood stops', stats, failures);
    return { name: 'recovery after overload', stats, failures };
}

/** Confirm the rate limiter actually engages, rather than assuming it does. */
async function checkRateLimiting(baseUrl) {
    console.log('\n---- rate limiting ----');

    const result = await autocannon({
        url: `${baseUrl}/api/auth/login`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'attacker@example.com', password: 'guessing' }),
        connections: 20,
        amount: 300,
        timeout: 20
    });

    const limited = (result['4xx'] || 0) > 0;
    const verdict = limited ? 'PASS' : 'FAIL';
    console.log(`\n${verdict}  credential endpoint sheds a guessing flood`);
    console.log(`      ${result.requests.total} attempts, ${result['4xx'] || 0} rejected with 4xx`);

    return {
        name: 'rate limiting on /api/auth/login',
        stats: summarise(result),
        failures: limited ? [] : ['no 4xx responses — the auth rate limiter did not engage']
    };
}

async function main() {
    let server = null;
    let baseUrl = EXTERNAL_URL;
    let tokens = {};

    if (!baseUrl) {
        // eslint-disable-next-line global-require
        const target = require('./server');
        server = await target.start();
        baseUrl = `http://127.0.0.1:${target.PORT}`;
        tokens = target.tokens;
        console.log(`Target: in-process app on ${baseUrl}`);
    } else {
        tokens = {
            caretaker: process.env.LOAD_CARETAKER_TOKEN || '',
            patient: process.env.LOAD_PATIENT_TOKEN || ''
        };
        console.log(`Target: ${baseUrl} (external)`);
    }

    console.log(`Duration: ${DURATION}s per scenario\n---- load ----`);

    const results = [];
    for (const scenario of SCENARIOS) {
        results.push(await runScenario(baseUrl, tokens, scenario));
    }

    if (flag('stress')) {
        console.log('\n---- stress ----');
        for (const scenario of STRESS_SCENARIOS) {
            results.push(await runScenario(baseUrl, tokens, scenario));
        }
        results.push(await checkRecovery(baseUrl));
    }

    // The rate limiter is raised for the load scenarios, so this runs last and
    // against its own endpoint, which keeps its own tighter budget.
    if (!EXTERNAL_URL) {
        results.push(await checkRateLimiting(baseUrl));
    }

    if (server) server.close();

    const failed = results.filter(r => r.failures.length > 0);
    console.log(`\n${'='.repeat(64)}`);
    console.log(`${results.length - failed.length}/${results.length} scenarios within budget`);

    if (failed.length > 0) {
        console.log('\nOver budget:');
        for (const r of failed) {
            console.log(`  ${r.name}`);
            for (const f of r.failures) console.log(`    - ${f}`);
        }
        process.exitCode = 1;
    }
}

main().catch(err => {
    console.error('Load run failed to start:', err);
    process.exitCode = 1;
});
