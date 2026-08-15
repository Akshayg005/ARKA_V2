const express = require('express');
const crypto = require('crypto');
const { supabaseClient, supabaseAdmin } = require('../services/supabaseService');
const { validateBody, schemas } = require('../middleware/validateInput');
const authMiddleware = require('../middleware/authMiddleware');
const { decodeAvatar, storeAvatar } = require('../services/avatarService');
const { syncCaretakerIntoAlbum } = require('../services/careLinkService');
const { logFromRequest, logPiiAccess } = require('../utils/piiLog');
const multer = require('multer');
const mlService = require('../services/mlService');
const router = express.Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 } // 5MB for face images
});

/**
 * Where a user should land after clicking a link in an email. Defaults to the
 * first allowed CORS origin, which is the frontend in every normal setup, so
 * local development works with no extra configuration.
 */
const PUBLIC_APP_URL = (
    process.env.PUBLIC_APP_URL ||
    (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',')[0]
).trim().replace(/\/+$/, '');

function hasValidCaretakerCode(code) {
    // Deprecated: We now validate Patient IDs against the database instead.
    return false;
}

/**
 * POST /api/auth/check-face
 * Unauthenticated endpoint to validate that a photo contains a face during signup.
 */
router.post('/check-face', upload.single('image'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'Image file is required' });
        }

        // /detect-face, not /embed. Embedding falls back to processing the raw
        // image when no detector finds anything, so it always succeeds — which
        // is why this check used to accept a photo of anything at all.
        const { data } = await mlService.detectFace(req.file, 20000);

        if (data?.face_detected) {
            return res.json({
                success: true,
                face_count: data.face_count || 1,
                // Two people in a profile photo is not a hard failure, but the
                // signup form can say which face will be enrolled.
                warning: data.face_count > 1
                    ? 'There is more than one face in this photo. The largest one will be used.'
                    : undefined
            });
        }

        return res.status(200).json({
            success: false,
            code: 'NO_FACE_DETECTED',
            message: 'No face detected in this photo. Please choose a clear photo of your face.'
        });
    } catch (err) {
        // The inference service is unreachable or timed out.
        //
        // Reported distinctly rather than as "no face found". Telling someone
        // their photo is unusable when the truth is that a server is down sends
        // them off to retake a perfectly good picture, and they will get the
        // same answer every time. `available: false` lets the client say what is
        // actually wrong and decide whether to let the signup continue.
        const isNoFace = err.response?.status === 400
            && err.response?.data?.detail?.code === 'NO_FACE_DETECTED';

        if (isNoFace) {
            return res.status(200).json({
                success: false,
                code: 'NO_FACE_DETECTED',
                message: 'No face detected in this photo. Please choose a clear photo of your face.'
            });
        }

        console.error('Face check unavailable:', err.message);
        return res.status(200).json({
            success: false,
            available: false,
            code: 'FACE_CHECK_UNAVAILABLE',
            message: 'We could not check this photo just now. You can continue, or try again in a moment.'
        });
    }
});

/**
 * POST /api/auth/signup
 */
