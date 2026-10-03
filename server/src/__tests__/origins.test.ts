// APP_ORIGINS matching (http/origins.ts): exact origins, and https://*.<domain> as exactly one school subdomain.
import { describe, expect, it } from 'vitest'
import { firstExactOrigin, isExactOrigin, isWildcardOrigin, originMatcher } from '../http/origins'

const STAGING = ['https://staging.zocampus.in', 'https://*.staging.zocampus.in', 'https://d8zot4p44kvdn.cloudfront.net']

describe('originMatcher (staging on zocampus.in)', () => {
  const allowed = originMatcher(STAGING)

  it('allows the app, every school subdomain and the old cloudfront.net name', () => {
    for (const origin of [
      'https://staging.zocampus.in',
      'https://aarambh.staging.zocampus.in',
      'https://pilot-one.staging.zocampus.in',
      'https://a.staging.zocampus.in',
      'https://d8zot4p44kvdn.cloudfront.net',
    ]) {
      expect(allowed(origin), origin).toBe(true)
    }
  })

  it('refuses look-alikes, other schemes, ports, nested names and other hosts', () => {
    for (const origin of [
      'https://evil-staging.zocampus.in', // no dot before the domain
      'https://evilstaging.zocampus.in',
      'https://staging.zocampus.in.attacker.com', // the domain is not the suffix
      'https://evil-staging.zocampus.in.attacker.com',
      'https://aarambh.staging.zocampus.in.attacker.com',
      'https://aarambh.staging.zocampus.in.', // trailing dot
      'http://aarambh.staging.zocampus.in', // not https
      'http://staging.zocampus.in',
      'https://aarambh.staging.zocampus.in:8443', // a port
      'https://a.b.staging.zocampus.in', // two labels: the certificate covers one
      'https://.staging.zocampus.in', // empty label
      'https://-aarambh.staging.zocampus.in', // not a DNS label
      'https://aarambh-.staging.zocampus.in',
      'https://AARAMBH.staging.zocampus.in', // browsers send lowercase hosts
      'https://user@aarambh.staging.zocampus.in',
      'https://aarambh.staging.zocampus.in/path',
      'https://zocampus.in', // the parent domain (production) is not staging
      'https://aarambh.zocampus.in',
      'https://other.cloudfront.net', // only the listed cloudfront.net name
      'https://*.staging.zocampus.in', // the pattern itself is not an origin
      'null',
      '',
    ]) {
      expect(allowed(origin), origin).toBe(false)
    }
  })

  it('matches exact entries as whole strings only', () => {
    const exact = originMatcher(['https://staging.zocampus.in'])
    expect(exact('https://staging.zocampus.in')).toBe(true)
    expect(exact('https://aarambh.staging.zocampus.in')).toBe(false)
    expect(exact('https://staging.zocampus.in:443')).toBe(false)
  })

  it('allows nothing with an empty list', () => {
    expect(originMatcher([])('https://staging.zocampus.in')).toBe(false)
  })
})

describe('APP_ORIGINS entries', () => {
  it('accepts exact origins and https wildcards over a real domain', () => {
    expect(isExactOrigin('https://staging.zocampus.in')).toBe(true)
    expect(isExactOrigin('http://localhost:5173')).toBe(true)
    expect(isWildcardOrigin('https://*.staging.zocampus.in')).toBe(true)
    expect(isWildcardOrigin('https://*.zocampus.in')).toBe(true)
  })

  it('refuses wildcards that are too broad, not https, or carry a port or path', () => {
    for (const value of [
      'https://*.in', // a whole top-level domain
      'http://*.staging.zocampus.in',
      'https://*.staging.zocampus.in:443',
      'https://*.staging.zocampus.in/',
      'https://*staging.zocampus.in', // no dot after the *
      'https://a*.staging.zocampus.in',
      'https://*.*.zocampus.in',
      '*.staging.zocampus.in',
      'https://*',
      'https://*.cloudfront.net', // other people's distributions
      'https://*.s3.amazonaws.com',
      'https://*.co.in',
    ]) {
      expect(isWildcardOrigin(value), value).toBe(false)
    }
    expect(isExactOrigin('https://*.staging.zocampus.in')).toBe(false)
  })

  it('takes the first exact entry for links, skipping wildcards', () => {
    expect(firstExactOrigin(['https://*.staging.zocampus.in', 'https://staging.zocampus.in'])).toBe(
      'https://staging.zocampus.in',
    )
    expect(firstExactOrigin(['https://*.staging.zocampus.in'])).toBeUndefined()
  })
})
