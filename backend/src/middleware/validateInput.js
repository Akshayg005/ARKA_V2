/**
 * Zod-based request validation middleware and schema definitions.
 * Centralizes all input validation for the SmritiSetu API.
 */
const { z } = require('zod');

// ============================================================
// Shared primitives
// ============================================================

/** 24-hour clock, "HH:MM". The dose uniqueness key depends on this exact shape. */
const TIME_OF_DAY = z.string().regex(
    /^([01][0-9]|2[0-3]):[0-5][0-9]$/,
    'Time must be HH:MM in 24-hour form'
);

/** Calendar date, "YYYY-MM-DD", validated as a real date (rejects 2026-02-31). */
const ISO_DATE = z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')
    .refine(s => {
        const d = new Date(`${s}T00:00:00Z`);
        return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
    }, 'That date does not exist');

/**
 * An ARKA public identifier — "ARKA-P-K7M2QX".
 *
 * Normalised before it is matched, because this arrives having been read down a
 * phone line and typed back: people lowercase it, lose the hyphens, paste a
 * trailing space, or type only the six characters that vary. All of those mean
 * the same person, and telling someone their own carer's ID "does not exist"
 * because they omitted a hyphen is the kind of dead end this code exists to
 * avoid.
 *
 * Everything is normalised to the canonical "ARKA-<role>-XXXXXX" so the lookup
 * is a plain equality match on the unique index.
 */
function normalisePublicId(input, role = 'P') {
    let body = String(input).toUpperCase().replace(/[^A-Z0-9]/g, '');

    if (body.startsWith('ARKA')) body = body.slice(4);

    // A role letter is only stripped when doing so leaves exactly the six
    // characters that vary. Otherwise "PK2M3Q" — a legitimate body beginning
    // with P — would be silently truncated to five.
    if (body.length === 7 && (body[0] === 'P' || body[0] === 'C')) {
        body = body.slice(1);
    }

    return `ARKA-${role}-${body}`;
}

/**
 * A patient's public ID, in any of the forms a person might type it.
 *
 * The body is six characters of [A-Z0-9]: migration 009 normally draws from a
 * reduced alphabet, but its collision fallback takes hex from the UUID, so
 * digits outside that alphabet are legitimate and must not be rejected.
 */
const PATIENT_PUBLIC_ID = z.string()
    .trim()
    .min(1, 'Enter the patient ID')
    .max(40)
    .transform(s => normalisePublicId(s, 'P'))
    .refine(
        id => /^ARKA-P-[A-Z0-9]{6}$/.test(id),
        'That does not look like an ARKA patient ID. They look like ARKA-P-K7M2QX.'
    );

/** E.164-ish phone number. Deliberately permissive — this dials a tel: link. */
const PHONE = z.string()
    .trim()
    .regex(/^\+?[0-9 ()\-.]{6,20}$/, 'That does not look like a phone number');

/**
 * A profile photo arriving inline as a data URL.
 *
 * Signup has to carry the photo in the same request that creates the account:
 * where email confirmation is enabled there is no session afterwards to upload
 * with, and a photo captured but never stored is worse than one never asked
 * for. The cap is well under the 1MB body limit — the client downscales to
 * 512px before encoding, which lands a typical avatar around 60KB.
 */
const MAX_AVATAR_DATA_URL = 700_000;

const AVATAR_DATA_URL = z.string()
    .regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/, 'Photo must be a JPEG, PNG or WebP image')
    .max(MAX_AVATAR_DATA_URL, 'That photo is too large — please choose a smaller one');

// ============================================================
// Schema Definitions
// ============================================================