router.post('/signup', validateBody(schemas.signup), async (req, res) => {
    try {
        const {
            email, password, full_name, role, caretaker_code, care_relationship, phone,
            emergency_contact, emergency_contact_name, emergency_contact_phone,
            avatar
        } = req.body;

        let patientToLink = null;

        if (role === 'caretaker') {
            if (!caretaker_code) {
                return res.status(403).json({
                    error: 'A valid Patient ID is required',
                    code: 'PATIENT_ID_REQUIRED'
                });
            }

            const { data: patient } = await supabaseAdmin
            .from('profiles')
            .select('id, role')
            .eq('public_id', caretaker_code)
            .single();

            if (!patient || patient.role !== 'patient') {
                return res.status(400).json({ error: 'Invalid Patient ID. Please check the code and try again.', code: 'INVALID_CODE' });
            }

            patientToLink = patient;
        }

        // Decoded before the account is created so an unreadable photo fails
        // fast, rather than leaving a user who exists in auth but has no
        // profile photo and no obvious way to supply one.
        try {
            decodeAvatar(avatar);
        } catch (err) {
            return res.status(422).json({
                error: err.message,
                code: err.code || 'AVATAR_INVALID'
            });
        }

        // Supabase defaults its confirmation link to the project's Site URL,
        // which starts life as http://localhost:3000 — a port nothing here
        // listens on, so the user lands on "refused to connect". Sending an
        // explicit redirect makes the link point at this deployment's frontend.
        // The target must also be listed under Authentication → URL
        // Configuration → Redirect URLs in the Supabase dashboard.
        const { data, error } = await supabaseClient.auth.signUp({
            email,
            password,
            options: {
                emailRedirectTo: `${PUBLIC_APP_URL}/auth/callback`,
                data: {
                    full_name
                }
            }
        });

        if (error) {
            return res.status(400).json({ error: error.message, code: 'SIGNUP_FAILED' });
        }

        // Supabase returns a user object even when the email is already
        // registered — an empty `identities` array is the signal. Writing a
        // profile here would let anyone who knows a caretaker's email reset that
        // account's name and demote its role, so bail out with the same generic
        // response a real signup gets (no account enumeration).
        const isExistingAccount = Array.isArray(data.user?.identities)
            && data.user.identities.length === 0;

        if (isExistingAccount) {
            // This used to answer "check your email to verify" and stop. The
            // intent was to avoid confirming which addresses are registered,
            // but the effect was a dead end: no second email is ever sent for an
            // existing account, so someone who had simply forgotten they had
            // signed up would wait for a message that was never coming, and
            // there was nothing on screen to suggest signing in instead.
            //
            // The trade-off is real and deliberate: saying this out loud lets
            // someone test whether a given address has a SmritiSetu account. Telling
            // a confused user the truth is worth more here than hiding it —
            // revert to a generic response if that judgement changes.
            return res.status(409).json({
                error: 'An account already exists for this email address. Try signing in instead.',
                code: 'EMAIL_ALREADY_REGISTERED'
            });
        }

        // The on_auth_user_created trigger already inserted a 'patient' profile.
        // Only the role needs elevating, and only for a verified invite code —
        // an update keyed on the fresh user id can never touch another account.
        // Photo first: a profile row pointing at a file that failed to upload
        // is worse than a signup that stops here and can be retried.
        let avatarPath;
        try {
            avatarPath = await storeAvatar(supabaseAdmin, data.user.id, avatar);
        } catch (err) {
            console.error('Avatar upload error:', err);
            return res.status(500).json({
                error: 'Your photo could not be saved. Please try again.',
                code: err.code || 'AVATAR_UPLOAD_FAILED'
            });
        }

        // Caretakers never supply these — the fields are absent from their form
        // and dropped here too, so a crafted request cannot plant them.
        const isPatient = role === 'patient';
        const contactPhone = emergency_contact_phone || emergency_contact || null;

        const profileFields = {
            full_name,
            role,
            phone: phone || null,
            avatar_path: avatarPath,
            emergency_contact: isPatient ? contactPhone : null,
            emergency_contact_name: isPatient ? (emergency_contact_name || null) : null,
            emergency_contact_phone: isPatient ? contactPhone : null
        };

        const { data: updated, error: profileError } = await supabaseAdmin
            .from('profiles')
            .update(profileFields)
            .eq('id', data.user.id)
            .select('id, public_id');

        if (profileError) {
            console.error('Profile update error:', profileError);
            return res.status(500).json({ error: 'Failed to initialize account profile', code: 'PROFILE_CREATE_FAILED' });
        }

        // No row updated means the signup trigger is absent (migration 007 not
        // applied). Insert directly — safe here because the user is brand new.
        if (!updated || updated.length === 0) {
            const { error: insertError } = await supabaseAdmin
                .from('profiles')
                .insert({ id: data.user.id, ...profileFields });

            if (insertError) {
                console.error('Profile creation error:', insertError);
                return res.status(500).json({ error: 'Failed to initialize account profile', code: 'PROFILE_CREATE_FAILED' });
            }
        }

        // Link the caretaker to the patient they claimed
        if (role === 'caretaker' && patientToLink) {
            const { error: linkErr } = await supabaseAdmin
                .from('care_relationships')
                .insert({
                    patient_id: patientToLink.id,
                    caretaker_id: data.user.id,
                    relationship: care_relationship || null
                });

            if (linkErr) {
                console.error('Failed to link patient to new caretaker:', linkErr);
            }

            // The caretaker provided a face photo at signup, so consent is
            // implicit. Setting it now means syncCaretakerIntoAlbum can enrol
            // their face in the patient's album immediately rather than
            // waiting for the Settings page.
            await supabaseAdmin
                .from('profiles')
                .update({ face_consent_at: new Date().toISOString(), face_consent_version: 'signup' })
                .eq('id', data.user.id)
                .then(({ error: consentErr }) => {
                    if (consentErr) console.error('Face consent update failed (non-blocking):', consentErr.message);
                });

            // Add the caretaker into the patient's "known people" album so they
            // appear in the patient's "Call someone" list and can be recognised
            // by face recognition. Best-effort: a failure here must not undo a
            // legitimate signup.
            try {
                await syncCaretakerIntoAlbum(supabaseAdmin, {
                    caretakerId: data.user.id,
                    patientId: patientToLink.id,
                    relation: care_relationship || null
                });
            } catch (albumErr) {
                console.error('Album sync failed (non-blocking):', albumErr.message);
            }
        }

        res.status(201).json({
            message: 'User created successfully. Please check your email to verify.',
            user: {
                id: data.user.id,
                email: data.user.email,
                role,
                public_id: updated?.[0]?.public_id || null
            },
            session: data.session ? {
                access_token: data.session.access_token,
                refresh_token: data.session.refresh_token,
                expires_at: data.session.expires_at
            } : null
        });
    } catch (err) {
        console.error('Signup error:', err);
        res.status(500).json({ error: 'Failed to create account', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/auth/login
 */
router.post('/login', validateBody(schemas.login), async (req, res) => {
    try {
        const { email, password } = req.body;

        const { data, error } = await supabaseClient.auth.signInWithPassword({
            email,
            password
        });

        if (error) {
            return res.status(401).json({ error: error.message, code: 'LOGIN_FAILED' });
        }

        const { data: profile, error: profileError } = await supabaseAdmin
            .from('profiles')
            .select('role, public_id')
            .eq('id', data.user.id)
            .single();

        // These two are not the same failure and must not report as one. A
        // missing row means the account really is half-created. A failed query
        // means the database disagrees with this code — most often a migration
        // that was never applied, which showed up here as "profile is not
        // ready" for an account whose profile was perfectly intact, with
        // nothing logged to say otherwise.
        if (profileError) {
            console.error('Login profile lookup failed:', profileError);
            return res.status(500).json({
                error: 'Could not read your account. Please try again shortly.',
                code: 'PROFILE_LOOKUP_FAILED'
            });
        }

        if (!profile) {
            return res.status(403).json({
                error: 'Account profile is not ready. Please contact support.',
                code: 'PROFILE_MISSING'
            });
        }

        res.json({
            access_token: data.session.access_token,
            refresh_token: data.session.refresh_token,
            expires_at: data.session.expires_at,
            user: {
                id: data.user.id,
                email: data.user.email,
                role: profile.role,
                public_id: profile.public_id
            }
        });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ error: 'Login failed', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/auth/refresh
 */
router.post('/refresh', validateBody(schemas.refreshToken), async (req, res) => {
    try {
        const { refresh_token } = req.body;

        const { data, error } = await supabaseClient.auth.refreshSession({
            refresh_token
        });

        if (error) {
            return res.status(401).json({ error: error.message, code: 'REFRESH_FAILED' });
        }

        res.json({
            access_token: data.session.access_token,
            refresh_token: data.session.refresh_token,
            expires_at: data.session.expires_at
        });
    } catch (err) {
        console.error('Refresh error:', err);
        res.status(500).json({ error: 'Token refresh failed', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/auth/logout
 *
 * Revokes every session for the caller, so signing out on one device also ends
 * it on the others — the expected behaviour when a shared or lost device is the
 * reason someone is signing out at all.
 *
 * admin.signOut() identifies the session by JWT, not by user id: passing
 * req.user.id made GoTrue reject every single logout with "invalid JWT", so
 * this endpoint used to 500 unconditionally and no session was ever revoked.
 */
router.post('/logout', authMiddleware, async (req, res) => {
    try {
        const { error } = await supabaseAdmin.auth.admin.signOut(req.token, 'global');

        // A token that is already expired or revoked means the session is gone,
        // which is exactly what the caller asked for. Reporting that as a
        // failure would only push clients into retrying a sign-out that has in
        // fact already happened.
        if (error && error.status !== 401 && error.status !== 403 && error.status !== 404) {
            console.error('Logout error:', error);
            return res.status(500).json({ error: 'Logout failed', code: 'LOGOUT_FAILED' });
        }

        res.json({ message: 'Logged out successfully' });
    } catch (err) {
        console.error('Logout error:', err);
        res.status(500).json({ error: 'Logout failed', code: 'INTERNAL_ERROR' });
    }
});

/**
 * Resetting a forgotten password.
 *
 * Three steps, because that is how the user experiences it: prove the address
 * exists, prove you can read its inbox, then choose a new password.
 *
 *   POST /forgot-password    -> is there an account? if so, email a code
 *   POST /verify-reset-code  -> is this the code? if so, hand back a short token
 *   POST /reset-password     -> set the new password using that token
 *
 * The middle step exists so the user finds out immediately whether the code was
 * right, rather than typing a new password twice and only then being told to
 * start again.
 *
 * Note on enumeration: /forgot-password says plainly when no account exists,
 * matching the decision already taken for signup. It is the difference between
 * "check your inbox" for a message that will never arrive, and being told the
 * address is wrong. Both endpoints sit behind the strict auth rate limiter.
 */

/**
 * POST /api/auth/forgot-password
 */
router.post('/forgot-password', validateBody(schemas.forgotPassword), async (req, res) => {
    try {
        const email = req.body.email.trim().toLowerCase();

        // A single indexed lookup against auth.users, via a SECURITY DEFINER
        // function that returns only a boolean (migration 018). The alternative,
        // admin.listUsers(), pages through the whole project to answer this.
        const { data: exists, error: lookupError } = await supabaseAdmin
            .rpc('account_exists_for_email', { p_email: email });

        if (lookupError) {
            console.error('Account lookup failed:', lookupError);
            return res.status(500).json({
                error: 'Could not check that address. Please try again.',
                code: 'LOOKUP_FAILED'
            });
        }

        if (!exists) {
            return res.status(404).json({
                error: 'No account exists for that email address.',
                code: 'USER_NOT_FOUND'
            });
        }

        const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
            redirectTo: `${PUBLIC_APP_URL}/forgot-password`
        });

        if (error) {
            console.error('Reset email failed:', error.message);
            return res.status(502).json({
                error: 'We could not send the email just now. Please try again shortly.',
                code: 'RESET_EMAIL_FAILED'
            });
        }

        res.json({
            message: 'We have sent a 6-digit code to that address.',
            email
        });
    } catch (err) {
        console.error('Forgot password error:', err);
        res.status(500).json({ error: 'Could not start the reset', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/auth/verify-reset-code
 *
 * Exchanges the emailed code for a short-lived token. Nothing is changed here —
 * this only confirms the person asking can read the inbox.
 */
router.post('/verify-reset-code', validateBody(schemas.verifyResetCode), async (req, res) => {
    try {
        const email = req.body.email.trim().toLowerCase();

        const { data, error } = await supabaseClient.auth.verifyOtp({
            email,
            token: req.body.code,
            type: 'recovery'
        });

        if (error || !data?.session?.access_token) {
            // Expiry and a wrong code are reported the same way on purpose:
            // distinguishing them tells someone guessing which codes were real.
            return res.status(400).json({
                error: 'That code is not right, or it has expired. Request a new one.',
                code: 'INVALID_CODE'
            });
        }

        res.json({
            message: 'Code accepted.',
            // Held in memory by the client for the final step only. It is a
            // real session token, so it is never persisted anywhere.
            reset_token: data.session.access_token
        });
    } catch (err) {
        console.error('Verify reset code error:', err);
        res.status(500).json({ error: 'Could not verify the code', code: 'INTERNAL_ERROR' });
    }
});

/**
 * POST /api/auth/reset-password
 */
router.post('/reset-password', validateBody(schemas.resetPassword), async (req, res) => {
    try {
        const { reset_token, password } = req.body;

        // The token is what proves this request is entitled to change the
        // password, so it is resolved against the auth server rather than
        // trusted. An expired or forged one identifies nobody.
        const { data: { user }, error: tokenError } =
            await supabaseAdmin.auth.getUser(reset_token);

        if (tokenError || !user) {
            return res.status(401).json({
                error: 'That reset has expired. Please start again.',
                code: 'RESET_EXPIRED'
            });
        }

        const { error } = await supabaseAdmin.auth.admin.updateUserById(user.id, { password });

        if (error) {
            console.error('Password update failed:', error.message);
            return res.status(500).json({
                error: 'Could not set the new password. Please try again.',
                code: 'PASSWORD_UPDATE_FAILED'
            });
        }

        // Every other device is signed out. Someone resetting a password may be
        // doing it because somebody else had access, and leaving those sessions
        // alive would defeat the point.
        try {
            await supabaseAdmin.auth.admin.signOut(reset_token, 'global');
        } catch (signOutErr) {
            console.error('Could not revoke other sessions:', signOutErr.message);
        }

        // logPiiAccess rather than logFromRequest: this route is unauthenticated,
        // so req.supabaseAdmin — which authMiddleware attaches — does not exist,
        // and reaching for it would throw a 500 after the password had already
        // been changed. There is no actor id for the same reason.
        logPiiAccess(supabaseAdmin, {
            actorId: user.id,
            subjectId: user.id,
            field: 'password',
            action: 'write',
            requestId: req.requestId
        });

        res.json({ message: 'Your password has been changed. You can sign in with it now.' });
    } catch (err) {
        console.error('Reset password error:', err);
        res.status(500).json({ error: 'Could not reset the password', code: 'INTERNAL_ERROR' });
    }
});

module.exports = router;
