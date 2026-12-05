// The sign-in screens' wording for the API's refusals (auth.error.* and otp.undeliverable), kept apart from the
// components in authUi.tsx so it can be tested without a DOM.
import { ApiError } from '@/lib/api'
import type { TFunction } from '@/i18n'

const KNOWN = new Set([
  'invalid_code',
  'invalid_credentials',
  'account_locked',
  'rate_limited',
  'school_not_found',
  'school_unavailable',
])

/** The code of the server's refusal of the password field, if that is what it refused. */
function passwordProblem(details: unknown): string | undefined {
  if (!Array.isArray(details)) return undefined
  const found = details.find((d) => (d as { path?: unknown } | null)?.path === 'password') as { code?: unknown } | undefined
  return found ? String(found.code ?? 'weak_password') : undefined
}

/** A sign-in failure in the person's language. Server wording is never shown raw. */
export function authErrorText(t: TFunction<'auth'>, error: unknown): string {
  if (error instanceof ApiError) {
    if (KNOWN.has(error.code)) return t(`error.${error.code}` as Parameters<TFunction<'auth'>>[0])
    if (error.code === 'network_error' || error.code === 'timeout') return t('error.network')
    // WhatsApp refused a known parent's sign-in code (no SMS to fall back on).
    if (error.code === 'code_undeliverable') return t('otp.undeliverable')
    if (error.code === 'school_required') return t('staff.needSchool')
    // A new password the server refused as too easy to guess (Prompt 36).
    if (error.code === 'validation_failed' && passwordProblem(error.details)) {
      return passwordProblem(error.details) === 'context_password' ? t('error.contextPassword') : t('error.weakPassword')
    }
  }
  return t('error.generic')
}
