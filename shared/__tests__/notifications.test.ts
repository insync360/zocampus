import { describe, expect, it } from 'vitest'
import {
  absentAlertLink,
  isAppPath,
  isPushEndpoint,
  NOTIFICATION_KEYS,
  P256DH_PATTERN,
  PUSH_AUTH_PATTERN,
  PUSH_LANGUAGES,
  PUSH_TEXT,
  pushLanguageOf,
  renderPush,
} from '../notifications'

describe('app paths', () => {
  it('accepts paths inside the app only', () => {
    expect(isAppPath('/parent/attendance?child=x')).toBe(true)
    expect(isAppPath('/')).toBe(true)
    for (const bad of [
      '',
      'parent',
      '//evil.example',
      '/\\evil.example',
      'https://evil.example',
      '/javascript:alert(1)',
      '/a\nb',
      `/${'a'.repeat(600)}`,
    ]) {
      expect(isAppPath(bad), bad).toBe(false)
    }
  })

  it('links an absent alert to the child’s attendance', () => {
    expect(absentAlertLink('abc')).toBe('/parent/attendance?child=abc')
    expect(isAppPath(absentAlertLink('019d4657-0000-79ad-8e97-6931839fbec2'))).toBe(true)
  })
})

describe('push endpoints', () => {
  it('accepts the browsers’ push services over https', () => {
    for (const ok of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/abc',
      'https://wns2-pn1p.notify.windows.com/w/?token=abc',
    ]) {
      expect(isPushEndpoint(ok), ok).toBe(true)
    }
  })

  it('refuses anything the server must never be steered to', () => {
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com:8443/x',
      'https://169.254.169.254/latest/meta-data/',
      'https://localhost/x',
      'https://10.0.0.5/x',
      'https://fcm.googleapis.com.evil.example/x',
      'https://evilfcm.googleapis.com/x',
      'https://push.apple.com/x',
      // Only the services' own hosts, not any subdomain of their domains.
      'https://attacker.push.apple.com/x',
      'https://internal.push.services.mozilla.com/x',
      'https://evil.notify.windows.com/x',
      'https://wns2-a.b.notify.windows.com/x',
      'https://fcm.googleapis.com./x',
      'https://[::1]/x',
      'https://user:pw@fcm.googleapis.com/x',
      'not a url',
      `https://fcm.googleapis.com/${'a'.repeat(1100)}`,
    ]) {
      expect(isPushEndpoint(bad), bad).toBe(false)
    }
  })

  it('checks the browser’s key and secret shapes', () => {
    expect(P256DH_PATTERN.test('B'.repeat(87))).toBe(true)
    expect(P256DH_PATTERN.test('B'.repeat(20))).toBe(false)
    expect(P256DH_PATTERN.test(`${'B'.repeat(86)}+`)).toBe(false)
    expect(PUSH_AUTH_PATTERN.test('a'.repeat(22))).toBe(true)
    expect(PUSH_AUTH_PATTERN.test('a/b'.repeat(8))).toBe(false)
  })
})

describe('push text', () => {
  it('has every kind in every language, with the same placeholders', () => {
    for (const key of NOTIFICATION_KEYS) {
      const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
      for (const lang of PUSH_LANGUAGES) {
        expect(PUSH_TEXT[key][lang].title.length, `${key} ${lang}`).toBeGreaterThan(0)
        expect(names(PUSH_TEXT[key][lang].body)).toEqual(names(PUSH_TEXT[key].en.body))
      }
    }
  })

  it('renders the absent alert in English, Hindi and Kannada with the date in that language', () => {
    const vars = { name: 'Ananya', date: '2026-09-10' }
    expect(renderPush('notice.absent', vars, 'en')).toEqual({
      title: 'Attendance alert',
      body: 'Ananya was marked absent on 10 Sep',
    })
    const hi = renderPush('notice.absent', vars, 'hi')
    expect(hi.title).toBe('उपस्थिति सूचना')
    expect(hi.body.startsWith('Ananya को 10 ')).toBe(true)
    expect(hi.body).not.toContain('Sep')
    const kn = renderPush('notice.absent', vars, 'kn')
    expect(kn.body.endsWith(': Ananya')).toBe(true)
    // English digits in every language.
    expect(kn.body).toMatch(/^10 /)
    const te = renderPush('notice.absent', vars, 'te')
    expect(te.title).toBe('హాజరు హెచ్చరిక')
    expect(te.body.endsWith(': Ananya')).toBe(true)
    expect(te.body).toMatch(/^10 /)
    expect(te.body).not.toContain('Sep')
  })

  it('falls back to English for a language the app doesn’t have', () => {
    expect(pushLanguageOf('ta')).toBe('en')
    expect(pushLanguageOf(null)).toBe('en')
    expect(pushLanguageOf('kn')).toBe('kn')
    expect(pushLanguageOf('te')).toBe('te')
  })

  it('leaves an unknown placeholder as written', () => {
    expect(renderPush('notice.absent', { date: '2026-09-10' }, 'en').body).toBe('{name} was marked absent on 10 Sep')
  })
})
