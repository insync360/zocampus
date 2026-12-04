// Typed client for the ZoCampus API (server/). The screens use it through the loaders and actions in src/data (Prompt 9).
//
// - Calls go to /api/... on the same origin, with the session cookie (credentials: 'include').
// - Writes (POST/PUT/PATCH/DELETE) carry an Idempotency-Key, a fresh UUID per call. To retry the same write (an
//   offline queue resending, a "Try again" button), pass the same key back in: the server then returns the first
//   result instead of doing it twice.
// - Failures throw ApiError with the server's typed `code`, the HTTP status and the request id (quote it to support).
// - Writes also carry X-CSRF-Token, copied from the readable CSRF cookie the API sets (double submit; Prompt 5).
// - Locally, the school picked with ?school=<subdomain> travels as X-School (production uses the subdomain).
// - While the top bar's year select is on another year than the current one, every call carries X-Academic-Year
//   (Prompt 34): the API then answers for that year, read-only when it is archived (409 year_archived on a write).
//
//   const student = await api.get<Student>(`/v1/students/${id}`)
//   const key = newIdempotencyKey()
//   await api.post('/v1/payments', payment, { idempotencyKey: key })

export const API_BASE = '/api'

/** The server's error codes (server/src/lib/errors.ts), plus the client's own for failures with no response. */
export type ApiErrorCode =
  | 'bad_request'
  // Online payment (Prompt 19): an earlier payment for the account is still being confirmed.
  | 'payment_pending'
  | 'validation_failed'
  | 'school_required'
  | 'invalid_credentials'
  | 'invalid_code'
  | 'totp_required'
  | 'csrf_failed'
  | 'school_unavailable'
  | 'school_not_found'
  | 'totp_setup_required'
  | 'account_locked'
  | 'idempotency_key_required'
  | 'idempotency_key_invalid'
  | 'unauthorized'
  | 'forbidden'
  // A support view (Prompt 33): it never writes, reads only its allowlist, and ends when revoked or out of time.
  | 'support_read_only'
  | 'support_not_allowed'
  | 'support_ended'
  | 'not_found'
  | 'method_not_allowed'
  | 'conflict'
  | 'idempotency_in_progress'
  | 'idempotency_already_processed'
  | 'transition_not_allowed'
  | 'transition_blocked'
  | 'module_unavailable'
  | 'subdomain_taken'
  | 'timetable_clash'
  | 'messaging_closed'
  | 'slot_taken'
  | 'already_booked'
  | 'already_invited'
  | 'counter_closed'
  | 'channel_not_configured'
  | 'paper_locked'
  | 'marks_changed'
  | 'marks_invalid'
  | 'school_suspended'
  // Prompt 34: the year being looked at is archived (read-only); the rollover's own refusals; a student's status
  // can't move that way.
  | 'year_archived'
  | 'rollover_blocked'
  | 'plan_changed'
  | 'transition_refused'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'idempotency_key_reused'
  | 'rate_limited'
  | 'internal_error'
  | 'service_unavailable'
  | 'network_error'
  | 'aborted'
  | 'timeout'
  | 'http_error'

export class ApiError extends Error {
  override name = 'ApiError'
  readonly code: ApiErrorCode
  /** HTTP status, or 0 when no response arrived (offline, DNS, CORS). */
  readonly status: number
  readonly details: unknown
  readonly requestId: string | null
  /** The Idempotency-Key the failed write was sent with: pass it back to retry the same write. */
  readonly idempotencyKey: string | null
  /** From Retry-After on 429 and 409 responses. */
  readonly retryAfterSeconds: number | null

  constructor(init: {
    code: ApiErrorCode
    status: number
    message: string
    details?: unknown
    requestId?: string | null
    retryAfterSeconds?: number | null
    idempotencyKey?: string | null
  }) {
    super(init.message)
    this.code = init.code
    this.status = init.status
    this.details = init.details
    this.requestId = init.requestId ?? null
    this.idempotencyKey = init.idempotencyKey ?? null
    this.retryAfterSeconds = init.retryAfterSeconds ?? null
  }
}

