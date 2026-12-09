// Calls for the sign-in screens (Prompt 5). The contract is shared/auth.ts; the server is server/src/routes/auth.ts
// and routes/platform-auth.ts. Plain fetch through src/lib/api.ts (TanStack Query arrives in Prompt 9).
import type { InviteAcceptResult, PlatformMeResponse, SchoolContext, SchoolRole, SignInResult } from '@shared/auth'
import { api, ApiError, readCsrfCookie } from './api'
import { APP_SOURCE, isSchoolLabel, openedFromApp } from './appHome'

export type Device = 'phone' | 'desktop'

/** What this browser is, for the session length (staff: 30 days on phones, 12 hours on desktops). */
export function currentDevice(): Device {
  try {
    return window.matchMedia('(max-width: 767px)').matches ? 'phone' : 'desktop'
  } catch {
    return 'desktop'
  }
}

/** Writes need the CSRF cookie, which any API GET sets: get it first if it's missing, and retry once if refused. */
async function write<T>(path: string, body?: unknown, primer = '/v1/auth/school'): Promise<T> {
  if (!readCsrfCookie()) await api.get(primer).catch(() => undefined)
  try {
    return await api.post<T>(path, body)
  } catch (error) {
    if (error instanceof ApiError && error.code === 'csrf_failed') {
      await api.get(primer).catch(() => undefined)
      return api.post<T>(path, body)
    }
    throw error
  }
}

export const authApi = {
  school: () => api.get<SchoolContext>('/v1/auth/school'),
  requestCode: (phone: string) => write<{ status: 'sent' }>('/v1/auth/otp/request', { phone }),
  verifyCode: (phone: string, code: string) =>
    write<SignInResult>('/v1/auth/otp/verify', { phone, code, device: currentDevice() }),
  chooseSchool: (ticket: string) =>
    write<SignInResult>('/v1/auth/otp/choose-school', { ticket, device: currentDevice() }),
  passwordSignIn: (identifier: string, password: string, remember: boolean) =>
    write<SignInResult>('/v1/auth/password/sign-in', { identifier, password, remember, device: currentDevice() }),
  totpSetup: () => write<{ secret: string; uri: string }>('/v1/auth/totp/setup'),
  totpVerify: (code: string) => write<SignInResult>('/v1/auth/totp/verify', { code }),
  forgot: (identifier: string) => write<{ status: 'sent' }>('/v1/auth/password/forgot', { identifier }),
  reset: (identifier: string, code: string, password: string) =>
    write<{ status: 'reset' }>('/v1/auth/password/reset', { identifier, code, password }),
  previewInvite: (token: string) =>
    write<{ name: string; schoolName: string; roles: SchoolRole[]; hasPassword: boolean }>('/v1/auth/invites/preview', {
      token,
    }),
  /** With `code` once the server answered code_required (a copied link onto an account with no password). */
  acceptInvite: (token: string, password: string, code?: string) =>
    write<InviteAcceptResult>('/v1/auth/invites/accept', {
      token,
      password,
      ...(code ? { code } : {}),
      remember: false,
      device: currentDevice(),
    }),
  switchRole: (role: SchoolRole) => write<SignInResult>('/v1/auth/switch-role', { role }),
  signOut: () => write<{ status: 'signed_out' }>('/v1/auth/sign-out'),

  platformMe: () => api.get<PlatformMeResponse>('/platform/me'),
  platformSignIn: (email: string, password: string) =>
    write<{ status: 'totp_required' }>('/platform/auth/sign-in', { email, password }, '/platform/me'),
  platformTotp: (code: string) => write<{ status: 'signed_in' }>('/platform/auth/totp', { code }, '/platform/me'),
  platformSignOut: () => write<{ status: 'signed_out' }>('/platform/auth/sign-out', undefined, '/platform/me'),
  // The first owner's (and any team member's) one-time enrolment link: /platform/enrol#token=…
  platformEnrolPreview: (token: string) =>
    write<{ name: string; email: string }>('/platform/enrol/preview', { token }, '/platform/me'),
  platformEnrolPassword: (token: string, password: string) =>
    write<{ status: 'totp_setup_required' }>('/platform/enrol/password', { token, password }, '/platform/me'),
  platformEnrolTotpSetup: () =>
    write<{ secret: string; uri: string }>('/platform/enrol/totp/setup', undefined, '/platform/me'),
  platformEnrolTotpConfirm: (code: string) =>
    write<{ status: 'signed_in' }>('/platform/enrol/totp/confirm', { code }, '/platform/me'),
}

/**
 * At the root address, after the parent picks a school: open that school's address with the single-use ticket in
 * the fragment (never sent to a server). Locally, the same origin with ?school=.
 */
export function schoolAddress(subdomain: string, ticket: string): string {
  // The school's label is one DNS label, never a host or a path (Prompt 36): an answer that said "evil.com/" must not
  // send the ticket anywhere but a school of ours.
  if (!isSchoolLabel(subdomain)) throw new Error('not a school label')
  const fragment = `#ticket=${encodeURIComponent(ticket)}`
  const { protocol, hostname, port } = window.location
  const local = hostname === 'localhost' || /^[\d.]+$/.test(hostname)
  if (local) return `/sign-in?school=${subdomain}${fragment}`
  const base = hostname.replace(/^(www|app)\./, '')
  // Prompt 38: a tab opened from the Play app says so at the school's address too (src/lib/appHome.ts).
  const from = openedFromApp() ? `?source=${APP_SOURCE}` : ''
  return `${protocol}//${subdomain}.${base}${port ? `:${port}` : ''}/sign-in${from}${fragment}`
}
