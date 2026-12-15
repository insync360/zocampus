// www.zocampus.in (docs/superpowers/specs/2026-12-03-landing-page-design.md): the school-address box, the WhatsApp
// links, and that the page carries no tracking, no invented proof and nothing that leaves zocampus.in uninvited.
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { RESERVED_SUBDOMAINS, subdomainProblem } from '../../../shared/onboarding'
// @ts-expect-error: plain JavaScript module served as is
import { addressProblem, labelFrom, RESERVED, schoolUrl } from '../../../apps/website/site.js'

const SITE = resolve(fileURLToPath(new URL('../../../apps/website', import.meta.url)))
const html = readFileSync(join(SITE, 'index.html'), 'utf8')

describe('Sign in to your school', () => {
  it('goes to the school’s own address, however it was typed', () => {
    for (const typed of [
      'parul',
      ' Parul ',
      'parul.zocampus.in',
      'https://parul.zocampus.in/',
      'PARUL.ZOCAMPUS.IN/sign-in',
    ]) {
      expect(schoolUrl(typed), typed).toBe('https://parul.zocampus.in/')
    }
    expect(schoolUrl('parul-training')).toBe('https://parul-training.zocampus.in/')
  })

  it('refuses what is not a school address, and never builds a link elsewhere', () => {
    for (const typed of [
      '',
      'ab',
      'www',
      'app',
      'platform',
      'evil.com',
      'parul.evil.com',
      'a b',
      '-parul',
      'pa--rul',
      'javascript:alert(1)',
      'parul.zocampus.in.evil.com',
    ]) {
      expect(schoolUrl(typed), typed).toBeNull()
      expect(addressProblem(typed), typed).toMatch(/\S/)
    }
  })

  it('agrees with the app’s own rule for every school address', () => {
    for (const name of [
      ...RESERVED_SUBDOMAINS,
      'parul',
      'st-marys',
      'a1',
      'abc',
      'x'.repeat(40),
      'x'.repeat(41),
      'good-school-2',
    ]) {
      const appAllows = subdomainProblem(name) === null
      expect([name, addressProblem(name) === null], name).toEqual([name, appAllows])
    }
    expect(labelFrom('Parul.ZoCampus.in')).toBe('parul')
    // A training sandbox is the school's address plus -training, by the same rule.
    for (const name of ['parul', 'ab', 'www', 'x'.repeat(40), 'x'.repeat(41)]) {
      expect(addressProblem(`${name}-training`) === null, name).toBe(subdomainProblem(name) === null)
    }
  })

  it('refuses exactly the names the app reserves', () => {
    expect([...RESERVED].sort()).toEqual([...RESERVED_SUBDOMAINS].sort())
  })
})

describe('the page', () => {
  it('sends every WhatsApp button to the company number with a ready message', () => {
    const links = [...html.matchAll(/href="(https:\/\/wa\.me\/[^"]+)"/g)].map((m) => m[1]!)
    expect(links.length).toBeGreaterThanOrEqual(2)
    for (const link of links) {
      const url = new URL(link.replace(/&amp;/g, '&'))
      expect(url.pathname).toBe('/919494548054')
      expect(url.searchParams.get('text')).toMatch(/ZoCampus/)
    }
  })

  it('loads nothing from another site: no trackers, fonts or scripts from elsewhere', () => {
    const external = [...html.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)].map((m) => m[1]!)
    expect(
      external.filter((u) => !/^https:\/\/(wa\.me|www\.zocampus\.in|app\.zocampus\.in|zocampus\.in)\//.test(u)),
    ).toEqual([])
    expect(html).not.toMatch(/googletagmanager|google-analytics|gtag\(|fbq\(|clarity|hotjar/i)
    expect(html).toContain("default-src 'self'")
    // The page's policy and the one CloudFront sends are the same, apart from frame-ancestors (header only).
    const header = /csp = "([^"]+)"/.exec(readFileSync(join(SITE, '../../infra/envs/website/main.tf'), 'utf8'))![1]!
    const meta = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)![1]!
    expect(header.replace("; frame-ancestors 'none'", '')).toBe(meta)
  })

  it('claims nothing that is not true yet', () => {
    expect(html).not.toMatch(/testimonial|trusted by \d|\d+\+?\s*(schools|users|students) (use|trust)|★|rating/i)
    expect(html).toContain('ZoCollab Private Limited')
    expect(html).toContain('306929358')
    expect(html).not.toMatch(/School\s*OS/)
    // Not built yet (v1.1, and colleges): shown only inside <!--soon--> blocks, each labelled "Coming soon".
    const soon = [...html.matchAll(/<!--soon-->([\s\S]*?)<!--\/soon-->/g)].map((m) => m[1]!)
    expect(soon.length).toBeGreaterThan(0)
    for (const block of soon) expect(block).toMatch(/Coming soon|COMING SOON/)
    const live = html.replace(/<!--soon-->[\s\S]*?<!--\/soon-->/g, '')
    expect(live).not.toMatch(/admission|\bbus\b|transport|library|hostel|B\.Tech|B\.Ed|degree college/i)
    // The app isn't in any store yet, and the app speaks four languages.
    expect(html).not.toMatch(/App Store|iPhone|is live on|Tamil/i)
  })

  it('every local file it names exists', () => {
    const local = [...html.matchAll(/(?:src|href|srcset)="(\/[^"#?]+)"/g)].map((m) => m[1]!.split(' ')[0]!)
    const files = new Set(readdirSync(SITE, { recursive: true }).map((f) => `/${String(f).replace(/\\/g, '/')}`))
    expect(local.filter((p) => p !== '/' && !files.has(p))).toEqual([])
  })

  it('links to the privacy policy and the data-deletion page from its footer', () => {
    const footer = /<footer[\s\S]*<\/footer>/.exec(html)![0]
    expect(footer).toContain('href="/privacy.html"')
    expect(footer).toContain('href="/delete-data.html"')
  })
})

// The legal pages (privacy.html, delete-data.html) and the home page: the same rules for every page on the site.
const PAGES = ['index.html', 'privacy.html', 'delete-data.html'] as const
const page = (name: string) => readFileSync(join(SITE, name), 'utf8')
const files = new Set(readdirSync(SITE, { recursive: true }).map((f) => `/${String(f).replace(/\\/g, '/')}`))
const header = /csp = "([^"]+)"/.exec(readFileSync(join(SITE, '../../infra/envs/website/main.tf'), 'utf8'))![1]!

