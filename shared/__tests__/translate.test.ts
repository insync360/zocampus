import { describe, expect, it } from 'vitest'
import { translate, translateFrom, type TranslationSource } from '../i18n/translate'
import { EN, LOCALES } from '../locales'

const source: TranslationSource = {
  en: {
    t: {
      greeting: 'Hi {name}',
      days: { one: '{count} day', other: '{count} days' },
      onlyEnglish: 'Only English',
      blank: 'English blank',
    },
  },
  locales: {
    en: {},
    hi: { t: { greeting: 'नमस्ते {name}', blank: '  ' } },
    kn: { t: {} },
    te: { t: { greeting: 'నమస్తే {name}' } },
  },
}

describe('translateFrom', () => {
  it('falls back to English for a missing Hindi key', () => {
    expect(translateFrom(source, 'hi', 't', 'onlyEnglish')).toBe('Only English')
    expect(translateFrom(source, 'hi', 't', 'blank')).toBe('English blank')
  })

  it('uses the language when it has the key', () => {
    expect(translateFrom(source, 'hi', 't', 'greeting', { name: 'Priya' })).toBe('नमस्ते Priya')
  })

  it('picks plural by count', () => {
    expect(translateFrom(source, 'en', 't', 'days', { count: 1 })).toBe('1 day')
    expect(translateFrom(source, 'en', 't', 'days', { count: 3 })).toBe('3 days')
  })

  it('fills placeholders', () => {
    expect(translateFrom(source, 'en', 't', 'greeting', { name: 'Priya' })).toBe('Hi Priya')
    expect(translateFrom(source, 'en', 't', 'greeting', {})).toBe('Hi {name}')
  })

  it('returns key when unknown', () => {
    expect(translateFrom(source, 'kn', 't', 'nope')).toBe('nope')
    expect(translateFrom(source, 'kn', 'missingNamespace', 'nope')).toBe('nope')
  })
})

describe('without Intl.PluralRules', () => {
  it('still picks one and other (a runtime that lacks it must not crash)', () => {
    const original = Intl.PluralRules
    Object.defineProperty(Intl, 'PluralRules', { value: undefined, configurable: true, writable: true })
    try {
      expect(translateFrom(source, 'hi', 't', 'days', { count: 1 })).toBe('1 day')
      expect(translateFrom(source, 'kn', 't', 'days', { count: 3 })).toBe('3 days')
    } finally {
      Object.defineProperty(Intl, 'PluralRules', { value: original, configurable: true, writable: true })
    }
  })
})

describe('translate (real locales)', () => {
  it('returns the Kannada string for an existing key', () => {
    const key = Object.keys(EN.common).find(
      (k) =>
        typeof EN.common[k as keyof typeof EN.common] === 'string' &&
        typeof (LOCALES.kn.common as Record<string, unknown>)[k] === 'string',
    )
    expect(key).toBeDefined()
    expect(translate('kn', 'common', key!)).toBe((LOCALES.kn.common as Record<string, string>)[key!])
    expect(translate('kn', 'common', key!)).not.toBe(EN.common[key as keyof typeof EN.common])
  })

  it('returns the Telugu string for an existing key, and English where Telugu has none', () => {
    expect(translateFrom(source, 'te', 't', 'greeting', { name: 'Priya' })).toBe('నమస్తే Priya')
    expect(translateFrom(source, 'te', 't', 'onlyEnglish')).toBe('Only English')
    const key = Object.keys(EN.common).find(
      (k) =>
        typeof EN.common[k as keyof typeof EN.common] === 'string' &&
        typeof (LOCALES.te.common as Record<string, unknown>)[k] === 'string',
    )
    expect(key).toBeDefined()
    expect(translate('te', 'common', key!)).toBe((LOCALES.te.common as Record<string, string>)[key!])
    expect(translate('te', 'common', key!)).toMatch(/\p{Script=Telugu}/u)
  })

  it('returns the key for an unknown key', () => {
    expect(translate('hi', 'common', 'no.such.key')).toBe('no.such.key')
  })
})
