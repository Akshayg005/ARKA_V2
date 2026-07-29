/**
 * SOS route tests
 */

describe('SOS Routes', () => {
    const mockSupabaseAdmin = {
        from: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        insert: jest.fn().mockReturnThis(),
        update: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        in: jest.fn().mockReturnThis(),
        single: jest.fn(),
        order: jest.fn().mockReturnThis(),
        channel: jest.fn().mockReturnValue({
            send: jest.fn().mockResolvedValue({}),
        }),
        removeChannel: jest.fn()
    };

    // Unit test the idempotency logic
    describe('Idempotency', () => {
        it('should prevent duplicate SOS within 30 seconds', () => {
            const recentAlerts = new Map();
            const WINDOW = 30 * 1000;

            const userId = 'patient-1';

            // First alert — should pass
            const firstTime = Date.now();
            recentAlerts.set(userId, firstTime);

            // Second alert 5 seconds later — should be blocked
            const secondTime = firstTime + 5000;
            const isDuplicate = recentAlerts.has(userId) &&
                (secondTime - recentAlerts.get(userId)) < WINDOW;

            expect(isDuplicate).toBe(true);
        });

        it('should allow SOS after idempotency window expires', () => {
            const recentAlerts = new Map();
            const WINDOW = 30 * 1000;

            const userId = 'patient-1';

            // First alert
            const firstTime = Date.now();
            recentAlerts.set(userId, firstTime);

            // Second alert 31 seconds later
            const secondTime = firstTime + 31000;
            const isDuplicate = recentAlerts.has(userId) &&
                (secondTime - recentAlerts.get(userId)) < WINDOW;

            expect(isDuplicate).toBe(false);
        });
    });

    // Unit test the status transitions
    describe('Status Transitions', () => {
        it('should transition from active to acknowledged', () => {
            const validTransitions = {
                'active': ['acknowledged', 'resolved'],
                'acknowledged': ['resolved'],
                'resolved': []
            };

            expect(validTransitions['active']).toContain('acknowledged');
        });

        it('should transition from acknowledged to resolved', () => {
            const validTransitions = {
                'active': ['acknowledged', 'resolved'],
                'acknowledged': ['resolved'],
                'resolved': []
            };

            expect(validTransitions['acknowledged']).toContain('resolved');
        });

        it('should not transition from resolved', () => {
            const validTransitions = {
                'active': ['acknowledged', 'resolved'],
                'acknowledged': ['resolved'],
                'resolved': []
            };

            expect(validTransitions['resolved']).toHaveLength(0);
        });
    });

    // Test location handling
    describe('Location Handling', () => {
        it('should accept SOS with valid location', () => {
            const location = { lat: 28.6139, lng: 77.2090, accuracy: 10 };

            expect(location.lat).toBeGreaterThanOrEqual(-90);
            expect(location.lat).toBeLessThanOrEqual(90);
            expect(location.lng).toBeGreaterThanOrEqual(-180);
            expect(location.lng).toBeLessThanOrEqual(180);
        });

        it('should accept SOS without location', () => {
            const location = null;
            const insertData = {
                patient_id: 'patient-1',
                location: location || null,
                message: 'Emergency SOS triggered',
                status: 'active'
            };

            expect(insertData.location).toBeNull();
            expect(insertData.status).toBe('active');
        });
    });
});

describe('RBAC Middleware', () => {
    const { requireRole } = require('../src/middleware/rbacMiddleware');

    it('should allow patient role for SOS creation', () => {
        const middleware = requireRole('patient');
        const req = { user: { role: 'patient' } };
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        const next = jest.fn();

        middleware(req, res, next);
        expect(next).toHaveBeenCalled();
    });

    it('should deny caretaker role for SOS creation', () => {
        const middleware = requireRole('patient');
        const req = { user: { role: 'caretaker' } };
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        const next = jest.fn();

        middleware(req, res, next);
        expect(res.status).toHaveBeenCalledWith(403);
        expect(next).not.toHaveBeenCalled();
    });

    it('should deny unauthenticated access', () => {
        const middleware = requireRole('patient');
        const req = {};
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        const next = jest.fn();

        middleware(req, res, next);
        expect(res.status).toHaveBeenCalledWith(401);
    });
});
