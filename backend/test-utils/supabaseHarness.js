/**
 * An in-memory stand-in for the Supabase client.
 *
 * The tests that already existed either mocked one flat query object — which
 * makes every table return the same row — or gave up on the route entirely and
 * re-declared its Zod schema. Neither exercises the code that ships. This
 * harness holds real tables, so a request can be checked end to end: middleware,
 * authorization lookups, the handler's branches, and the row it writes back.
 *
 * It implements the slice of PostgREST the backend actually calls. Anything
 * outside that slice throws loudly rather than quietly returning undefined —
 * a silent mock is how a passing test ends up proving nothing.
 */

const FILTERS = {
    eq: (row, col, val) => row[col] === val,
    neq: (row, col, val) => row[col] !== val,
    gt: (row, col, val) => row[col] > val,
    gte: (row, col, val) => row[col] >= val,
    lt: (row, col, val) => row[col] < val,
    lte: (row, col, val) => row[col] <= val,
    is: (row, col, val) => row[col] === val,
    in: (row, col, val) => val.includes(row[col])
};

/**
 * Column defaults, transcribed from supabase/migrations.
 *
 * These are not cosmetic. Routes filter on columns the insert never mentions —
 * the geofence breach cooldown looks for `acknowledged = false` on a row it
 * created without that key. Without the defaults applied here the filter misses,
 * the cooldown appears broken, and the test would be blaming the product for
 * the harness's omission.
 */
const COLUMN_DEFAULTS = {
    safe_zones: { radius_meters: 100, is_active: true, notify_on_exit: true, notify_on_enter: false },
    geofence_breaches: { acknowledged: false },
    voice_memories: { is_primary: false },
    recognition_logs: { matched: false },
    sos_alerts: { resolved: false, status: 'active' },
    object_descriptions: { importance_level: 1 },
    face_embeddings: { model_version: 'ArcFace' },
    medications: { times: [], is_active: true },
    medication_doses: { status: 'taken' },
    people: { is_emergency_contact: false },
    // `announced_at` in particular: the due query filters on `IS NULL`, and an
    // absent column is `undefined`, which would never match it. A reminder
    // would then be inserted and immediately invisible to the very query that
    // is supposed to speak it.
    reminders: { is_active: true, announced_at: null, acknowledged_at: null }
};

/**
 * Foreign keys, so embedded selects can be resolved.
 *
 * Routes lean on PostgREST's embedding — `select('*, patient:patient_id(name)')`
 * — and a harness that ignored it returned rows with the embedded key missing.
 * That is not a neutral simplification: the caretaker roster is *built* from an
 * embed, so a test against it asserted almost nothing while appearing to pass.
 *
 * Maps a foreign key column to the table it points at.
 */
const FOREIGN_KEYS = {
    patient_id: 'profiles',
    caretaker_id: 'profiles',
    created_by: 'profiles',
    acknowledged_by: 'profiles',
    linked_profile_id: 'profiles',
    medication_id: 'medications',
    person_id: 'people',
    zone_id: 'safe_zones'
};

/**
 * Pull embedded resources out of a PostgREST select string.
 *
 * Handles the two shapes the codebase uses:
 *   `medications(name, dosage)`        -> key medications, joined via medication_id
 *   `patient:patient_id(full_name)`    -> key patient,     joined via patient_id
 */
function parseEmbeds(columns) {
    if (typeof columns !== 'string') return [];

    const embeds = [];
    // A name, an optional `:column`, then a parenthesised field list.
    const pattern = /(\w+)\s*:\s*(\w+)\s*\(([^()]*)\)|(\w+)\s*\(([^()]*)\)/g;

    let match;
    while ((match = pattern.exec(columns)) !== null) {
        if (match[1]) {
            // alias:column(fields)
            embeds.push({
                key: match[1],
                localColumn: match[2],
                table: FOREIGN_KEYS[match[2]] || match[1]
            });
        } else {
            // table(fields) — the FK column is conventionally <singular>_id.
            const table = match[4];
            const localColumn = Object.keys(FOREIGN_KEYS)
                .find(col => FOREIGN_KEYS[col] === table);
            if (localColumn) embeds.push({ key: table, localColumn, table });
        }
    }
    return embeds;
}

