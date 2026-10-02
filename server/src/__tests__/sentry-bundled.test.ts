// The same Sentry scenario against the production bundle of src/lib/sentry.ts: @sentry/node is bundled into dist
// (not installed in production), so this proves the bundled copy initialises, scrubs and sends.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll } from 'vitest'
import type { createErrorReporter as CreateErrorReporter } from '../lib/sentry'
import { describeSentry } from './sentry-scenario'

const outdir = mkdtempSync(join(tmpdir(), 'school-os-sentry-'))
afterAll(() => rmSync(outdir, { recursive: true, force: true }))

describeSentry('Sentry (production bundle)', async () => {
  const buildScript = pathToFileURL(join(import.meta.dirname, '..', '..', 'scripts', 'build.mjs')).href
  const { serverBuildOptions } = (await import(/* @vite-ignore */ buildScript)) as {
    serverBuildOptions: (overrides: Record<string, unknown>) => object
  }
  const { build } = await import('esbuild')
  await build(serverBuildOptions({ entryPoints: { sentry: 'src/lib/sentry.ts' }, outdir, logLevel: 'silent' }))
  const bundled = (await import(/* @vite-ignore */ pathToFileURL(join(outdir, 'sentry.js')).href)) as {
    createErrorReporter: typeof CreateErrorReporter
  }
  return bundled.createErrorReporter
})
