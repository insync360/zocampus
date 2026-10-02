// School OS API server entry point (systemd runs `node --enable-source-maps dist/index.js` on each instance).
//
// Startup order matters for the load balancer: the HTTP server listens first, so /api/health answers even while the
// database is down (staging's database starts after the app servers in the morning). The job queue then starts in
// the background and keeps retrying until the database is reachable; /api/health/ready reports it meanwhile.
//
// Shutdown (SIGTERM from systemd or an instance refresh, SIGINT from Ctrl-C): stop accepting connections, let
// in-flight requests finish (up to 10 s), stop pg-boss gracefully, close the pool, flush Sentry, exit.
import { serve } from '@hono/node-server'
import { createApp } from './app'
import { ConfigError, loadConfig } from './config'
import { systemClock } from './lib/clock'
import { createLogger } from './lib/logger'
import { createErrorReporter } from './lib/sentry'
import { createRuntime } from './runtime'

const DRAIN_TIMEOUT_MS = 10_000

function main() {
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
  const reporter = createErrorReporter({
    dsn: config.sentryDsn,
    release: config.releaseSha,
    environment: config.nodeEnv,
  })
  const runtime = createRuntime({ config, clock: systemClock, log, reporter })
  const app = createApp(runtime.deps)

  if (config.nodeEnv === 'production' && config.trustedProxyHops === 0) {
    log.warn("TRUSTED_PROXY_HOPS is 0 in production: every client shares the load balancer's rate-limit bucket")
  }

  // Requests whose handlers are still running. Closing a socket doesn't stop its handler, so shutdown waits on
  // this, not just on the sockets, before it closes the pool under them.
  let inFlight = 0
  const fetch: typeof app.fetch = async (request, env, ctx) => {
    inFlight += 1
    try {
      return await app.fetch(request, env, ctx)
    } finally {
      inFlight -= 1
    }
  }

  const server = serve({ fetch, port: config.port }, (info) => {
    log.info(
      { port: info.port, env: config.nodeEnv, node: process.version, sentry: Boolean(config.sentryDsn) },
      'School OS API listening',
    )
  })
  runtime.jobs.startInBackground()

  let shuttingDown = false
  async function shutdown(signal: string) {
    if (shuttingDown) {
      log.warn({ signal }, 'second signal received; exiting now')
      process.exit(1)
    }
    shuttingDown = true
    log.info({ signal }, 'shutting down: no new connections, draining requests')
    const forceExit = setTimeout(() => {
      log.error('shutdown took too long; exiting')
      process.exit(1)
    }, DRAIN_TIMEOUT_MS * 4.5).unref()

    await new Promise<void>((resolve) => {
      const drainTimer = setTimeout(() => {
        log.warn('requests still open after the drain timeout; closing them')
        if ('closeAllConnections' in server) server.closeAllConnections()
      }, DRAIN_TIMEOUT_MS).unref()
      server.close(() => {
        clearTimeout(drainTimer)
        resolve()
      })
      // Keep-alive connections with no request in flight would otherwise hold close() open.
      if ('closeIdleConnections' in server) server.closeIdleConnections()
    })
    const drainDeadline = Date.now() + DRAIN_TIMEOUT_MS
    while (inFlight > 0 && Date.now() < drainDeadline) await new Promise((resolve) => setTimeout(resolve, 50))
    log.info({ unfinished: inFlight }, 'HTTP server closed')

    try {
      await runtime.close()
      log.info('job queue stopped and database pool closed')
    } catch (error) {
      log.error({ err: error }, 'error while closing the job queue or the pool')
    }
    await reporter.close(2_000)
    clearTimeout(forceExit)
    log.info('shutdown complete')
    process.exit(0)
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('unhandledRejection', (reason) => {
    log.error({ err: reason }, 'unhandled promise rejection')
    // Sentry's own unhandled-rejection integration reports it (when SENTRY_DSN is set).
  })
  process.on('uncaughtException', (error) => {
    // The process may be in a bad state: log it (Sentry's integration reports it), flush, exit; systemd restarts it.
    log.fatal({ err: error }, 'uncaught exception; exiting')
    void reporter.close(2_000).finally(() => process.exit(1))
  })
}

main()
