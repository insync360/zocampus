// Support access calls (Prompt 33, BILL-5). The contract is shared/support.ts; the servers are
// server/src/routes/platform-support.ts (the platform console) and server/src/routes/support-access.ts (the school,
// and a support view's own start and end). Plain fetch through src/lib/api.ts, like the other console screens.
import type {
  BreakGlassRequest,
  SupportAccessMinutes,
  SupportAccessRequest,
  SupportEnterTicket,
  SupportGrantDto,
  SupportGrantList,
} from '@shared/support'
import { api, ApiError, readCsrfCookie } from './api'

/** A write that may be the page's first call: get the CSRF cookie first if it's missing, and retry once if refused. */
async function write<T>(path: string, body: unknown, primer: string, idempotencyKey?: string): Promise<T> {
  if (!readCsrfCookie()) await api.get(primer).catch(() => undefined)
  try {
    return await api.post<T>(path, body, { idempotencyKey })
  } catch (error) {
    if (error instanceof ApiError && error.code === 'csrf_failed') {
      await api.get(primer).catch(() => undefined)
      return api.post<T>(path, body, { idempotencyKey })
    }
    throw error
  }
}

export const supportApi = {
  // ── The platform console ──────────────────────────────────────────────────────────────────────────────────────────
  grants: (school?: string) => api.get<SupportGrantList>('/platform/support/grants', { query: { school } }),
  /** Asks the school. Pass the form's key so a retry asks once. */
  requestAccess: (body: SupportAccessRequest, idempotencyKey?: string) =>
    api.post<SupportGrantDto>('/platform/support/grants', body, { idempotencyKey }),
  /** The owner only: access without consent; the school is told at once. */
  breakGlass: (body: BreakGlassRequest, idempotencyKey?: string) =>
    api.post<SupportGrantDto>('/platform/support/grants/break-glass', body, { idempotencyKey }),
  /** A one-time link to the school's address (60 seconds, single use). */
  enterLink: (id: string) => api.post<SupportEnterTicket>(`/platform/support/grants/${id}/enter`),
  /** Withdraws a request or ends an access early. */
  end: (id: string) => api.post<SupportGrantDto>(`/platform/support/grants/${id}/end`),

  // ── A support view's own start and end (at the school's address) ──────────────────────────────────────────────────
  enter: (code: string) =>
    write<{ status: 'entered'; expiresAt: string; now: string }>('/v1/auth/support/enter', { code }, '/v1/auth/school'),
  exit: () => write<{ status: 'left' }>('/v1/auth/support/exit', undefined, '/v1/auth/school'),

  // ── The school (its admin) ────────────────────────────────────────────────────────────────────────────────────────
  access: () => api.get<SupportGrantList>('/v1/support/access'),
  grant: (id: string, minutes: SupportAccessMinutes, idempotencyKey?: string) =>
    api.post<SupportGrantDto>('/v1/support/access/grant', { id, minutes }, { idempotencyKey }),
  decline: (id: string, idempotencyKey?: string) =>
    api.post<SupportGrantDto>('/v1/support/access/decline', { id }, { idempotencyKey }),
  revoke: (id: string, idempotencyKey?: string) =>
    api.post<SupportGrantDto>('/v1/support/access/revoke', { id }, { idempotencyKey }),
}
