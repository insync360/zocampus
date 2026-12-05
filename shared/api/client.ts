// The API client core, shared by the web app and the native app. Pure TypeScript: no DOM, no Node, no React Native.
// It owns what is the same everywhere: URLs and query strings, JSON bodies, the Idempotency-Key on writes (kept when a
// write is retried), the X-Academic-Year header, typed ApiError failures, and one retry after a refreshed login.
// What differs is passed in: the `fetch` to use and an AuthAdapter (web: session cookie + CSRF + X-School; the app:
// bearer token + X-School).
import { ApiError, type ApiErrorCode } from './errors'

export { ApiError, isRetryableWrite, type ApiErrorCode } from './errors'

export type Query = Record<string, string | number | boolean | null | undefined>

export interface RequestOptions {
  query?: Query
  headers?: Record<string, string>
  /** An AbortSignal; typed loosely because shared/ has no DOM types. Passed to fetch as given. */
  signal?: unknown
  /** Writes only: reuse a key to retry the same write. A new one is made per call otherwise. */
  idempotencyKey?: string
  /**
   * Never send X-Academic-Year with this call, whatever year is selected: for calls that are about the school and not
   * one of its years (who is signed in, the list of years, the rollover), and for a write saved earlier that belongs
   * to the current year (the offline attendance queue).
   */
  currentYear?: boolean
}

/** The part of a fetch Response the core reads (shared/ has no DOM types, so it is declared here). */
export interface ResponseLike {
  status: number
  headers: { get(name: string): string | null }
  json(): Promise<unknown>
  text(): Promise<string>
}

/** The part of `fetch` the core calls. The browser's fetch and React Native's fetch both fit (through a thin wrapper). */
export interface FetchLike {
  (
    url: string,
    init: {
      method: string
      headers: Record<string, string>
      body?: string
      credentials?: 'include' | 'omit'
      signal?: unknown
    },
  ): Promise<ResponseLike>
}

/** How a platform signs requests. */
export interface AuthAdapter {
  /** Extra headers for a call (lowercase names). A header the caller set on the call itself wins over these. */
  headers(method: string): Record<string, string> | Promise<Record<string, string>>
  credentials: 'include' | 'omit'
  /**
   * Called on a 401, with the headers that request was sent with (so a token that was already replaced since can be
   * told from one the server refused). Return true after refreshing the login, and the request is sent once more.
   */
  onUnauthorized?(refused: { headers: Record<string, string> }): Promise<boolean>
}

