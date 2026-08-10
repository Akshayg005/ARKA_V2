require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

const authMiddleware = require('./middleware/authMiddleware');
const ipLogger = require('./middleware/ipLogger');

const authRoutes = require('./routes/auth');
const peopleRoutes = require('./routes/people');
const recognizeRoutes = require('./routes/recognize');
const memoriesRoutes = require('./routes/memories');
const sosRoutes = require('./routes/sos');
const uploadRoutes = require('./routes/upload');
const mlRoutes = require('./routes/ml');
const geofenceRoutes = require('./routes/geofence');
const medicationRoutes = require('./routes/medications');
const objectRoutes = require('./routes/objects');
const patientRoutes = require('./routes/patients');
const profileRoutes = require('./routes/profile');
const voiceRoutes = require('./routes/voice');
const activityRoutes = require('./routes/activity');
const reminderRoutes = require('./routes/reminders');

const app = express();
const PORT = process.env.PORT || 3001;
const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);

// Proxy trust. Must be configured explicitly: with the default (false) every
// request behind a reverse proxy looks like it comes from the proxy's IP, which
// collapses all rate-limit buckets into one. Set TRUST_PROXY to the number of
// proxy hops in front of this app (e.g. "1" on Render/Heroku/nginx).
const trustProxy = process.env.TRUST_PROXY;
if (trustProxy) {
    const hops = Number(trustProxy);
    app.set('trust proxy', Number.isInteger(hops) ? hops : trustProxy);
}

// Security headers
app.use(helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" }
}));

// CORS
app.use(cors({
    origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
        const err = new Error('Origin not allowed by CORS');
        err.status = 403;
        err.code = 'CORS_ORIGIN_DENIED';
        err.expose = true;
        return callback(err);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
    allowedHeaders: ['Content-Type', 'Authorization']
}));

// Body parsing. Kept small on purpose — every large payload endpoint uses
// multipart via multer, which enforces its own per-route limits.
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Request logging
app.use(morgan('combined'));

// IP logging
app.use(ipLogger);

// Request ID for traceability
app.use((req, res, next) => {
    req.requestId = crypto.randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    next();
});

// ============================================================
// Rate Limiters
// ============================================================

const generalLimiter = rateLimit({
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
    max: parseInt(process.env.RATE_LIMIT_MAX) || 100,
    message: {
        error: 'Too many requests, please try again later.',
        code: 'RATE_LIMIT_EXCEEDED'
    },
    standardHeaders: true,
    legacyHeaders: false,
});

const mlLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 10,
    message: {
        error: 'Recognition rate limit exceeded. Please wait before trying again.',
        code: 'ML_RATE_LIMIT'
    },
    standardHeaders: true,
    legacyHeaders: false,
});

const sosLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 3,
    message: {
        error: 'SOS rate limit exceeded. Your previous alert has been sent.',
        code: 'SOS_RATE_LIMIT'
    },
    standardHeaders: true,
    legacyHeaders: false,
});

// Credential endpoints need a tighter budget than the general limiter to make
// password guessing impractical. Successful requests are not counted so a
// legitimate user is never locked out by their own activity.
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    // Configurable so a deployment can tighten it, and so a test suite that
    // deliberately exercises dozens of rejections is not measuring the limiter
    // instead of the route.
    max: parseInt(process.env.AUTH_RATE_LIMIT_MAX) || 20,
    skipSuccessfulRequests: true,
    message: {
        error: 'Too many authentication attempts. Please try again later.',
        code: 'AUTH_RATE_LIMIT'
    },
    standardHeaders: true,
    legacyHeaders: false,
});

app.use('/api/', generalLimiter);
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/signup', authLimiter);
// Password reset is a credential path too. Without a tighter budget than the
// general limiter, the code-verification step is a six-digit guessing game with
// a million tries available.
app.use('/api/auth/forgot-password', authLimiter);
app.use('/api/auth/verify-reset-code', authLimiter);
app.use('/api/auth/reset-password', authLimiter);
// Both of these fan out to the inference service, which is the most expensive
// thing this backend can be made to do.
app.use('/api/recognize', mlLimiter);
app.use('/api/ml', mlLimiter);
app.use('/api/sos', sosLimiter);

// ============================================================
// Routes
// ============================================================

