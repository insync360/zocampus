// School OS API server entry point (systemd runs `node --enable-source-maps dist/index.js` on each instance).
//
// Startup order matters for the load balancer: the HTTP server listens first, so /api/health answers even while the
// database is down (staging's database starts after the app servers in the morning). The job queue then starts in
// the background and keeps retrying until the database is reachable; /api/health/ready reports it meanwhile.
//
// Shutdown (SIGTERM from systemd or an instance refresh, SIGINT from Ctrl-C): see createShutdown in server.ts.
import { createApp } from './app'
import { checkTotpKeysInBackground } from './auth/totp-keys'
import { ConfigError, loadConfig } from './config'
import { systemClock } from './lib/clock'
import { createLogger } from './lib/logger'
import { createErrorReporter } from './lib/sentry'
import { createRuntime } from './runtime'
import { createShutdown, startHttpServer } from './server'

async function main() {
  let config
  try {
    config = loadConfig()
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message)
      process.exit(1)
    }
    throw error
  }

  const log = createLogger({ level: config.logLevel, release: config.releaseSha })
  for (const warning of config.warnings) log.warn(warning)
  // Loads @sentry/node only when SENTRY_DSN is set.
  const reporter = await createErrorReporter({
    dsn: config.sentryDsn,
    release: config.releaseSha,
    environment: config.nodeEnv,
  })
  const runtime = createRuntime({ config, clock: systemClock, log, reporter })
  const app = createApp(runtime.deps)

  const http = startHttpServer(app, config.port, (port) => {
    log.info(
      { port, env: config.nodeEnv, node: process.version, sentry: Boolean(config.sentryDsn) },
      'School OS API listening',
    )
  })
  runtime.jobs.startInBackground()
  // AUTH_SECRET rotation safety: unhealthy while an enrolled authenticator secret's key isn't loaded
  // (src/auth/totp-keys.ts).
  const totpKeys = checkTotpKeysInBackground({ deps: runtime.deps, log })

  const shutdown = createShutdown({
    http,
    log,
    close: async () => {
      totpKeys.stop()
      try {
        await runtime.close()
      } finally {
        await reporter.close(2_000)
      }
    },
    exit: (code) => process.exit(code),
  })
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('unhandledRejection', (reason) => {
    // Sentry's own unhandled-rejection integration reports it (when SENTRY_DSN is set).
    log.error({ err: reason }, 'unhandled promise rejection')
  })
  process.on('uncaughtException', (error) => {
    // The process may be in a bad state: log it (Sentry's integration reports it), flush, exit; systemd restarts it.
    log.fatal({ err: error }, 'uncaught exception; exiting')
    void reporter.close(2_000).finally(() => process.exit(1))
  })
}

void main()