export interface ApiCoreOptions {
  baseUrl: string
  fetch: FetchLike
  auth: AuthAdapter
  newKey?: () => string
  /** The academic year being looked at when it isn't the current one (X-Academic-Year). */
  year?: () => string | null
  /** Told about every failure the core throws (the web app's global listener). Must not throw; if it does it is ignored. */
  onError?: (error: ApiError) => void
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** The header that asks for another academic year's records (shared/rollover.ts YEAR_HEADER), lowercase. */
const YEAR_HEADER_NAME = 'x-academic-year'

interface CryptoLike {
  randomUUID?: () => string
  getRandomValues?: (bytes: Uint8Array) => Uint8Array
}

/** A fresh Idempotency-Key (a v4 UUID). Uses the platform's crypto when it has it, and Math.random when it doesn't. */
export function newIdempotencyKey(): string {
  const c = (globalThis as { crypto?: CryptoLike }).crypto
  if (c?.randomUUID) return c.randomUUID()
  const bytes = new Uint8Array(16)
  if (c?.getRandomValues) c.getRandomValues(bytes)
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** application/x-www-form-urlencoded, as URLSearchParams writes it (shared/ has no DOM types, so no URLSearchParams). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

const formEncode = (value: string) =>
  // A lone surrogate makes encodeURIComponent throw; URLSearchParams turns it into U+FFFD, so do the same.
  encodeURIComponent(value.replace(LONE_SURROGATE, '�'))
    .replace(/%20/g, '+')
    .replace(/[!'()~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)

function buildUrl(baseUrl: string, path: string, query?: Query): string {
  const pairs: string[] = []
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null) pairs.push(`${formEncode(key)}=${formEncode(String(value))}`)
  }
  return `${baseUrl}${path}${pairs.length ? `?${pairs.join('&')}` : ''}`
}

async function toApiError(response: ResponseLike, idempotencyKey: string | null): Promise<ApiError> {
  const requestId = response.headers.get('x-request-id')
  const retryAfter = Number(response.headers.get('retry-after'))
  const retryAfterSeconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null
  let body: unknown
  try {
    body = await response.json()
  } catch {
    body = undefined
  }
  const error = (body as { error?: { code?: unknown; message?: unknown; details?: unknown } } | undefined)?.error
  if (error && typeof error.code === 'string' && typeof error.message === 'string') {
    return new ApiError({
      code: error.code as ApiErrorCode,
      status: response.status,
      message: error.message,
      details: error.details,
      requestId,
      retryAfterSeconds,
      idempotencyKey,
    })
  }
  return new ApiError({
    code: 'http_error',
    status: response.status,
    message: `The server answered ${response.status}.`,
    requestId,
    retryAfterSeconds,
    idempotencyKey,
  })
}

/** One attempt: the answer, and the headers it was sent with. */
interface Sent {
  response: ResponseLike
  headers: Record<string, string>
}

const isOk = (response: ResponseLike) => response.status >= 200 && response.status < 300

export function createApiCore({
  baseUrl,
  fetch: fetchImpl,
  auth,
  newKey = newIdempotencyKey,
  year = () => null,
  onError,
}: ApiCoreOptions) {
  function report(error: ApiError): ApiError {
    try {
      onError?.(error)
    } catch {
      // A listener must never turn one failure into another.
    }
    return error
  }

  /** The caller's headers (lowercased), then the adapter's where the caller left a name unset. */
  async function withAuth(headers: Record<string, string>, method: string): Promise<void> {
    for (const [name, value] of Object.entries(await auth.headers(method))) {
      const lower = name.toLowerCase()
      if (!headers[lower]) headers[lower] = value
    }
  }

  /** X-Academic-Year while another year than the current one is selected (unless the call opts out). */
  function addYear(headers: Record<string, string>, options: RequestOptions): void {
    if (options.currentYear) {
      delete headers[YEAR_HEADER_NAME]
      return
    }
    const label = year()
    if (label && !headers[YEAR_HEADER_NAME]) headers[YEAR_HEADER_NAME] = label
  }

  /** Runs `attempt`; on a 401 asks the adapter to refresh the login and, if it did, runs it once more. */
  async function withRetry(attempt: () => Promise<Sent>): Promise<ResponseLike> {
    const first = await attempt()
    if (first.response.status !== 401 || !auth.onUnauthorized) return first.response
    let refreshed = false
    try {
      refreshed = await auth.onUnauthorized({ headers: { ...first.headers } })
    } catch {
      refreshed = false
    }
    return refreshed ? (await attempt()).response : first.response
  }

  /** Sends once and returns the answer. Throws ApiError when nothing arrived. */
  async function send(
    method: Method,
    url: string,
    body: string | undefined,
    headers: Record<string, string>,
    options: RequestOptions,
    abortAware: boolean,
  ): Promise<ResponseLike> {
    try {
      return await fetchImpl(url, { method, headers, body, credentials: auth.credentials, signal: options.signal })
    } catch (cause) {
      if (abortAware) {
        // The caller cancelled (an abort, or AbortSignal.timeout): its own code, so it isn't shown as a network
        // problem, and with the Idempotency-Key, since the write may have reached the server.
        const name = (cause as { name?: unknown } | null)?.name
        if (name === 'AbortError' || name === 'TimeoutError') {
          throw new ApiError({
            code: name === 'AbortError' ? 'aborted' : 'timeout',
            status: 0,
            message: name === 'AbortError' ? 'The request was cancelled.' : 'The request took too long.',
            idempotencyKey: headers['idempotency-key'] ?? null,
          })
        }
      }
      throw new ApiError({
        code: 'network_error',
        status: 0,
        message: 'Could not reach ZoCampus. Check the connection.',
        idempotencyKey: abortAware ? (headers['idempotency-key'] ?? null) : null,
      })
    }
  }

  async function request<T>(method: Method, path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    // Lowercase names, so a caller's "Idempotency-Key" replaces ours instead of being sent alongside it.
    const base: Record<string, string> = { accept: 'application/json' }
    for (const [name, value] of Object.entries(options.headers ?? {})) base[name.toLowerCase()] = value
    if (body !== undefined) base['content-type'] = 'application/json'
    // Chosen once: a retry after a refreshed login is the same write, so it carries the same key.
    if (method !== 'GET') base['idempotency-key'] = options.idempotencyKey ?? base['idempotency-key'] ?? newKey()
    const url = buildUrl(baseUrl, path, options.query)
    const payload = body === undefined ? undefined : JSON.stringify(body)

    const attempt = async (): Promise<Sent> => {
      const headers = { ...base }
      await withAuth(headers, method)
      addYear(headers, options)
      return { headers, response: await send(method, url, payload, headers, options, true) }
    }

    const response = await withRetry(attempt)

    const idempotencyKey = base['idempotency-key'] ?? null
    if (!isOk(response)) throw report(await toApiError(response, idempotencyKey))
    const text = await response.text()
    if (!text) return undefined as T
    try {
      return JSON.parse(text) as T
    } catch {
      // A 200 that isn't JSON: most likely the app's index.html from a misrouted path.
      throw new ApiError({
        code: 'http_error',
        status: response.status,
        message: 'The server sent a response ZoCampus could not read.',
        requestId: response.headers.get('x-request-id'),
        idempotencyKey,
      })
    }
  }

  /**
   * A POST whose answer is not JSON (a CSV or XML export): the response itself, once it is known to have succeeded, so
   * the caller reads the bytes. The same auth and year headers as any write (no Idempotency-Key: exports change
   * nothing), and the same typed errors when the server refuses.
   */
  async function postForResponse(path: string, body: unknown, options: RequestOptions = {}): Promise<ResponseLike> {
    const base: Record<string, string> = { 'content-type': 'application/json' }
    for (const [name, value] of Object.entries(options.headers ?? {})) base[name.toLowerCase()] = value
    const url = buildUrl(baseUrl, path, options.query)
    const payload = JSON.stringify(body ?? {})
    const attempt = async (): Promise<Sent> => {
      const headers = { ...base }
      await withAuth(headers, 'POST')
      addYear(headers, options)
      return { headers, response: await send('POST', url, payload, headers, options, false) }
    }
    const response = await withRetry(attempt)
    if (!isOk(response)) throw report(await toApiError(response, null))
    return response
  }

  return {
    postForResponse,
    get: <T>(path: string, options?: RequestOptions) => request<T>('GET', path, undefined, options),
    post: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('POST', path, body, options),
    put: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PUT', path, body, options),
    patch: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PATCH', path, body, options),
    // `body`: a JSON body for the few DELETEs that name what to remove (DELETE /v1/push/devices { fcmToken }).
    delete: <T>(path: string, options?: RequestOptions & { body?: unknown }) =>
      request<T>('DELETE', path, options?.body, options),
  }
}

export type ApiCore = ReturnType<typeof createApiCore>