/**
 * A write worth sending again with the same Idempotency-Key: no answer arrived (offline, a timeout), the server
 * failed, or it is still working on the first send. Any other answer is final: a new attempt needs a new key.
 */
export function isRetryableWrite(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  return error.status === 0 || error.status >= 500 || error.code === 'idempotency_in_progress'
}

/**
 * One listener for every refusal the client throws (set once, in main.tsx): the place for reactions that belong to the
 * whole app rather than to the screen that made the call, such as a support view that has ended.
 */
let errorListener: ((error: ApiError) => void) | null = null

export function setApiErrorListener(listener: ((error: ApiError) => void) | null): void {
  errorListener = listener
}

function report(error: ApiError): ApiError {
  try {
    errorListener?.(error)
  } catch {
    // A listener must never turn one failure into another.
  }
  return error
}

export type Query = Record<string, string | number | boolean | null | undefined>

export interface RequestOptions {
  query?: Query
  headers?: Record<string, string>
  signal?: AbortSignal
  /** Writes only: reuse a key to retry the same write. A new one is made per call otherwise. */
  idempotencyKey?: string
  /**
   * Never send X-Academic-Year with this call, whatever year is selected: for calls that are about the school and not
   * one of its years (who is signed in, the list of years, the rollover), and for a write saved earlier that belongs
   * to the current year (the offline attendance queue).
   */
  currentYear?: boolean
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface ApiClientOptions {
  baseUrl?: string
  fetch?: typeof fetch
  newKey?: () => string
  /** The CSRF token for writes; by default read from the API's CSRF cookie. */
  csrfToken?: () => string | null
  /** The school a local session is for (X-School); by default the one remembered from ?school=. */
  school?: () => string | null
  /** The academic year being looked at when it isn't the current one (X-Academic-Year); by default selectedYear(). */
  year?: () => string | null
}

const CSRF_COOKIES = ['__Host-sos_csrf', 'sos_csrf']

/** The API's readable CSRF cookie (`__Host-` in production, plain on localhost). */
export function readCsrfCookie(cookieHeader: string | undefined = globalThis.document?.cookie): string | null {
  for (const part of (cookieHeader ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=')
    if (name && CSRF_COOKIES.includes(name)) return decodeURIComponent(value.join('='))
  }
  return null
}

const SCHOOL_KEY = 'schoolos.school'

/** Remembers ?school=<subdomain> for this tab (local development, where there are no subdomains). */
export function rememberSchoolParam(search: string = globalThis.location?.search ?? ''): void {
  const school = new URLSearchParams(search).get('school')
  try {
    if (school && /^[a-z0-9-]{1,63}$/.test(school)) sessionStorage.setItem(SCHOOL_KEY, school)
  } catch {
    // Storage blocked: the header simply isn't sent.
  }
}

export function rememberedSchool(): string | null {
  try {
    return globalThis.sessionStorage?.getItem(SCHOOL_KEY) ?? null
  } catch {
    return null
  }
}

/** The header that asks for another academic year's records (shared/rollover.ts YEAR_HEADER), lowercase. */
const YEAR_HEADER_NAME = 'x-academic-year'

let yearInView: string | null = null

/**
 * The academic year every request asks for from now on ("2026-27"), or null for the school's current year (no header).
 * Set by the top bar's year select through src/data/years (Prompt 34); an archived year is read-only on the server.
 */
export function setSelectedYear(label: string | null): void {
  yearInView = label && /^\d{4}-\d{2}$/.test(label) ? label : null
}

export function selectedYear(): string | null {
  return yearInView
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID()
}

function buildUrl(baseUrl: string, path: string, query?: Query): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null) params.append(key, String(value))
  }
  const search = params.toString()
  return `${baseUrl}${path}${search ? `?${search}` : ''}`
}

