const { supabaseClient, supabaseAdmin } = require('../services/supabaseService');

async function verifyToken(token) {
    try {
        const { data: { user }, error } = await supabaseClient.auth.getUser(token);

        if (error || !user) {
            return null;
        }

        return user;
    } catch (err) {
        console.error('Token verification error:', err);
        return null;
    }
}

async function getUserProfile(userId) {
    const { data, error } = await supabaseAdmin
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .single();

    if (error) {
        console.error('Error fetching profile:', error);
        return null;
    }

    return data;
}

async function authMiddleware(req, res, next) {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({
            error: 'Missing or invalid authorization header',
            code: 'AUTH_MISSING'
        });
    }

    const token = authHeader.split(' ')[1];

    try {
        const user = await verifyToken(token);

        if (!user) {
            return res.status(401).json({
                error: 'Invalid or expired token',
                code: 'AUTH_INVALID'
            });
        }

        const profile = await getUserProfile(user.id);

        req.user = {
            id: user.id,
            email: user.email,
            role: profile?.role || 'patient',
            profile: profile
        };

        // The raw bearer token. /api/auth/logout needs it: GoTrue revokes a
        // session by JWT, not by user id.
        req.token = token;

        req.supabase = supabaseClient;
        req.supabaseAdmin = supabaseAdmin;

        next();
    } catch (err) {
        console.error('Auth middleware error:', err);
        return res.status(500).json({
            error: 'Authentication failed',
            code: 'AUTH_ERROR'
        });
    }
}

module.exports = authMiddleware;
