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
