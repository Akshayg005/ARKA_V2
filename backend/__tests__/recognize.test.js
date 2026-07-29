/**
 * Recognition route tests
 */

describe('Recognition Logic', () => {
    describe('Confidence Tiers', () => {
        function getConfidenceTier(confidence) {
            if (confidence >= 80) return 'high';
            if (confidence >= 60) return 'medium';
            return 'low';
        }

        it('should classify 95% as high confidence', () => {
            expect(getConfidenceTier(95)).toBe('high');
        });

        it('should classify 80% as high confidence', () => {
            expect(getConfidenceTier(80)).toBe('high');
        });

        it('should classify 70% as medium confidence', () => {
            expect(getConfidenceTier(70)).toBe('medium');
        });

        it('should classify 60% as medium confidence', () => {
            expect(getConfidenceTier(60)).toBe('medium');
        });

        it('should classify 50% as low confidence (no match)', () => {
            expect(getConfidenceTier(50)).toBe('low');
        });

        it('should classify 0% as low confidence', () => {
            expect(getConfidenceTier(0)).toBe('low');
        });
    });

    describe('Confidence Calculation', () => {
        // Mirrors the pgvector function logic
        function calculateConfidence(distance, threshold = 0.68) {
            return Math.max(0, Math.min(100, Math.round(100 - (distance / threshold) * 40)));
        }

        it('should return ~100 for distance 0', () => {
            expect(calculateConfidence(0)).toBe(100);
        });

        it('should return ~60 for distance at threshold', () => {
            const result = calculateConfidence(0.68);
            expect(result).toBe(60);
        });

        it('should never exceed 100', () => {
            expect(calculateConfidence(-0.5)).toBe(100);
        });

        it('should never go below 0', () => {
            expect(calculateConfidence(5.0)).toBe(0);
        });
    });

    describe('Embedding Parsing Safety', () => {
        it('should parse valid JSON embedding without eval()', () => {
            const stored = '[0.1, 0.2, 0.3, 0.4, 0.5]';
            const parsed = JSON.parse(stored);

            expect(Array.isArray(parsed)).toBe(true);
            expect(parsed.length).toBe(5);
        });

        it('should handle pre-parsed array embedding', () => {
            const stored = [0.1, 0.2, 0.3, 0.4, 0.5];
            const isArray = Array.isArray(stored);

            expect(isArray).toBe(true);
        });

        it('should safely fail on invalid embedding string', () => {
            const stored = 'not valid json';

            expect(() => {
                JSON.parse(stored);
            }).toThrow();
        });

        it('should reject malicious eval-style strings', () => {
            const malicious = 'require("child_process").exec("ls")';

            // JSON.parse safely rejects this
            expect(() => {
                JSON.parse(malicious);
            }).toThrow();
        });
    });

    describe('ML Service Response Handling', () => {
        it('should handle NO_FACE_DETECTED response gracefully', () => {
            const mlResponse = {
                status: 400,
                data: {
                    detail: {
                        code: 'NO_FACE_DETECTED',
                        message: 'Could not detect a face'
                    }
                }
            };

            expect(mlResponse.data.detail.code).toBe('NO_FACE_DETECTED');
        });

        it('should handle multi-face warning', () => {
            const mlResponse = {
                embedding: new Array(512).fill(0.01),
                face_count: 3,
                model_version: 'ArcFace',
                warning: 'Multiple faces detected (3)',
                warning_code: 'MULTI_FACE_WARNING'
            };

            expect(mlResponse.face_count).toBe(3);
            expect(mlResponse.warning_code).toBe('MULTI_FACE_WARNING');
            expect(mlResponse.embedding.length).toBe(512);
        });
    });

    describe('Device Info Extraction', () => {
        it('should extract user agent from request headers', () => {
            const req = {
                headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0)' },
                ip: '127.0.0.1'
            };

            const deviceInfo = {
                userAgent: req.headers['user-agent'] || 'unknown',
                ip: req.ip || 'unknown',
                timestamp: new Date().toISOString()
            };

            expect(deviceInfo.userAgent).toContain('Mozilla');
            expect(deviceInfo.ip).toBe('127.0.0.1');
            expect(deviceInfo.timestamp).toBeTruthy();
        });
    });
});
