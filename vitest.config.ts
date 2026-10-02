// Unit and integration tests for shared/, server/ and scripts/ (Node environment). Kept apart from vite.config.ts, which
// builds the React app. Only @shared/ is aliased: tests for shared/ and server/ must not import the React app.
// src/lib/api.ts (the app's API client) is the one app file tested here: it is plain fetch code with no DOM or @/
// imports, so it runs under Node with fetch mocked.
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
  test: {
    include: ['shared/**/*.test.ts', 'server/**/*.test.ts', 'scripts/**/*.test.ts', 'src/lib/__tests__/api.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    environment: 'node',
  },
})
