// www.zocampus.in (docs/superpowers/specs/2026-12-03-landing-page-design.md): the school-address box, the WhatsApp
// links, and that the page carries no tracking, no invented proof and nothing that leaves zocampus.in uninvited.
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
const SITE = resolve(fileURLToPath(new URL('../../../apps/website', import.meta.url)))
const html = readFileSync(join(SITE, 'index.html'), 'utf8')
const PLAY = 'https://play.google.com/store/apps/details?id=in.zocampus.app'

describe('the home page', () => {
  it('sends every WhatsApp button to the company number with a ready message', () => {
    const links = [...html.matchAll(/href="(https:\/\/wa\.me\/[^"]+)"/g)].map((m) => m[1]!)
    expect(links.length).toBeGreaterThanOrEqual(2)
    for (const link of links) {
      const url = new URL(link.replace(/&amp;/g, '&'))
      expect(url.pathname).toBe('/919494548054')
      expect(url.searchParams.get('text')).toMatch(/ZoCampus/)
    }
  })

  it('links every Google Play badge to the live store listing', () => {
    const badges = [...html.matchAll(/<(a|span) class="store"[^>]*>(?:(?!<\/\1>)[\s\S])*Google Play/g)]
    expect(badges.length).toBeGreaterThanOrEqual(2)
    for (const [tag] of badges) expect(tag).toContain(`href="${PLAY}"`)
  })

  it('names www.zocampus.in as its own address, not another domain', () => {
    expect(html).toContain('<link rel="canonical" href="https://www.zocampus.in/">')
    expect(html).not.toMatch(/https:\/\/zocollab\.com/)
  })

  it('sends a school address only to that school on zocampus.in', () => {
    const js = readFileSync(join(SITE, 'assets/app.js'), 'utf8')
    expect(js).toContain('location.href = `https://${v}.zocampus.in`')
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
      external.filter(
        (u) => !/^https:\/\/(wa\.me|www\.zocampus\.in|app\.zocampus\.in|zocampus\.in|play\.google\.com)\//.test(u),
      ),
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
    // JSON-LD is data, never run, so the CSP lets it be.
    for (const [tag] of doc.matchAll(/<script\b[^>]*>/gi)) expect(tag).toMatch(/\ssrc="\/|type="application\/ld\+json"/)
  })

  it('every local file and in-page anchor it links to exists', () => {
    const local = [...doc.matchAll(/(?:src|href|srcset)="(\/[^"#?]+)"/g)].map((m) => m[1]!.split(' ')[0]!)
    expect(local.filter((p) => p !== '/' && !files.has(p))).toEqual([])
    const anchors = [...doc.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]!)
    expect(anchors.filter((a) => !doc.includes(`id="${a}"`))).toEqual([])
  })

  it('claims nothing that is not true, and names no school', () => {
    expect(doc).not.toMatch(/testimonial|trusted by \d|\d+\+?\s*(schools|users|students) (use|trust)|★|\brating/i)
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