const schemas = {
    // Auth
    signup: z.object({
        email: z.string().email('Invalid email address'),
        password: z.string().min(6, 'Password must be at least 6 characters'),
        full_name: z.string().min(1, 'Full name is required').max(100),
        role: z.enum(['patient', 'caretaker']).default('patient'),
        caretaker_code: z.string().min(8).max(256).optional(),
        care_relationship: z.string().max(80).optional(),
        // Collected at signup so a patient is reachable from the very first
        // session — an SOS from someone with no caretaker yet is otherwise a
        // dead end.
        phone: z.union([PHONE, z.literal('')]).optional(),

        // Every account needs a face: the patient's own so caretakers can
        // confirm who they are looking after, the caretaker's so it can be
        // enrolled into their patients' albums when they declare a relation.
        avatar: AVATAR_DATA_URL,

        // Superseded by the split pair below. Still accepted so a client that
        // has not been redeployed yet keeps working.
        emergency_contact: z.union([PHONE, z.literal('')]).optional(),
        emergency_contact_name: z.string().trim().min(1).max(100).optional(),
        emergency_contact_phone: z.union([PHONE, z.literal('')]).optional()
    }).strip().superRefine((v, ctx) => {
        // Required for patients only. A caretaker is themselves the person an
        // emergency escalates to, so asking them for one is asking the wrong
        // question — the field is not merely optional for them, it is absent.
        if (v.role !== 'patient') return;

        const phone = v.emergency_contact_phone || v.emergency_contact;

        if (!v.emergency_contact_name) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['emergency_contact_name'],
                message: 'An emergency contact name is required'
            });
        }
        if (!phone) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['emergency_contact_phone'],
                message: 'An emergency contact phone number is required'
            });
        }
    }),

    updateOwnProfile: z.object({
        full_name: z.string().min(1).max(100).optional(),
        phone: z.union([PHONE, z.literal('')]).nullable().optional(),
        emergency_contact: z.union([PHONE, z.literal('')]).nullable().optional(),
        emergency_contact_name: z.string().trim().max(100).nullable().optional(),
        emergency_contact_phone: z.union([PHONE, z.literal('')]).nullable().optional(),

        // Optional details, fillable at any time and never required.
        bio: z.string().max(1000).nullable().optional(),
        date_of_birth: ISO_DATE.nullable().optional(),
        address: z.string().max(300).nullable().optional(),

        avatar: AVATAR_DATA_URL.optional()
    }).refine(v => Object.keys(v).length > 0, 'At least one field must be provided').strip(),

    faceConsent: z.object({
        granted: z.boolean(),
        version: z.string().min(1).max(40).default('1.0')
    }).strip(),

    updateCareDetails: z.object({
        care_relationship: z.string().max(80).nullable().optional(),
        care_notes: z.string().max(1000).nullable().optional()
    }).refine(v => Object.keys(v).length > 0, 'At least one field must be provided').strip(),

    claimPatient: z.object({
        care_relationship: z.string().max(80).optional()
    }).strip(),

    // Looking a patient up by the ID they read out, rather than by name. Names
    // are neither unique nor reliably spelled; the ID identifies exactly one
    // person and the caretaker can confirm it against the photo and age we
    // return before claiming anyone.
    patientLookupQuery: z.object({
        public_id: PATIENT_PUBLIC_ID
    }).strip(),

    login: z.object({
        email: z.string().email('Invalid email address'),
        password: z.string().min(1, 'Password is required')
    }),

    refreshToken: z.object({
        refresh_token: z.string().min(1, 'Refresh token is required')
    }),

    // People
    createPerson: z.object({
        patient_id: z.string().uuid('Invalid patient ID'),
        name: z.string().min(1, 'Name is required').max(100),
        relationship: z.string().max(100).optional(),
        notes: z.string().max(500).optional(),
        phone: z.union([PHONE, z.literal('')]).optional(),
        is_emergency_contact: z.coerce.boolean().optional()
    }).strip(),

    updatePerson: z.object({
        name: z.string().min(1).max(100).optional(),
        relationship: z.string().max(100).optional(),
        notes: z.string().max(500).optional(),
        phone: z.union([PHONE, z.literal('')]).nullable().optional(),
        is_emergency_contact: z.coerce.boolean().optional()
    }).refine(value => Object.keys(value).length > 0, 'At least one field must be provided').strip(),

    // SOS
    createSOS: z.object({
        location: z.object({
            lat: z.number().min(-90).max(90),
            lng: z.number().min(-180).max(180),
            accuracy: z.number().positive().optional()
        }).nullable().optional(),
        message: z.string().max(500).optional()
    }).strip(),

    // Memories
    createMemory: z.object({
        person_id: z.string().uuid('Invalid person ID'),
        audio_path: z.string().min(1, 'Audio path is required'),
        description: z.string().max(500).optional(),
        is_primary: z.boolean().default(false)
    }).strip(),

    // Upload
    signedUrl: z.object({
        bucket: z.enum(['faces', 'voices'], { message: 'Bucket must be faces or voices' }),
        filename: z.string().min(1, 'Filename is required'),
        contentType: z.string().min(1).optional(),
        patient_id: z.string().uuid('Invalid patient ID')
    }).strip(),

    confirmUpload: z.object({
        bucket: z.enum(['faces', 'voices']),
        path: z.string().min(1, 'Path is required').max(500)
    }).strip(),

    // Geofence
    createZone: z.object({
        patient_id: z.string().uuid('Invalid patient ID'),
        name: z.string().min(1, 'Zone name is required').max(100),
        center_lat: z.number().min(-90).max(90),
        center_lng: z.number().min(-180).max(180),
        radius_meters: z.number().int().min(10).max(50000).default(100)
    }).strip(),

    checkLocation: z.object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        accuracy: z.number().positive().optional()
    }).strip(),

    // ---- Medications -------------------------------------------------
    // Times and dates are patient-local strings, never timestamps: the client
    // owns the timezone so a server elsewhere cannot shift a dose across a day
    // boundary. Both formats are pinned here because the schedule maths and the
    // dose uniqueness key both depend on the exact shape.
    createMedication: z.object({
        patient_id: z.string().uuid('Invalid patient ID'),
        name: z.string().min(1, 'Medication name is required').max(120),
        dosage: z.string().max(120).optional(),
        instructions: z.string().max(500).optional(),
        times: z.array(TIME_OF_DAY)
            .min(1, 'Add at least one time of day')
            .max(12, 'That is more doses than a day can hold')
    }).strip(),

    updateMedication: z.object({
        name: z.string().min(1).max(120).optional(),
        dosage: z.string().max(120).nullable().optional(),
        instructions: z.string().max(500).nullable().optional(),
        times: z.array(TIME_OF_DAY).min(1).max(12).optional(),
        is_active: z.boolean().optional()
    }).refine(v => Object.keys(v).length > 0, 'At least one field must be provided').strip(),

    recordDose: z.object({
        date: ISO_DATE,
        scheduled_time: TIME_OF_DAY,
        status: z.enum(['taken', 'skipped']).default('taken')
    }).strip(),

    scheduleQuery: z.object({
        date: ISO_DATE,
        now: TIME_OF_DAY.optional(),
        patient_id: z.string().uuid('Invalid patient ID').optional()
    }).strip(),

    medicationListQuery: z.object({
        patient_id: z.string().uuid('Invalid patient ID').optional()
    }).strip(),

    adherenceQuery: z.object({
        days: z.coerce.number().int().min(1).max(90).default(14),
        patient_id: z.string().uuid('Invalid patient ID').optional()
    }).strip(),

    // ---- Reminders ---------------------------------------------------
    // Date and time are patient-local strings for the same reason doses are:
    // the caretaker schedules "Tuesday at 5pm" in the patient's day, and a
    // server in another timezone must not be able to shift that.
    createReminder: z.object({
        patient_id: z.string().uuid('Invalid patient ID'),
        title: z.string().trim().min(1, 'Say what the reminder is').max(200),
        notes: z.string().trim().max(500).optional(),
        remind_date: ISO_DATE,
        remind_time: TIME_OF_DAY
    }).strip(),

    updateReminder: z.object({
        title: z.string().trim().min(1).max(200).optional(),
        notes: z.string().trim().max(500).nullable().optional(),
        remind_date: ISO_DATE.optional(),
        remind_time: TIME_OF_DAY.optional(),
        is_active: z.boolean().optional()
    }).refine(v => Object.keys(v).length > 0, 'At least one field must be provided').strip(),

    reminderListQuery: z.object({
        patient_id: z.string().uuid('Invalid patient ID').optional(),
        // 'upcoming' hides what has already happened; the caretaker's usual
        // question is "what is still going to be said to them".
        scope: z.enum(['upcoming', 'all']).default('upcoming'),
        // Needed for 'upcoming', because "from now" is a fact about the
        // caretaker's clock and not the server's.
        from_date: ISO_DATE.optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50)
    }).strip(),

    dueRemindersQuery: z.object({
        date: ISO_DATE,
        now: TIME_OF_DAY,
        patient_id: z.string().uuid('Invalid patient ID').optional()
    }).strip(),

    // ---- Password reset ----------------------------------------------
    // Trimmed before validation. Someone typing their own address at a reset
    // prompt, or pasting it from a contacts app, frequently brings a trailing
    // space with it — and being told "enter a valid email address" for an
    // address that looks entirely valid is a maddening place to get stuck.
    forgotPassword: z.object({
        email: z.string().trim().email('Enter a valid email address').max(254)
    }).strip(),

    verifyResetCode: z.object({
        email: z.string().trim().email('Enter a valid email address').max(254),
        // GoTrue issues a six-digit numeric code. Pinned to that shape so a
        // malformed entry is rejected here rather than spending a verification
        // attempt against the auth server.
        code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code from your email')
    }).strip(),

    resetPassword: z.object({
        reset_token: z.string().min(1, 'A verification step is required'),
        // Same floor as signup. A reset is not the place to allow a weaker
        // password than the account was created with.
        password: z.string().min(6, 'Password must be at least 6 characters').max(72)
    }).strip(),

    // ---- Daily activity ----------------------------------------------
    // Date and time come from the patient's device for the same reason doses
    // do: the caretaker must read back the day the patient actually lived, not
    // the day it was in the server's timezone when the row landed.
    recordActivity: z.object({
        event_type: z.enum([
            'voice_command', 'recognition', 'object_scan', 'medication',
            'sos', 'call', 'place', 'screen'
        ]),
        summary: z.string().min(1, 'A summary is required').max(500),
        detail: z.record(z.string(), z.unknown()).default({}),
        date: ISO_DATE,
        time: TIME_OF_DAY
    }).strip(),

    activityQuery: z.object({
        // Defaulting is left to the route rather than to a Zod default, because
        // "today" depends on the caller's timezone, not the server's.
        date: ISO_DATE.optional(),
        patient_id: z.string().uuid('Invalid patient ID').optional(),
        limit: z.coerce.number().int().min(1).max(500).default(200)
    }).strip(),

    activityTrendQuery: z.object({
        patient_id: z.string().uuid('Invalid patient ID').optional(),
        days: z.coerce.number().int().min(1).max(90).default(14)
    }).strip(),

    // ---- Object descriptions -----------------------------------------
    upsertObjectDescription: z.object({
        patient_id: z.string().uuid('Invalid patient ID'),
        // Lowercased so it matches what the detector emits — a caretaker who
        // types "Keys" would otherwise never be matched by a detected "keys".
        object_label: z.string().min(1, 'Object name is required').max(80)
            .transform(s => s.trim().toLowerCase()),
        custom_description: z.string().min(1, 'Description is required').max(500),
        importance_level: z.coerce.number().int().min(1).max(5).default(3)
    }).strip(),

    objectDescriptionQuery: z.object({
        patient_id: z.string().uuid('Invalid patient ID').optional()
    }).strip(),

    // UUID param validation
    uuidParam: z.object({
        id: z.string().uuid('Invalid ID format')
    }),

    personIdParam: z.object({
        personId: z.string().uuid('Invalid person ID format')
    }),

    patientIdParam: z.object({
        patientId: z.string().uuid('Invalid patient ID format')
    }),

    zoneIdParam: z.object({
        zoneId: z.string().uuid('Invalid zone ID format')
    }),

    // Query strings. Unvalidated values here reach Postgres directly — an
    // out-of-range limit dumps whole tables, and a bad enum literal raises a
    // driver error. Both are bounded up front instead.
    listLogsQuery: z.object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        patient_id: z.string().uuid('Invalid patient ID').optional()
    }).strip(),

    listSosQuery: z.object({
        status: z.enum(['active', 'acknowledged', 'resolved']).optional(),
        resolved: z.enum(['true', 'false']).optional(),
        patient_id: z.string().uuid('Invalid patient ID').optional()
    }).strip(),

    listBreachesQuery: z.object({
        acknowledged: z.enum(['true', 'false']).optional(),
        patient_id: z.string().uuid('Invalid patient ID').optional()
    }).strip(),

    historyQuery: z.object({
        limit: z.coerce.number().int().min(1).max(1000).default(100)
    }).strip(),

    downloadUrlQuery: z.object({
        bucket: z.enum(['faces', 'voices'], { message: 'Bucket must be faces or voices' }),
        path: z.string().min(1, 'Path is required').max(500)
    }).strip()
};

