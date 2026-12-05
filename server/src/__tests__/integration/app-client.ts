// A tiny native-app client for the integration tests: calls the API host (api.<domain>) with a bearer token,
// X-School and X-Device-Id, and never sends or keeps cookies.
import { randomUUID } from 'node:crypto'
import type { App } from '../../app'
import type { Reply } from './auth-harness'

/** The API host the tests run the app's calls on (APP_API_HOST). */
export const API_HOST = 'api.zocampus.test'
export const TEST_DEVICE = '6f1c1e44-2b0a-4f53-9d38-0d1b3a6f9e21'

export interface AppCall {
  token?: string
  school?: string
  deviceId?: string | null
  body?: unknown
  /** The host the call is made on; the API host by default. */
  host?: string
  headers?: Record<string, string>
  idempotent?: boolean
}

export async function appCall<T = Record<string, unknown>>(
  app: App,
  method: string,
  path: string,
  call: AppCall = {},
): Promise<Reply<T>> {
  const headers: Record<string, string> = { host: call.host ?? API_HOST, ...call.headers }
  if (call.token) headers.authorization = `Bearer ${call.token}`
  if (call.school) headers['x-school'] = call.school
  if (call.deviceId !== null) headers['x-device-id'] = call.deviceId ?? TEST_DEVICE
  if (call.idempotent) headers['idempotency-key'] = randomUUID()
  if (call.body !== undefined) headers['content-type'] = 'application/json'
  const res = await app.request(path, {
    method,
    headers,
    body: call.body === undefined ? undefined : JSON.stringify(call.body),
  })
  const text = await res.text()
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as T, headers: res.headers }
}
