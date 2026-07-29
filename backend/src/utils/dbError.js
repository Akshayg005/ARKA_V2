/**
 * Uniform handling for Supabase/PostgREST errors.
 *
 * Raw driver errors name tables, columns, constraints and enum types. Returning
 * them verbatim hands an attacker a schema map, so they are logged server-side
 * and the client only ever sees a generic message.
 */
function dbFailure(res, error, context, requestId) {
    console.error(JSON.stringify({
        level: 'error',
        scope: 'database',
        context,
        requestId: requestId || 'unknown',
        message: error?.message,
        details: error?.details,
        code: error?.code,
        timestamp: new Date().toISOString()
    }));

    return res.status(500).json({
        error: 'A database error occurred. Please try again.',
        code: 'DB_ERROR',
        requestId
    });
}

module.exports = { dbFailure };
