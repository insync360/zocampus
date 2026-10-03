// The HTTP server in-process: keep-alive settings for the load balancer, and graceful shutdown.
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createShutdown, HEADERS_TIMEOUT_MS, KEEP_ALIVE_TIMEOUT_MS, startHttpServer, type HttpServer } from '../server'
import { buildTestApp } from './helpers'

let cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanup.map((close) => close()))
  cleanup = []
})

async function start() {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  let entered!: () => void
  const inHandler = new Promise<void>((resolve) => (entered = resolve))
  const built = buildTestApp(
    {},
    {
      mount: ({ v1 }) =>
        v1.get('/slow', async (c) => {
          entered()
          await gate
          return c.json({ finished: true })
        }),
    },
  )
  cleanup.push(built.close)
  const http: HttpServer = startHttpServer(built.app, 0)
  await new Promise<void>((resolve) => (http.server.listening ? resolve() : http.server.once('listening', resolve)))
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        http.server.closeAllConnections()
        http.server.close(() => resolve())
      }),
  )
  const url = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`
  return { http, url, release, inHandler, logs: built.logs, log: built.deps.log }
}

describe('startHttpServer', () => {
  it('keeps idle connections longer than the load balancer (60 s), so it never closes one the LB reuses', async () => {
    const { http } = await start()
    expect(KEEP_ALIVE_TIMEOUT_MS).toBe(65_000)
    expect(http.server.keepAliveTimeout).toBe(65_000)
    expect(http.server.headersTimeout).toBe(HEADERS_TIMEOUT_MS)
    expect(http.server.headersTimeout).toBeGreaterThan(http.server.keepAliveTimeout)
  })
})

describe('createShutdown', () => {
  it('stops accepting, finishes the request in flight, then closes resources and exits 0', async () => {
    const { http, url, release, inHandler, log, logs } = await start()
    const events: string[] = []
    const exits: number[] = []
    const shutdown = createShutdown({
      http,
      log,
      close: async () => {
        events.push(`close (in flight: ${http.inFlight()})`)
      },
      exit: (code) => exits.push(code),
      drainTimeoutMs: 5_000,
    })

    // Recorded on the server, once the response has been handed to the socket: close() must come after that. (Not when
    // the client's fetch resolves: reading the response off the socket is a separate event, which under load can run
    // after close(), and that ordering is fine; the client still gets the whole response, checked below.)
    http.server.on('request', (req, res) => {
      if (req.url === '/api/v1/slow') res.on('finish', () => events.push('slow request answered'))
    })
    const slow = fetch(`${url}/api/v1/slow`).then(async (res) => ({ status: res.status, body: await res.json() }))
    await inHandler
    const done = shutdown('SIGTERM')

    // New connections are refused while the request in flight finishes. shutdown() stops listening synchronously.
    expect(http.server.listening).toBe(false)
    await expect(fetch(`${url}/api/health`)).rejects.toThrow()
    expect(events).toEqual([])

    release()
    expect(await slow).toEqual({ status: 200, body: { finished: true } })
    await done
    expect(events).toEqual(['slow request answered', 'close (in flight: 0)'])
    expect(exits).toEqual([0])
    expect(logs.map((l) => l.msg)).toEqual(
      expect.arrayContaining(['shutting down: no new connections, draining requests', 'shutdown complete']),
    )

    // A second signal exits at once with 1.
    await shutdown('SIGINT')
    expect(exits).toEqual([0, 1])
  })
})
