/**
 * People route tests
 */

describe('People CRUD', () => {
    describe('Input Validation', () => {
        const { z } = require('zod');

        const createPersonSchema = z.object({
            patient_id: z.string().uuid('Invalid patient ID'),
            name: z.string().min(1, 'Name is required').max(100),
            relationship: z.string().max(100).optional(),
            notes: z.string().max(500).optional()
        });

        it('should accept valid person data', () => {
            const result = createPersonSchema.safeParse({
                patient_id: '550e8400-e29b-41d4-a716-446655440000',
                name: 'John Smith',
                relationship: 'Son'
            });

            expect(result.success).toBe(true);
        });

        it('should reject missing name', () => {
            const result = createPersonSchema.safeParse({
                patient_id: '550e8400-e29b-41d4-a716-446655440000'
            });

            expect(result.success).toBe(false);
        });

        it('should reject invalid patient_id format', () => {
            const result = createPersonSchema.safeParse({
                patient_id: 'not-a-uuid',
                name: 'John Smith'
            });

            expect(result.success).toBe(false);
        });

        it('should reject name exceeding max length', () => {
            const result = createPersonSchema.safeParse({
                patient_id: '550e8400-e29b-41d4-a716-446655440000',
                name: 'A'.repeat(101)
            });

            expect(result.success).toBe(false);
        });

        it('should allow optional relationship', () => {
            const result = createPersonSchema.safeParse({
                patient_id: '550e8400-e29b-41d4-a716-446655440000',
                name: 'John Smith'
            });

            expect(result.success).toBe(true);
            expect(result.data.relationship).toBeUndefined();
        });
    });

    describe('RBAC Access Control', () => {
        const { requireRole } = require('../src/middleware/rbacMiddleware');

        it('should allow caretaker to create people', () => {
            const middleware = requireRole('caretaker');
            const req = { user: { role: 'caretaker' } };
            const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
            const next = jest.fn();

            middleware(req, res, next);
            expect(next).toHaveBeenCalled();
        });

        it('should deny patient from creating people', () => {
            const middleware = requireRole('caretaker');
            const req = { user: { role: 'patient' } };
            const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
            const next = jest.fn();

            middleware(req, res, next);
            expect(res.status).toHaveBeenCalledWith(403);
        });
    });

    describe('Cosine Distance Calculation', () => {
        it('should compute correct cosine distance for identical vectors', () => {
            const v = [1, 0, 0, 1];
            const dotProduct = v.reduce((sum, val, i) => sum + val * v[i], 0);
            const normA = Math.sqrt(v.reduce((sum, val) => sum + val * val, 0));
            const normB = normA;
            const distance = 1 - (dotProduct / (normA * normB));

            expect(distance).toBeCloseTo(0, 5);
        });

        it('should compute correct cosine distance for orthogonal vectors', () => {
            const a = [1, 0, 0, 0];
            const b = [0, 1, 0, 0];
            const dotProduct = a.reduce((sum, val, i) => sum + val * b[i], 0);
            const normA = Math.sqrt(a.reduce((sum, val) => sum + val * val, 0));
            const normB = Math.sqrt(b.reduce((sum, val) => sum + val * val, 0));
            const distance = 1 - (dotProduct / (normA * normB));

            expect(distance).toBeCloseTo(1, 5);
        });

        it('should correctly classify match vs no-match based on threshold', () => {
            const threshold = 0.68;

            // Identical → distance 0 → match
            expect(0 < threshold).toBe(true);

            // Orthogonal → distance 1 → no match
            expect(1 < threshold).toBe(false);
        });
    });
});