let idCounter = 0;
function nextId() {
    idCounter += 1;
    // Deterministic but UUID-shaped, so rows echoed back to a client still pass
    // the same uuid validation the real ids would.
    const n = String(idCounter).padStart(12, '0');
    return `00000000-0000-4000-8000-${n}`;
}

class QueryBuilder {
    constructor(db, table, hooks) {
        this.db = db;
        this.table = table;
        this.hooks = hooks;
        this.mode = 'select';
        this.filters = [];
        this.payload = null;
        this.orderBy = [];
        this.limitCount = null;
        this.returning = false;
    }

    _rows() {
        if (!this.db[this.table]) this.db[this.table] = [];
        return this.db[this.table];
    }

    _matching() {
        return this._rows().filter(row =>
            this.filters.every(({ op, col, val }) => FILTERS[op](row, col, val))
        );
    }

    select(columns, options = {}) {
        // On an insert/update chain, .select() only marks that the caller wants
        // the affected rows back — it must not reset the pending write.
        if (this.mode === 'select') this.mode = 'select';
        this.returning = true;
        this.embeds = parseEmbeds(columns);
        // `.select('id', { count: 'exact', head: true })` asks for a count only.
        if (options.count) this.countMode = options.count;
        if (options.head) this.headOnly = true;
        return this;
    }

    /** Attach embedded rows the way PostgREST would. */
    _embed(rows) {
        if (!this.embeds || this.embeds.length === 0) return rows;

        return rows.map(row => {
            const enriched = { ...row };
            for (const { key, localColumn, table } of this.embeds) {
                const target = (this.db[table] || [])
                    .find(candidate => candidate.id === row[localColumn]);
                // A missing relation embeds as null, which is what PostgREST
                // does for a nullable foreign key.
                enriched[key] = target ? { ...target } : null;
            }
            return enriched;
        });
    }

    insert(payload) {
        this.mode = 'insert';
        this.payload = payload;
        return this;
    }

    update(payload) {
        this.mode = 'update';
        this.payload = payload;
        return this;
    }

    upsert(payload, options = {}) {
        this.mode = 'upsert';
        this.payload = payload;
        this.upsertOn = options.onConflict ? options.onConflict.split(',') : ['id'];
        return this;
    }

    delete() {
        this.mode = 'delete';
        return this;
    }

    order(col, { ascending = true } = {}) {
        this.orderBy.push({ col, ascending });
        return this;
    }

    limit(n) {
        this.limitCount = n;
        return this;
    }

    range(from, to) {
        this.rangeFrom = from;
        this.limitCount = to - from + 1;
        return this;
    }

