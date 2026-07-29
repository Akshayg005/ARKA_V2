/**
 * Boot the real Express app against the in-memory Supabase harness.
 *
 * Load testing a service whose every request hits a hosted Postgres measures
 * that Postgres and the internet in between, not this app. Pointing the same
 * app at an in-memory store isolates what the load test is actually for: the
 * middleware chain, the JSON handling, the rate limiters, and the request cost
 * this process adds. Numbers from here are a floor — real latency is this plus
 * the database — but a regression here is unambiguously ours.
 *
 * Run directly (`node loadtest/server.js`) or require it for the port.
 */
const path = require('path');
const { createHarness } = require('../test-utils/supabaseHarness');
const fixtures = require('../test-utils/fixtures');

// The harness uses jest.fn() for spies. Under plain node there is no jest, so a
// minimal stand-in is installed — it only needs to be callable and to record
// nothing.
if (typeof global.jest === 'undefined') {
    const fn = (impl = () => {}) => {
        const spy = (...args) => impl(...args);
        spy.mockResolvedValue = () => spy;
        spy.mockReturnValue = () => spy;
        spy.mock = { calls: [] };
        return spy;
    };
    global.jest = { fn };
}

const harness = createHarness(fixtures.baseSeed());

// Substitute the harness for the real Supabase client before the app is loaded.
// Populating require.cache is what lets the *unmodified* server.js pick it up —
// no test-only branch inside the application code.
const servicePath = require.resolve(path.join(__dirname, '..', 'src', 'services', 'supabaseService.js'));
require.cache[servicePath] = {
    id: servicePath,
    filename: servicePath,
    loaded: true,
    exports: harness
};

// Rate limits exist to stop abuse, and a load generator looks exactly like
// abuse. Left at their defaults the run would measure how fast this app can
// return 429, which is not the question being asked. Raised here, and asserted
// separately in the rate-limit scenario.
process.env.RATE_LIMIT_MAX = process.env.RATE_LIMIT_MAX || '1000000';
process.env.RATE_LIMIT_WINDOW_MS = process.env.RATE_LIMIT_WINDOW_MS || '60000';
process.env.NODE_ENV = process.env.NODE_ENV || 'production';
process.env.CARETAKER_INVITE_CODE = process.env.CARETAKER_INVITE_CODE || 'load-test-invite-code-32-chars-long';

// Morgan logs every request to stdout. At a few thousand requests per second
// that is both unreadable and a real cost inside the measurement — the load
// numbers would partly be measuring console I/O. Access lines are dropped;
// everything else the app prints still comes through.
const ACCESS_LOG = /^(::ffff:)?[\d.:a-f]+ - .* "(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD) /;
const realWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
    if (typeof chunk === 'string' && ACCESS_LOG.test(chunk)) return true;
    return realWrite(chunk, ...rest);
};

const app = require('../src/server');

// Seed enough rows that list endpoints do real work rather than returning [].
function seedVolume(rowsPerTable = 200) {
    const now = Date.now();
    for (let i = 0; i < rowsPerTable; i += 1) {
        harness.db.people.push({
            id: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`,
            patient_id: fixtures.PATIENT_ID,
            name: `Person ${i}`,
            relationship: 'Friend'
        });
        harness.db.location_history.push({
            id: `bbbbbbbb-0000-4000-8000-${String(i).padStart(12, '0')}`,
            patient_id: fixtures.PATIENT_ID,
            lat: 19.0596,
            lng: 72.8295,
            created_at: new Date(now - i * 60000).toISOString()
        });
        harness.db.medications.push({
            id: `cccccccc-0000-4000-8000-${String(i).padStart(12, '0')}`,
            patient_id: fixtures.PATIENT_ID,
            name: `Medicine ${i}`,
            dosage: '5mg',
            times: ['08:00', '20:00'],
            is_active: true
        });
    }
}

seedVolume();

const tokens = {
    caretaker: harness.authenticate(fixtures.caretaker),
    patient: harness.authenticate(fixtures.patient)
};

const PORT = Number(process.env.LOAD_PORT || 3555);

function start() {
    return new Promise(resolve => {
        const server = app.listen(PORT, '127.0.0.1', () => resolve(server));
    });
}

module.exports = { start, PORT, tokens, harness, fixtures };

if (require.main === module) {
    start().then(() => {
        console.log(`Load-test target listening on http://127.0.0.1:${PORT}`);
        console.log(`caretaker token: ${tokens.caretaker}`);
        console.log(`patient token:   ${tokens.patient}`);
    });
}