// ============================================================
// MIME Type Validation
// ============================================================

const ALLOWED_MIME_TYPES = {
    faces: ['image/jpeg', 'image/png', 'image/webp'],
    voices: ['audio/webm', 'audio/mp3', 'audio/wav', 'audio/mpeg', 'audio/ogg']
};

const MAX_FILE_SIZES = {
    faces: 5 * 1024 * 1024,   // 5MB
    voices: 10 * 1024 * 1024  // 10MB
};

// ============================================================
// Middleware Factory
// ============================================================

/**
 * Creates validation middleware for request body.
 * Usage: router.post('/', validateBody(schemas.signup), handler)
 */
function validateBody(schema) {
    return (req, res, next) => {
        const result = schema.safeParse(req.body);

        if (!result.success) {
            const errors = result.error.issues.map(issue => ({
                field: issue.path.join('.'),
                message: issue.message
            }));

            return res.status(422).json({
                error: 'Validation failed',
                code: 'VALIDATION_ERROR',
                details: errors
            });
        }

        // Replace body with parsed/sanitized data
        req.body = result.data;
        next();
    };
}

/**
 * Creates validation middleware for request query parameters.
 */
function validateQuery(schema) {
    return (req, res, next) => {
        const result = schema.safeParse(req.query);

        if (!result.success) {
            const errors = result.error.issues.map(issue => ({
                field: issue.path.join('.'),
                message: issue.message
            }));

            return res.status(422).json({
                error: 'Invalid query parameters',
                code: 'VALIDATION_ERROR',
                details: errors
            });
        }

        req.query = result.data;
        next();
    };
}

