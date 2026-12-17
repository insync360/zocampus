// Unit and integration tests for shared/, server/ and scripts/ (Node environment). Kept apart from vite.config.ts, which
// builds the React app. Only @shared/ is aliased: tests for shared/ and server/ must not import the React app.
// src/lib/api.ts (the app's API client) is tested in "unit": plain fetch code with no DOM or @/ imports. The "app"
// project tests the app's data layer (src/data) with the @/ alias, still under Node.
//
// Two projects. "unit" runs with Vitest's default parallelism. "integration" (server/src/__tests__/integration) runs
// against the one local Postgres, whose max_connections is 100 (3 kept for superusers), shared by every suite running
// on the machine (two worktrees, or a suite and the dev server). An integration file holds up to ~15 connections at
// its peak (api.test.ts: the app's pool, pg-boss and the fixture pools). With all nine files in parallel one suite
// peaked at 48 connections and two suites at 92, so a second suite ran out ("remaining connection slots are reserved",
// 53300). Three files at a time peaks at 29 for one suite and 47 for two (measured from pg_stat_activity). Projects
// with different maxWorkers run as separate groups, one after the other: unit first (sequence.groupOrder 0), then
// integration (1).
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'

const INTEGRATION = 'server/src/__tests__/integration/**/*.test.ts'
const INTEGRATION_MAX_WORKERS = 3

export default defineConfig({
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
  test: {
    exclude: ['**/node_modules/**', '**/dist/**'],
    environment: 'node',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: [
            'shared/**/*.test.ts',
            'server/**/*.test.ts',
            'scripts/**/*.test.ts',
            'src/lib/__tests__/api.test.ts',
            // The service worker's click-link check, cut from public/sw.js (Prompt 15).
            'src/lib/__tests__/sw-deep-link.test.ts',
            // The install experience (Prompt 38): pure rules with no DOM and no @/ imports.
            'src/lib/__tests__/sw-routing.test.ts',
            'src/lib/__tests__/sw-runtime.test.ts',
            'src/lib/__tests__/sw-update.test.ts',
            'src/lib/__tests__/install.test.ts',
            'src/lib/__tests__/personal-data.test.ts',
            'src/lib/__tests__/app-home.test.ts',
            'src/lib/__tests__/app-launch.test.ts',
          ],
          exclude: ['**/node_modules/**', '**/dist/**', INTEGRATION],
          sequence: { groupOrder: 0 },
        },
      },
      {
        // The app's data layer (Prompt 9): the people cache, the '@/mock' selectors that read it, loaders and
        // mutations, with the API client stubbed. Plain Node, no DOM: these are functions and zustand stores, not
        // components. The only project with the app's @/ alias.
        extends: true,
        resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
        test: {
          name: 'app',
          // Phase 4: a few presentational screen parts rendered to HTML with react-dom/server (no DOM needed).
          include: [
            'src/data/**/*.test.ts',
            'src/pages/auth/__tests__/*.test.ts',
            'src/pages/admin/admissions/__tests__/*.test.tsx',
            'src/pages/admin/hostel/__tests__/*.test.{ts,tsx}',
            'src/pages/admin/staff/__tests__/*.test.{ts,tsx}',
            'src/pages/platform/__tests__/*.test.ts',
          ],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: [INTEGRATION],
          maxWorkers: INTEGRATION_MAX_WORKERS,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
})
