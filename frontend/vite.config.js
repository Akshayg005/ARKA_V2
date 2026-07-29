import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
    plugins: [react()],
    server: {
        port: 5173,
        proxy: {
            '/api': {
                target: 'http://localhost:3001',
                changeOrigin: true
            }
        }
    },
    test: {
        environment: 'jsdom',
        globals: true,
        setupFiles: ['./src/test/setup.js'],
        // The E2E suite is driven by Playwright, which brings its own `test`
        // and `expect`. Vitest collecting those files would fail them for
        // reasons that have nothing to do with the app.
        exclude: ['node_modules/**', 'dist/**', '**/e2e/**'],
        coverage: {
            provider: 'v8',
            reporter: ['text-summary', 'html', 'lcov'],
            include: ['src/**/*.{js,jsx}'],
            exclude: ['src/test/**', 'src/**/__tests__/**', 'src/main.jsx']
        }
    }
})