describe.each(PAGES)('%s', (name) => {
  const doc = page(name)

  it('loads nothing from another site, and sends the same CSP as CloudFront', () => {
    const external = [...doc.matchAll(/(?:src|href|action)="((?:https?:)?\/\/[^"]+)"/g)].map((m) => m[1]!)
    expect(
      external.filter((u) => !/^https:\/\/(wa\.me|www\.zocampus\.in|app\.zocampus\.in|zocampus\.in)\//.test(u)),
    ).toEqual([])
    expect(doc).not.toMatch(/googletagmanager|google-analytics|gtag\(|fbq\(|clarity|hotjar/i)
    const meta = /Content-Security-Policy"\s+content="([^"]+)"/.exec(doc)![1]!
    expect(header.replace("; frame-ancestors 'none'", '')).toBe(meta)
  })

  it('has nothing the CSP would block: no inline script, style or event handler', () => {
    // script-src 'self' and style-src 'self': only files from the site itself.
    expect(doc).not.toMatch(/<style[\s>]/i)
    expect(doc).not.toMatch(/\sstyle="/i)
    expect(doc).not.toMatch(/\son[a-z]+="/i)
    expect(doc).not.toMatch(/javascript:/i)
    for (const [tag] of doc.matchAll(/<script\b[^>]*>/gi)) expect(tag).toMatch(/\ssrc="\//)
  })

  it('every local file and in-page anchor it links to exists', () => {
    const local = [...doc.matchAll(/(?:src|href|srcset)="(\/[^"#?]+)"/g)].map((m) => m[1]!.split(' ')[0]!)
    expect(local.filter((p) => p !== '/' && !files.has(p))).toEqual([])
    const anchors = [...doc.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]!)
    expect(anchors.filter((a) => !doc.includes(`id="${a}"`))).toEqual([])
  })

  it('claims nothing that is not true, and names no school', () => {
    expect(doc).not.toMatch(/testimonial|trusted by \d|\d+\+?\s*(schools|users|students) (use|trust)|★|rating/i)
    expect(doc).not.toMatch(/School\s*OS|Aarambh/)
    expect(doc).toContain('ZoCollab Private Limited')
  })

  it('links to the privacy policy and the data-deletion page from its footer', () => {
    const footer = /<footer[\s\S]*<\/footer>/.exec(doc)![0]
    expect(footer).toContain('href="/privacy.html"')
    expect(footer).toContain('href="/delete-data.html"')
  })
})

describe('the legal pages', () => {
  it('the privacy policy is marked as a draft for a lawyer, dated, and gives the grievance contact', () => {
    const doc = page('privacy.html')
    expect(doc).toContain(
      "Draft written from the system's real behaviour; needs a lawyer's review before schools go live.",
    )
    expect(doc).toContain('Last updated: 12 December 2026')
    expect(doc).toContain('href="mailto:pavan.reddy@zocollab.com"')
    expect(doc).toMatch(/Data Fiduciary/)
    expect(doc).toMatch(/Data Processor/)
    // No advertising and no tracking: said, and true (no tracker loads, checked above).
    expect(doc).toMatch(/advertising ID/)
  })

  it('the deletion page names the app and its developer near the top (Google Play requires it)', () => {
    const doc = page('delete-data.html')
    const top = doc.slice(doc.indexOf('<main'), doc.indexOf('<section'))
    expect(top).toContain('ZoCampus')
    expect(top).toContain('ZoCollab Private Limited')
    expect(doc).toContain('href="mailto:pavan.reddy@zocollab.com"')
  })
})
