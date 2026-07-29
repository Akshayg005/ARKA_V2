/**
 * Role-based access control middleware factory.
 * Usage: router.post('/', requireRole('caretaker'), handler)
 */
function requireRole(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({
                error: 'Authentication required',
                code: 'AUTH_REQUIRED'
            });
        }

        if (!allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                error: `Access denied. Required role: ${allowedRoles.join(' or ')}`,
                code: 'INSUFFICIENT_ROLE'
            });
        }

        next();
    };
}

module.exports = { requireRole };
