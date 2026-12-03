// School resolution, invite links and the demo-sign-in rule: pure functions, no database.
import { describe, expect, it } from 'vitest'
import { inviteLink } from '../auth/invites'
import { requestedSubdomain } from '../auth/school-context'
import { demoSignInsAllowed, SeedRefusedError } from '../db/seed/demo'

const subdomainMode = {
  schoolBaseDomain: 'schoolos.in',
  devSchoolOverride: false,
  schoolResolution: 'subdomain' as const,
  defaultSchool: undefined,
}

describe('requestedSubdomain', () => {
  it('reads <school>.<base domain>; the base, reserved names and other hosts are the root address', () => {
    expect(requestedSubdomain('aarambh.schoolos.in', undefined, subdomainMode)).toBe('aarambh')
    expect(requestedSubdomain('AARAMBH.schoolos.in:443', undefined, subdomainMode)).toBe('aarambh')
    expect(requestedSubdomain('schoolos.in', undefined, subdomainMode)).toBeUndefined()
    expect(requestedSubdomain('www.schoolos.in', undefined, subdomainMode)).toBeUndefined()
    expect(requestedSubdomain('a.b.schoolos.in', undefined, subdomainMode)).toBeUndefined()
    expect(requestedSubdomain('aarambh.evil.in', undefined, subdomainMode)).toBeUndefined()
  })

  it('reads <school>.staging.zocampus.in with SCHOOL_BASE_DOMAIN=staging.zocampus.in (staging)', () => {
    const staging = { ...subdomainMode, schoolBaseDomain: 'staging.zocampus.in' }
    expect(requestedSubdomain('aarambh.staging.zocampus.in', undefined, staging)).toBe('aarambh')
    expect(requestedSubdomain('pilot-one.staging.zocampus.in', undefined, staging)).toBe('pilot-one')
    expect(requestedSubdomain('Pilot-One.Staging.ZoCampus.in:443', undefined, staging)).toBe('pilot-one')
    // The root address: the parent's school picker and the platform console (/platform).
    expect(requestedSubdomain('staging.zocampus.in', undefined, staging)).toBeUndefined()
    // The old *.cloudfront.net name keeps working, as a root address.
    expect(requestedSubdomain('d8zot4p44kvdn.cloudfront.net', undefined, staging)).toBeUndefined()
    // Look-alikes and other names are never a school.
    for (const host of [
      'evil-staging.zocampus.in',
      'aarambhstaging.zocampus.in',
      'aarambh.staging.zocampus.in.attacker.com',
      'a.b.staging.zocampus.in',
      'aarambh.zocampus.in', // production's address, not staging's
      'www.staging.zocampus.in', // reserved
      'platform.staging.zocampus.in',
      'support.staging.zocampus.in', // reserved in shared/onboarding.ts
      '-x.staging.zocampus.in',
    ]) {
      expect(requestedSubdomain(host, undefined, staging), host).toBeUndefined()
    }
  })

  it('reads <school>.zocampus.in for production; staging.zocampus.in is reserved there, not a school', () => {
    const production = { ...subdomainMode, schoolBaseDomain: 'zocampus.in' }
    expect(requestedSubdomain('aarambh.zocampus.in', undefined, production)).toBe('aarambh')
    expect(requestedSubdomain('staging.zocampus.in', undefined, production)).toBeUndefined()
    expect(requestedSubdomain('platform.zocampus.in', undefined, production)).toBeUndefined()
    expect(requestedSubdomain('aarambh.staging.zocampus.in', undefined, production)).toBeUndefined()
  })

  it('ignores ?school= / X-School outside development', () => {
    expect(requestedSubdomain('schoolos.in', 'test-school-b', subdomainMode)).toBeUndefined()
    expect(requestedSubdomain('localhost', 'test-school-b', { ...subdomainMode, devSchoolOverride: true })).toBe(
      'test-school-b',
    )
  })

  it('serves one default school whatever the host, with SCHOOL_RESOLUTION=default', () => {
    const one = {
      ...subdomainMode,
      schoolBaseDomain: undefined,
      schoolResolution: 'default' as const,
      defaultSchool: 'aarambh',
    }
    expect(requestedSubdomain('d8zot4p44kvdn.cloudfront.net', undefined, one)).toBe('aarambh')
    expect(requestedSubdomain(undefined, 'test-school-b', one)).toBe('aarambh')
  })
})

describe('inviteLink', () => {
  const token = 'x'.repeat(43)
  it('points at the school address, the single host, or the local app, always with the token in the fragment', () => {
    expect(inviteLink({ ...subdomainMode, appBaseUrl: undefined }, [], 'aarambh', token)).toBe(
      `https://aarambh.schoolos.in/sign-in/invite#token=${token}`,
    )
    expect(
      inviteLink(
        {
          schoolBaseDomain: undefined,
          schoolResolution: 'default',
          appBaseUrl: 'https://d8zot4p44kvdn.cloudfront.net',
        },
        [],
        'aarambh',
        token,
      ),
    ).toBe(`https://d8zot4p44kvdn.cloudfront.net/sign-in/invite#token=${token}`)
    expect(
      inviteLink(
        { schoolBaseDomain: undefined, schoolResolution: 'subdomain', appBaseUrl: undefined },
        ['http://localhost:5199'],
        'aarambh',
        token,
      ),
    ).toBe(`http://localhost:5199/sign-in/invite?school=aarambh#token=${token}`)
    expect(
      inviteLink(
        {
          schoolBaseDomain: 'staging.zocampus.in',
          schoolResolution: 'subdomain',
          appBaseUrl: 'https://staging.zocampus.in',
        },
        ['https://staging.zocampus.in', 'https://*.staging.zocampus.in'],
        'aarambh',
        token,
      ),
    ).toBe(`https://aarambh.staging.zocampus.in/sign-in/invite#token=${token}`)
    // A wildcard entry is never used as a link's origin.
    expect(
      inviteLink(
        { schoolBaseDomain: undefined, schoolResolution: 'subdomain', appBaseUrl: undefined },
        ['https://*.staging.zocampus.in', 'http://localhost:5199'],
        'aarambh',
        token,
      ),
    ).toBe(`http://localhost:5199/sign-in/invite?school=aarambh#token=${token}`)
  })
})

describe('demoSignInsAllowed', () => {
  const pw = 'demo-password-123'
  it('locally and on staging; never in production, where a password set by mistake stops the seed', () => {
    expect(demoSignInsAllowed({ nodeEnv: 'development', appEnv: undefined, onRds: false, password: pw })).toBe(true)
    expect(demoSignInsAllowed({ nodeEnv: 'production', appEnv: 'staging', onRds: true, password: pw })).toBe(true)
    expect(demoSignInsAllowed({ nodeEnv: 'development', appEnv: undefined, onRds: true, password: pw })).toBe(false)
    expect(demoSignInsAllowed({ nodeEnv: 'production', appEnv: undefined, onRds: true, password: pw })).toBe(false)
    expect(demoSignInsAllowed({ nodeEnv: 'production', appEnv: 'staging', onRds: true, password: undefined })).toBe(
      false,
    )
    expect(() =>
      demoSignInsAllowed({ nodeEnv: 'production', appEnv: 'production', onRds: true, password: pw }),
    ).toThrow(SeedRefusedError)
    expect(() =>
      demoSignInsAllowed({ nodeEnv: 'development', appEnv: undefined, onRds: false, password: 'short' }),
    ).toThrow(/at least 10/)
  })
})
