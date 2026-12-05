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
// The request logic itself (headers, Idempotency-Key, typed errors, retry) is shared/api/client.ts, also used by the
// native app. This file is the web adapter: session cookie, CSRF token and X-School.
//
//   const student = await api.get<Student>(`/v1/students/${id}`)
//   const key = newIdempotencyKey()
//   await api.post('/v1/payments', payment, { idempotencyKey: key })

import {
  ApiError,
  createApiCore,
  newIdempotencyKey,
  type AuthAdapter,
  type FetchLike,
  type RequestOptions,
} from '@shared/api/client'

export { ApiError, isRetryableWrite, newIdempotencyKey } from '@shared/api/client'
export type { ApiErrorCode, Query, RequestOptions } from '@shared/api/client'

export const API_BASE = '/api'

/**
 * One listener for every refusal the client throws (set once, in main.tsx): the place for reactions that belong to the
 * whole app rather than to the screen that made the call, such as a support view that has ended.
 */
let errorListener: ((error: ApiError) => void) | null = null

export function setApiErrorListener(listener: ((error: ApiError) => void) | null): void {
  errorListener = listener
}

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

export function createApiClient({
  baseUrl = API_BASE,
  fetch: fetchImpl,
  newKey = newIdempotencyKey,
  csrfToken = () => readCsrfCookie(),
  school = rememberedSchool,
  year = selectedYear,
}: ApiClientOptions = {}) {
  // The browser's session: cookies go with every call, writes carry the CSRF token, and the school travels as X-School.
  const auth: AuthAdapter = {
    credentials: 'include',
    headers(method) {
      const headers: Record<string, string> = {}
      if (method !== 'GET') {
        const csrf = csrfToken()
        if (csrf) headers['x-csrf-token'] = csrf
      }
      const schoolName = school()
      if (schoolName) headers['x-school'] = schoolName
      return headers
    },
  }
  // A real fetch Response has everything the shared core reads; the cast only bridges the DOM and shared/ types.
  const fetchLike: FetchLike = (url, init) => (fetchImpl ?? globalThis.fetch)(url, init as RequestInit)
  const core = createApiCore({ baseUrl, fetch: fetchLike, auth, newKey, year, onError: (error) => errorListener?.(error) })

  /**
   * A POST that answers with a file (a CSV or XML export) instead of JSON: the file's bytes, as the server sent them.
   * The same headers as any write (CSRF, the school), and the same typed errors when the server refuses.
   */
  async function postForFile(path: string, body: unknown, options: RequestOptions = {}): Promise<Blob> {
    const response = await core.postForResponse(path, body, options)
    // Safe: the fetch behind the core is the browser's (or a test's Response), so the answer is a real Response.
    return (response as Response).blob()
  }

  return {
    postForFile,
    get: core.get,
    post: core.post,
    put: core.put,
    patch: core.patch,
    delete: core.delete,
  }
}

export type ApiClient = ReturnType<typeof createApiClient>

/** The app's client: same origin, real fetch. */
export const api: ApiClient = createApiClient()
