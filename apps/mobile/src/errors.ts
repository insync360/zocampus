// The sign-in screens' wording for the API's refusals (the web's auth.error.* keys).
import { ApiError } from '@shared/api/client'
import type { TFunction } from './i18n'

const KNOWN = new Set([
  'invalid_code',
  'invalid_credentials',
  'account_locked',
  'rate_limited',
  'school_not_found',
  'school_unavailable',
])

/** `t` is useT('auth'). `invalid` is the field's own message for a 400 (a bad phone number or code). */
export function authErrorMessage(t: TFunction, error: unknown, invalid?: string): string {
  if (!(error instanceof ApiError)) return t('error.generic')
  if (KNOWN.has(error.code)) return t(`error.${error.code}`)
  if (error.code === 'network_error' || error.code === 'timeout') return t('error.network')
  if (error.code === 'validation_failed' && invalid) return invalid
  return t('error.generic')
}