    _run() {
        const failure = this.hooks.failures[`${this.table}.${this.mode}`]
            || this.hooks.failures[this.table];
        if (failure) return { data: null, error: failure };

        switch (this.mode) {
            case 'insert': {
                const incoming = Array.isArray(this.payload) ? this.payload : [this.payload];
                const defaults = COLUMN_DEFAULTS[this.table] || {};
                const created = incoming.map(row => ({
                    id: row.id || nextId(),
                    created_at: row.created_at || new Date().toISOString(),
                    ...defaults,
                    ...row
                }));
                const unique = this.hooks.uniqueKeys[this.table];
                if (unique) {
                    for (const row of created) {
                        const clash = this._rows().some(existing =>
                            unique.every(k => existing[k] === row[k])
                        );
                        if (clash) {
                            return {
                                data: null,
                                error: {
                                    code: '23505',
                                    message: `duplicate key value violates unique constraint on ${this.table}`
                                }
                            };
                        }
                    }
                }
                this._rows().push(...created);
                return { data: created, error: null };
            }
            case 'update': {
                const targets = this._matching();
                targets.forEach(row => Object.assign(row, this.payload));
                return { data: targets, error: null };
            }
            case 'upsert': {
                const incoming = Array.isArray(this.payload) ? this.payload : [this.payload];
                const written = incoming.map(row => {
                    const existing = this._rows().find(r =>
                        this.upsertOn.every(k => r[k] === row[k])
                    );
                    if (existing) {
                        Object.assign(existing, row);
                        return existing;
                    }
                    const created = { id: row.id || nextId(), ...row };
                    this._rows().push(created);
                    return created;
                });
                return { data: written, error: null };
            }
            case 'delete': {
                const targets = this._matching();
                this.db[this.table] = this._rows().filter(r => !targets.includes(r));
                return { data: targets, error: null };
            }
            default: {
                let rows = this._matching();
                for (const { col, ascending } of [...this.orderBy].reverse()) {
                    rows = [...rows].sort((a, b) => {
                        if (a[col] === b[col]) return 0;
                        const cmp = a[col] > b[col] ? 1 : -1;
                        return ascending ? cmp : -cmp;
                    });
                }
                if (this.rangeFrom) rows = rows.slice(this.rangeFrom);
                if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
                return {
                    data: this._embed(rows.map(r => ({ ...r }))),
                    error: null,
                    count: this.countMode ? rows.length : undefined
                };
            }
        }
    }

    async single() {
        const { data, error } = this._run();
        if (error) return { data: null, error };
        if (!data || data.length === 0) {
            // PGRST116 is what PostgREST returns for "0 rows where 1 expected".
            // Routes branch on a falsy `data`, but the code is real enough that
            // the error shape matters if that ever changes.
            return { data: null, error: { code: 'PGRST116', message: 'No rows found' } };
        }
        return { data: { ...data[0] }, error: null };
    }

    async maybeSingle() {
        const { data, error } = this._run();
        if (error) return { data: null, error };
        return { data: data && data.length ? { ...data[0] } : null, error: null };
    }

    then(resolve, reject) {
        return Promise.resolve(this._run()).then(resolve, reject);
    }
}

for (const op of Object.keys(FILTERS)) {
    QueryBuilder.prototype[op] = function (col, val) {
        this.filters.push({ op, col, val });
        return this;
    };
}

/**
 * Build a fake Supabase pair plus the seed/inspect helpers a test needs.
 *
 * @param {object} seed  initial tables, e.g. { profiles: [...], people: [...] }
 */
