/**
 * Audit trail for the sensitive fields in this system: emergency contacts,
 * declared care relationships, and biometric matches.
 *
 * "Who looked at this patient's details, and when" has to be an answerable
 * question — a caretaker's access to someone in their care is legitimate but
 * not unaccountable.
 */

/**
 * Record one access. Deliberately fire-and-forget: an audit write must never
 * fail the request that triggered it, or logging would become a way to deny
 * service. Failures are logged to stderr where the platform collects them.
 */
function logPiiAccess(supabaseAdmin, { actorId, subjectId, field, action, requestId }) {
    // The whole call is wrapped, not just the promise.
    //
    // `.catch()` only covers a rejected promise. Building the query can throw
    // synchronously — a missing client, or one whose shape is not what we
    // expect — and that throw propagates into the caller's try/catch, turning a
    // successful operation into a 500 *after* it has already happened. A
    // password reset that worked, reported as a server error, is exactly the
    // failure this helper promises never to cause.
    try {
        return supabaseAdmin
            .from('pii_access_log')
            .insert({
                actor_id: actorId || null,
                subject_id: subjectId || null,
                field,
                action,
                request_id: requestId || null
            })
            .then(({ error }) => {
                if (error) console.error('PII audit write failed:', error.message, { field, action });
            })
            .catch(err => {
                console.error('PII audit write threw:', err.message, { field, action });
            });
    } catch (err) {
        console.error('PII audit could not be attempted:', err.message, { field, action });
        return Promise.resolve();
    }
}

/** Convenience wrapper for a request handler that already has `req`. */
function logFromRequest(req, { subjectId, field, action }) {
    return logPiiAccess(req.supabaseAdmin, {
        actorId: req.user?.id,
        subjectId,
        field,
        action,
        requestId: req.requestId
    });
}

module.exports = { logPiiAccess, logFromRequest };