async function toApiError(response: Response, idempotencyKey: string | null): Promise<ApiError> {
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

export function createApiClient({
  baseUrl = API_BASE,
  fetch: fetchImpl,
  newKey = newIdempotencyKey,
  csrfToken = () => readCsrfCookie(),
  school = rememberedSchool,
  year = selectedYear,
}: ApiClientOptions = {}) {
  /** X-Academic-Year while another year than the current one is selected (unless the call opts out). */
  function addYear(headers: Record<string, string>, options: RequestOptions): void {
    if (options.currentYear) {
      delete headers[YEAR_HEADER_NAME]
      return
    }
    const label = year()
    if (label && !headers[YEAR_HEADER_NAME]) headers[YEAR_HEADER_NAME] = label
  }

  async function request<T>(method: Method, path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    // Lowercase names, so a caller's "Idempotency-Key" replaces ours instead of being sent alongside it.
    const headers: Record<string, string> = { accept: 'application/json' }
    for (const [name, value] of Object.entries(options.headers ?? {})) headers[name.toLowerCase()] = value
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (method !== 'GET') {
      headers['idempotency-key'] = options.idempotencyKey ?? headers['idempotency-key'] ?? newKey()
      const csrf = csrfToken()
      if (csrf && !headers['x-csrf-token']) headers['x-csrf-token'] = csrf
    }
    const schoolName = school()
    if (schoolName && !headers['x-school']) headers['x-school'] = schoolName
    addYear(headers, options)

    let response: Response
    try {
      response = await (fetchImpl ?? globalThis.fetch)(buildUrl(baseUrl, path, options.query), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'include',
        signal: options.signal,
      })
    } catch (cause) {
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
      throw new ApiError({
        code: 'network_error',
        status: 0,
        message: 'Could not reach ZoCampus. Check the connection.',
        idempotencyKey: headers['idempotency-key'] ?? null,
      })
    }

    if (!response.ok) throw report(await toApiError(response, headers['idempotency-key'] ?? null))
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
        idempotencyKey: headers['idempotency-key'] ?? null,
      })
    }
  }

  /**
   * A POST that answers with a file (a CSV or XML export) instead of JSON: the file's bytes, as the server sent them.
   * The same headers as any write (CSRF, the school), and the same typed errors when the server refuses.
   */
  async function postForFile(path: string, body: unknown, options: RequestOptions = {}): Promise<Blob> {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    for (const [name, value] of Object.entries(options.headers ?? {})) headers[name.toLowerCase()] = value
    const csrf = csrfToken()
    if (csrf && !headers['x-csrf-token']) headers['x-csrf-token'] = csrf
    const schoolName = school()
    if (schoolName && !headers['x-school']) headers['x-school'] = schoolName
    addYear(headers, options)
    let response: Response
    try {
      response = await (fetchImpl ?? globalThis.fetch)(buildUrl(baseUrl, path, options.query), {
        method: 'POST',
        headers,
        body: JSON.stringify(body ?? {}),
        credentials: 'include',
        signal: options.signal,
      })
    } catch {
      throw new ApiError({ code: 'network_error', status: 0, message: 'Could not reach ZoCampus. Check the connection.' })
    }
    if (!response.ok) throw report(await toApiError(response, null))
    return response.blob()
  }

  return {
    postForFile,
    get: <T>(path: string, options?: RequestOptions) => request<T>('GET', path, undefined, options),
    post: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('POST', path, body, options),
    put: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PUT', path, body, options),
    patch: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PATCH', path, body, options),
    delete: <T>(path: string, options?: RequestOptions) => request<T>('DELETE', path, undefined, options),
  }
}

export type ApiClient = ReturnType<typeof createApiClient>

/** The app's client: same origin, real fetch. */
export const api: ApiClient = createApiClient()