/**
 * Creates validation middleware for route params.
 */
function validateParams(schema) {
    return (req, res, next) => {
        const result = schema.safeParse(req.params);

        if (!result.success) {
            return res.status(422).json({
                error: 'Invalid URL parameters',
                code: 'VALIDATION_ERROR',
                details: result.error.issues.map(i => ({
                    field: i.path.join('.'),
                    message: i.message
                }))
            });
        }

        req.params = result.data;
        next();
    };
}

/**
 * Validates uploaded file MIME type and size for a given bucket.
 */
function validateFile(bucket) {
    return (req, res, next) => {
        if (!req.file) {
            return next(); // File is optional — let the route handler decide
        }

        const allowedTypes = ALLOWED_MIME_TYPES[bucket];
        const maxSize = MAX_FILE_SIZES[bucket];

        if (allowedTypes && !allowedTypes.includes(req.file.mimetype)) {
            return res.status(422).json({
                error: `Invalid file type. Allowed: ${allowedTypes.join(', ')}`,
                code: 'INVALID_FILE_TYPE'
            });
        }

        if (maxSize && req.file.size > maxSize) {
            return res.status(422).json({
                error: `File too large. Maximum: ${Math.round(maxSize / 1024 / 1024)}MB`,
                code: 'FILE_TOO_LARGE'
            });
        }

        next();
    };
}

module.exports = {
    schemas,
    normalisePublicId,
    validateBody,
    validateQuery,
    validateParams,
    validateFile,
    ALLOWED_MIME_TYPES,
    MAX_FILE_SIZES
};
