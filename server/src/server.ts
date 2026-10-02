// The HTTP server around the Hono app, and graceful shutdown. Kept apart from index.ts so tests can run both
// in-process.
import type { Server } from 'node:http'
import { serve } from '@hono/node-server'
import type { App } from './app'
import type { Logger } from './lib/logger'

// The load balancer keeps idle connections to the instances open for 60 s. Node must keep them longer, or it closes a
// connection the load balancer is about to reuse and the client gets a 502.
export const KEEP_ALIVE_TIMEOUT_MS = 65_000
export const HEADERS_TIMEOUT_MS = 66_000

export interface HttpServer {
  server: Server
  /** Requests whose handlers are still running. */
  inFlight(): number
}

export function startHttpServer(app: App, port: number, onListening?: (port: number) => void): HttpServer {
  // Closing a socket doesn't stop its handler, so shutdown waits on this count, not just on the sockets, before it
  // closes the pool under them.
  let inFlight = 0
  const fetch: App['fetch'] = async (request, env, ctx) => {
    inFlight += 1
    try {
      return await app.fetch(request, env, ctx)
    } finally {
      inFlight -= 1
    }
  }
  const server = serve({ fetch, port }, (info) => onListening?.(info.port)) as Server
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS
  server.headersTimeout = HEADERS_TIMEOUT_MS
  return { server, inFlight: () => inFlight }
}

export interface ShutdownOptions {
  http: HttpServer
  log: Logger
  /** Stops the job queue and closes the pools, then flushes Sentry. */
  close(): Promise<void>
  exit(code: number): void
  /** How long to wait for open requests (and then again for their handlers) before moving on. */
  drainTimeoutMs?: number
}

/**
 * Returns the signal handler: stop accepting connections, let in-flight requests finish (up to drainTimeoutMs, then
 * their sockets are closed, and their handlers get as long again), close everything, exit 0. A second signal exits 1
 * at once; a shutdown that hangs exits 1 after the overall deadline.
 */
export function createShutdown({ http, log, close, exit, drainTimeoutMs = 10_000 }: ShutdownOptions) {
  let shuttingDown = false
  return async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) {
      log.warn({ signal }, 'second signal received; exiting now')
      exit(1)
      return
    }
    shuttingDown = true
    log.info({ signal }, 'shutting down: no new connections, draining requests')
    // Drain + handler wait + job queue stop (10 s) + Sentry flush (2 s), with room to spare.
    const forceExit = setTimeout(
      () => {
        log.error('shutdown took too long; exiting')
        exit(1)
      },
      drainTimeoutMs * 2 + 25_000,
    ).unref()

    const { server } = http
    await new Promise<void>((resolve) => {
      const drainTimer = setTimeout(() => {
        log.warn('requests still open after the drain timeout; closing them')
        server.closeAllConnections()
      }, drainTimeoutMs).unref()
      // Keep-alive connections with no request in flight would otherwise hold close() open until they time out (65 s),
      // including ones that go idle after their last response: close those as they appear.
      const idleSweep = setInterval(() => server.closeIdleConnections(), 100).unref()
      server.close(() => {
        clearTimeout(drainTimer)
        clearInterval(idleSweep)
        resolve()
      })
      server.closeIdleConnections()
    })
    const deadline = Date.now() + drainTimeoutMs
    while (http.inFlight() > 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
    log.info({ unfinished: http.inFlight() }, 'HTTP server closed')

    try {
      await close()
      log.info('job queue stopped and database pools closed')
    } catch (error) {
      log.error({ err: error }, 'error while closing the job queue or the pools')
    }
    clearTimeout(forceExit)
    log.info('shutdown complete')
    exit(0)
  }
}
