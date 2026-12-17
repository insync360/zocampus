// A fake ZoCampus API for the app's tests: routes by method and path, answers with the server's error envelope, and
// records every call (with its headers and JSON body).
import type { FetchLike, ResponseLike } from '@shared/api/client'

export interface Call {
  method: string
  path: string
  query: string
  headers: Record<string, string>
  body: unknown
}

export interface Answer {
  status: number
  body?: unknown
}

export type Handler = (call: Call) => Answer | Promise<Answer>

export function reply(status: number, body?: unknown): ResponseLike {
  const text = body === undefined ? '' : JSON.stringify(body)
  return {
    status,
    headers: { get: () => null },
    json: async () => JSON.parse(text) as unknown,
    text: async () => text,
  }
}

export const fail = (status: number, code: string): Answer => ({ status, body: { error: { code, message: code } } })

export function fakeServer(base = 'https://api.staging.zocampus.in/api') {
  const routes = new Map<string, Handler>()
  const calls: Call[] = []
  const fetch: FetchLike = async (url, init) => {
    if (!url.startsWith(base)) throw new Error(`unexpected host: ${url}`)
    const [path = '', query = ''] = url.slice(base.length).split('?')
    const call: Call = {
      method: init.method,
      path,
      query,
      headers: init.headers,
      body: init.body ? (JSON.parse(init.body) as unknown) : undefined,
    }
    calls.push(call)
    const handler = routes.get(`${init.method} ${path}`)
    if (!handler) return reply(404, { error: { code: 'not_found', message: `${init.method} ${path}` } })
    const answer = await handler(call)
    return reply(answer.status, answer.body)
  }
  return {
    fetch,
    calls,
    on(method: string, path: string, handler: Handler) {
      routes.set(`${method} ${path}`, handler)
    },
    callsTo(method: string, path: string) {
      return calls.filter((c) => c.method === method && c.path === path)
    },
  }
}

export function appTokens(
  n: number,
  role: 'parent' | 'teacher' | 'principal' | 'staff' | 'sales_executive' | 'warden' = 'parent',
) {
  return {
    accessToken: `ACCESS-SECRET-${n}`,
    refreshToken: `REFRESH-SECRET-${n}`,
    accessExpiresAt: '2026-12-05T10:15:00.000Z',
    role,
    roles: [role],
  }
}
