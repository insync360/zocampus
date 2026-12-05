// The web sign-in's wording for the API's refusals: WhatsApp sign-in codes (Dec 2026) add code_undeliverable.
import { describe, expect, it } from 'vitest'
import { ApiError } from '@shared/api/client'
import en from '@shared/locales/en/auth'
import { authErrorText } from '../authErrors'
import type { TFunction } from '@/i18n'

const t = ((key: string) => key) as unknown as TFunction<'auth'>
const refusal = (code: ConstructorParameters<typeof ApiError>[0]['code'], status: number) =>
  new ApiError({ code, status, message: 'server wording, never shown' })

describe('authErrorText', () => {
  it('web and app map code_undeliverable to otp.undeliverable', () => {
    expect(authErrorText(t, refusal('code_undeliverable', 422))).toBe('otp.undeliverable')
    expect(en['otp.undeliverable']).toBe(
      'We couldn’t send the code on WhatsApp. Check the number, or contact your school.',
    )
  })

  it('keeps the existing refusals', () => {
    expect(authErrorText(t, refusal('invalid_code', 401))).toBe('error.invalid_code')
    expect(authErrorText(t, refusal('network_error', 0))).toBe('error.network')
    expect(authErrorText(t, refusal('internal_error', 500))).toBe('error.generic')
    expect(authErrorText(t, new Error('x'))).toBe('error.generic')
  })
})
