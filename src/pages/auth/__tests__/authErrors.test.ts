// The web sign-in's wording for the API's refusals: WhatsApp sign-in codes (Dec 2026) add code_undeliverable.
import { describe, expect, it } from 'vitest'
import { ApiError } from '@shared/api/client'
import en from '@shared/locales/en/auth'
import { authErrorText, inviteLinkProblem } from '../authErrors'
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

describe('inviteLinkProblem (the invite page, launch fix Dec 2026)', () => {
  const tv = ((key: string, vars?: Record<string, unknown>) => (vars ? `${key}:${JSON.stringify(vars)}` : key)) as unknown as TFunction<'auth'>
  const limited = (retryAfterSeconds: number | null) =>
    new ApiError({ code: 'rate_limited', status: 429, message: 'x', retryAfterSeconds })

  it('a refused or unknown link is "invalid"; nothing else is', () => {
    expect(inviteLinkProblem(tv, refusal('invalid_code', 401))).toEqual({ kind: 'invalid', text: 'invite.invalid' })
  })

  it('429 says to wait, in whole minutes from Retry-After (15 when the server gives none)', () => {
    expect(inviteLinkProblem(tv, limited(61))).toEqual({ kind: 'retry', text: 'invite.tooMany:{"count":2}' })
    expect(inviteLinkProblem(tv, limited(30))).toEqual({ kind: 'retry', text: 'invite.tooMany:{"count":1}' })
    expect(inviteLinkProblem(tv, limited(null))).toEqual({ kind: 'retry', text: 'invite.tooMany:{"count":15}' })
    expect(en['invite.tooMany']).toEqual({
      one: 'Too many tries. Wait {count} minute, then try again.',
      other: 'Too many tries. Wait {count} minutes, then try again.',
    })
  })

  it('network trouble and server errors ask to try again, not "invalid"', () => {
    for (const e of [refusal('network_error', 0), refusal('timeout', 0), refusal('internal_error', 500), refusal('service_unavailable', 503), new Error('x')]) {
      expect(inviteLinkProblem(tv, e)).toEqual({ kind: 'retry', text: 'invite.retry' })
    }
    expect(en['invite.retry']).toBe('Could not check this invite link right now. Check your connection and try again.')
  })
})

describe('the invite code step wording', () => {
  it('names where the code went', () => {
    expect(en['invite.codeSent']).toContain('{sentTo}')
    expect(en['invite.codeLabel']).toBe('6-digit code')
  })
})