function createHarness(seed = {}) {
    const db = JSON.parse(JSON.stringify(seed));
    const hooks = { failures: {}, uniqueKeys: {}, tokens: new Map() };
    const storageCalls = [];

    const from = table => new QueryBuilder(db, table, hooks);

    const storage = {
        from(bucket) {
            return {
                createSignedUploadUrl: jest.fn(async (path) => {
                    storageCalls.push({ op: 'createSignedUploadUrl', bucket, path });
                    if (hooks.failures[`storage.${bucket}`]) {
                        return { data: null, error: hooks.failures[`storage.${bucket}`] };
                    }
                    return {
                        data: {
                            signedUrl: `https://storage.test/${bucket}/${path}?upload=1`,
                            token: 'upload-token',
                            path
                        },
                        error: null
                    };
                }),
                createSignedUrl: jest.fn(async (path, expiresIn) => {
                    storageCalls.push({ op: 'createSignedUrl', bucket, path, expiresIn });
                    if (hooks.failures[`storage.${bucket}`]) {
                        return { data: null, error: hooks.failures[`storage.${bucket}`] };
                    }
                    return {
                        data: { signedUrl: `https://storage.test/${bucket}/${path}?exp=${expiresIn}` },
                        error: null
                    };
                }),
                upload: jest.fn(async (path, body, opts) => {
                    storageCalls.push({ op: 'upload', bucket, path, opts });
                    if (hooks.failures[`storage.${bucket}`]) {
                        return { data: null, error: hooks.failures[`storage.${bucket}`] };
                    }
                    return { data: { path }, error: null };
                }),
                remove: jest.fn(async (paths) => {
                    storageCalls.push({ op: 'remove', bucket, paths });
                    return { data: paths.map(p => ({ name: p })), error: null };
                }),
                download: jest.fn(async (path) => {
                    storageCalls.push({ op: 'download', bucket, path });
                    return { data: Buffer.from('file-bytes'), error: null };
                })
            };
        }
    };

    const supabaseAdmin = {
        from: jest.fn(from),
        storage,
        rpc: jest.fn(async (fn, args) => {
            const impl = hooks.rpc && hooks.rpc[fn];
            if (impl) return impl(args);
            return { data: null, error: null };
        }),
        auth: {
            admin: {
                signOut: jest.fn(async () => ({ data: null, error: null })),
                deleteUser: jest.fn(async () => ({ data: null, error: null })),
                updateUserById: jest.fn(async () => ({ data: null, error: null })),
                generateLink: jest.fn(async () => ({
                    data: { properties: { action_link: 'https://auth.test/link' } },
                    error: null
                }))
            }
        }
    };

    const supabaseClient = {
        from: jest.fn(from),
        storage,
        auth: {
            // Tokens are registered per test with harness.authenticate(). An
            // unknown token has to fail the way a revoked one does, or every
            // "rejects a bad token" test would pass for the wrong reason.
            getUser: jest.fn(async (token) => {
                const user = hooks.tokens.get(token);
                if (!user) {
                    return { data: { user: null }, error: { message: 'invalid JWT' } };
                }
                return { data: { user }, error: null };
            }),
            signUp: jest.fn(async ({ email, options }) => {
                const user = {
                    id: nextId(),
                    email,
                    user_metadata: options?.data || {}
                };
                return {
                    data: {
                        user,
                        session: {
                            access_token: `token-${user.id}`,
                            refresh_token: `refresh-${user.id}`,
                            expires_at: Date.now() + 3600000
                        }
                    },
                    error: null
                };
            }),
            signInWithPassword: jest.fn(async ({ email }) => {
                const profile = (db.profiles || []).find(p => p.email === email);
                if (!profile) {
                    return { data: null, error: { message: 'Invalid login credentials' } };
                }
                return {
                    data: {
                        user: { id: profile.id, email, user_metadata: { role: profile.role } },
                        session: {
                            access_token: `token-${profile.id}`,
                            refresh_token: `refresh-${profile.id}`,
                            expires_at: Date.now() + 3600000
                        }
                    },
                    error: null
                };
            }),
            refreshSession: jest.fn(async () => ({
                data: { session: { access_token: 'refreshed', refresh_token: 'r2' } },
                error: null
            })),
            signOut: jest.fn(async () => ({ error: null }))
        }
    };

    return {
        db,
        supabaseAdmin,
        supabaseClient,
        supabaseUrl: 'https://test.supabase.co',
        supabaseAnonKey: 'test-anon-key',
        supabaseServiceKey: 'test-service-key',
        storageCalls,

        /** Hand out a bearer token that authMiddleware will accept for this user. */
        authenticate(user) {
            const token = `token-${user.id}`;
            hooks.tokens.set(token, { id: user.id, email: user.email });
            return token;
        },

        /** Replace all table contents. */
        reset(next = {}) {
            for (const key of Object.keys(db)) delete db[key];
            Object.assign(db, JSON.parse(JSON.stringify(next)));
            hooks.failures = {};
            hooks.uniqueKeys = {};
            hooks.tokens.clear();
            storageCalls.length = 0;
        },

        /** Force a DB error, e.g. failOn('safe_zones.insert', { code: '23505' }). */
        failOn(key, error = { code: 'XX000', message: 'db exploded' }) {
            hooks.failures[key] = error;
        },

        /** Declare a unique constraint so duplicate inserts return 23505. */
        uniqueOn(table, columns) {
            hooks.uniqueKeys[table] = columns;
        },

        rows(table) {
            return db[table] || [];
        }
    };
}

module.exports = { createHarness, nextId };
