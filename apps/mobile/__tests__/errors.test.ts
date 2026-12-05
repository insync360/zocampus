// The app's sign-in wording for the API's refusals: WhatsApp sign-in codes (Dec 2026) add code_undeliverable.
import { ApiError } from '@shared/api/client'
import { authErrorMessage } from '../src/errors'
import { t as translate } from '../src/i18n'
import { usePrefs } from '../src/store/prefs'

const t = (key: string) => translate('auth', key)

describe('authErrorMessage', () => {
  afterEach(() => usePrefs.getState().setLanguage('en'))

  it('web and app map code_undeliverable to otp.undeliverable', () => {
    const error = new ApiError({ code: 'code_undeliverable', status: 422, message: 'server wording' })
    expect(authErrorMessage(t, error)).toBe(
      'We couldn’t send the code on WhatsApp. Check the number, or contact your school.',
    )
    usePrefs.getState().setLanguage('hi')
    expect(authErrorMessage(t, error)).toBe(
      'हम WhatsApp पर कोड नहीं भेज सके। नंबर जाँचें, या अपने स्कूल से संपर्क करें।',
    )
  })

  it('keeps the existing refusals', () => {
    expect(authErrorMessage(t, new ApiError({ code: 'invalid_code', status: 401, message: 'x' }))).toBe(
      'That code is wrong or has expired.',
    )
    expect(authErrorMessage(t, new Error('x'))).toBe('Something went wrong. Please try again.')
  })
})