// Health check (unauthenticated)
app.get('/api/health', (req, res) => {
    res.json({
        status: 'healthy',
        timestamp: new Date().toISOString(),
        version: '2.0.0',
        requestId: req.requestId
    });
});

// Auth routes (unauthenticated)
app.use('/api/auth', authRoutes);

// Protected routes
app.use('/api/people', authMiddleware, peopleRoutes);
app.use('/api/recognize', authMiddleware, recognizeRoutes);
app.use('/api/memories', authMiddleware, memoriesRoutes);
app.use('/api/sos', authMiddleware, sosRoutes);
app.use('/api/upload', authMiddleware, uploadRoutes);
app.use('/api/ml', authMiddleware, mlRoutes);
app.use('/api/geofence', authMiddleware, geofenceRoutes);
app.use('/api/medications', authMiddleware, medicationRoutes);
app.use('/api/objects', authMiddleware, objectRoutes);
app.use('/api/patients', authMiddleware, patientRoutes);
app.use('/api/profile', authMiddleware, profileRoutes);
app.use('/api/voice', authMiddleware, voiceRoutes);
app.use('/api/activity', authMiddleware, activityRoutes);
app.use('/api/reminders', authMiddleware, reminderRoutes);

// ============================================================
// 404 handler — must precede the error handler so unmatched
// routes get a clean JSON response instead of falling through.
// ============================================================

app.use((req, res) => {
    res.status(404).json({
        error: 'Endpoint not found',
        code: 'NOT_FOUND',
        requestId: req.requestId
    });
});

// ============================================================
// Centralized Error Handler
// ============================================================

app.use((err, req, res, next) => {
    const requestId = req.requestId || 'unknown';

    // Log structured error
    console.error(JSON.stringify({
        level: 'error',
        requestId,
        error: err.message,
        stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined,
        path: req.path,
        method: req.method,
        timestamp: new Date().toISOString()
    }));

    if (err.name === 'UnauthorizedError') {
        return res.status(401).json({
            error: 'Invalid or expired token',
            code: 'AUTH_INVALID',
            requestId
        });
    }

    if (err.name === 'MulterError') {
        return res.status(400).json({
            error: `File upload error: ${err.message}`,
            code: 'UPLOAD_ERROR',
            requestId
        });
    }

    const status = err.status || 500;

    // Errors we construct deliberately (err.expose) carry a message that is safe
    // to show. Everything else is masked in production so internal details —
    // stack frames, DB constraint names, driver text — never reach a client.
    const message = err.expose || (status < 500 && err.code)
        ? err.message
        : (process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message);

    res.status(status).json({
        error: message,
        code: err.code || 'INTERNAL_ERROR',
        requestId
    });
});

/**
 * Surface misconfiguration at boot rather than as a confusing 403 later.
 */
function checkConfig() {
    const isProduction = process.env.NODE_ENV === 'production';

    if (!process.env.CARETAKER_INVITE_CODE) {
        console.warn(
            'WARNING: CARETAKER_INVITE_CODE is not set — every caretaker signup ' +
            'will be rejected with 403. Set it to a long random secret in .env.'
        );
    } else if (process.env.CARETAKER_INVITE_CODE.length < 16) {
        console.warn('WARNING: CARETAKER_INVITE_CODE is short enough to guess. Use 32+ random characters.');
    }

    if (!process.env.ML_SERVICE_TOKEN) {
        console.warn(
            'WARNING: ML_SERVICE_TOKEN is not set — the ML service will accept ' +
            'requests from any source that can reach it.'
        );
    }

    if (isProduction && !process.env.TRUST_PROXY) {
        console.warn(
            'WARNING: TRUST_PROXY is not set. Behind a reverse proxy every request ' +
            'shares one rate-limit bucket, so a single caller can lock out all users.'
        );
    }

    if (isProduction && allowedOrigins.some(origin => origin.startsWith('http://'))) {
        console.warn(`WARNING: non-HTTPS origin allowed by CORS in production: ${allowedOrigins.join(', ')}`);
    }
}

if (require.main === module) {
    checkConfig();
    app.listen(PORT, () => {
        console.log(`SmritiSetu Backend running on port ${PORT}`);
        console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });
}

module.exports = app;
