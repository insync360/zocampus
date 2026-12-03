// One Play app, many schools (Prompt 38): the root address (app.<domain>) sends a returning person to the school it
// remembers, only ever to a school address under the same domain, and can always be told to forget.
import { describe, expect, it } from 'vitest'
import { isSchoolLabel, launchAction, rootDomainOf, schoolHome, schoolHostOf } from '../appHome'

const launch = (over: Partial<Parameters<typeof launchAction>[0]> = {}) =>
  launchAction({ hostname: 'app.zocampus.in', pathname: '/', search: '?source=twa', remembered: 'aarambh', fromApp: true, ...over })

describe('the root address', () => {
  it('is app.<domain>, in production and on staging', () => {
    expect(rootDomainOf('app.zocampus.in')).toBe('zocampus.in')
    expect(rootDomainOf('APP.ZoCampus.in')).toBe('zocampus.in')
    expect(rootDomainOf('app.staging.zocampus.in')).toBe('staging.zocampus.in')
  })

  it('is not a school’s address, the bare domain, localhost or an IP address', () => {
    for (const host of ['aarambh.zocampus.in', 'zocampus.in', 'localhost', '127.0.0.1', 'app.localhost', 'app', 'apple.zocampus.in', 'app..in']) {
      expect(rootDomainOf(host), host).toBeNull()
    }
  })
})

describe('a school’s address', () => {
  it('gives the school and the domain', () => {
    expect(schoolHostOf('aarambh.zocampus.in')).toEqual({ school: 'aarambh', domain: 'zocampus.in' })
    expect(schoolHostOf('aarambh.staging.zocampus.in')).toEqual({ school: 'aarambh', domain: 'staging.zocampus.in' })
  })

  it('is not the root address, www, the bare domain, localhost or an IP address', () => {
    for (const host of ['app.zocampus.in', 'www.zocampus.in', 'zocampus.in', 'localhost', '192.168.1.20', 'd111abcdef.cloudfront.net.']) {
      expect(schoolHostOf(host), host).toBeNull()
    }
  })
})

describe('a school label', () => {
  it('is a subdomain label as onboarding allows it', () => {
    for (const label of ['aarambh', 'pilot-one', 'dps2', 'a1']) expect(isSchoolLabel(label), label).toBe(true)
  })

  it('is never something that could leave the domain', () => {
    for (const label of ['', 'app', 'www', 'Aarambh', 'evil.example', 'a/b', 'a@b', '-a', 'a-', 'a b', 'evil.example#', 'x'.repeat(64), null, undefined, 7]) {
      expect(isSchoolLabel(label), String(label)).toBe(false)
    }
  })
})

describe('opening the app', () => {
  it('goes on to the remembered school, saying it came from the app', () => {
    expect(launch()).toEqual({ kind: 'open', to: 'https://aarambh.zocampus.in/?source=twa' })
    expect(launch({ pathname: '/sign-in' })).toEqual({ kind: 'open', to: 'https://aarambh.zocampus.in/?source=twa' })
    expect(launch({ hostname: 'app.staging.zocampus.in' })).toEqual({ kind: 'open', to: 'https://aarambh.staging.zocampus.in/?source=twa' })
  })

  it('never moves on in a browser: the root address stays the school picker there', () => {
    expect(launch({ fromApp: false, search: '' })).toEqual({ kind: 'stay' })
    expect(launch({ fromApp: false, search: '?forget=1' })).toEqual({ kind: 'forget' })
  })

  it('stays at the root sign-in when nothing is remembered', () => {
    expect(launch({ remembered: null })).toEqual({ kind: 'stay' })
  })

  it('forgets when asked, whatever is remembered', () => {
    expect(launch({ search: '?forget=1&source=twa' })).toEqual({ kind: 'forget' })
    expect(launch({ search: '?forget=1', remembered: null })).toEqual({ kind: 'forget' })
  })

  it('only moves on from the front door: the platform console and invite links stay put', () => {
    for (const pathname of ['/platform', '/platform/sign-in', '/accept-invite', '/status', '/parent']) {
      expect(launch({ pathname }), pathname).toEqual({ kind: 'stay' })
    }
  })

  it('never redirects from a school’s own address or from localhost', () => {
    expect(launch({ hostname: 'aarambh.zocampus.in' })).toEqual({ kind: 'stay' })
    expect(launch({ hostname: 'localhost' })).toEqual({ kind: 'stay' })
  })

  it('ignores a remembered value that is not a school label (a tampered store can’t send anyone elsewhere)', () => {
    for (const remembered of ['evil.example', 'evil.example/', 'https://evil.example', 'a.b', 'app', '../x', 'x@evil.example', '']) {
      expect(launch({ remembered }), remembered).toEqual({ kind: 'stay' })
    }
  })
})

describe('a school’s home address', () => {
  it('is built from the label and the domain only', () => {
    expect(schoolHome('aarambh', 'zocampus.in')).toBe('https://aarambh.zocampus.in/')
    expect(schoolHome('aarambh', 'zocampus.in', '/sign-in', true)).toBe('https://aarambh.zocampus.in/sign-in?source=twa')
  })

  it('refuses anything that is not a label', () => {
    expect(() => schoolHome('evil.example/', 'zocampus.in')).toThrow()
    expect(() => schoolHome('app', 'zocampus.in')).toThrow()
  })
})
