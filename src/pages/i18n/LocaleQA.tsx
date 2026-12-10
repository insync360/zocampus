import { useEffect, useMemo, useState } from 'react'
import { formatNumber } from '@/lib/format'
import { EN, LOCALES, type Namespace } from '@/locales'
import type { Entry } from '@/locales/types'
import { PageHeader, SectionCard, StatTileLight, StatusPill } from '@/components/app'

// Locale QA (/i18n, Prompt 31): every English key must have a Hindi, a Kannada and a Telugu translation with the same
// placeholders. Also lists wording that is identical to English (brand words are fine) and, as a heuristic,
// text in the parent and staff source files that doesn't go through t().

type Target = 'hi' | 'kn' | 'te'
const TARGETS: { lang: Target; name: string }[] = [
  { lang: 'hi', name: 'Hindi' },
  { lang: 'kn', name: 'Kannada' },
  { lang: 'te', name: 'Telugu' },
]

type Problem = 'missing' | 'placeholders' | 'plural' | 'extra'
const PROBLEM_LABEL: Record<Problem, string> = {
  missing: 'Missing',
  placeholders: 'Placeholders differ',
  plural: 'Plural shape differs',
  extra: 'Not in English (stale)',
}

interface Issue {
  ns: Namespace
  key: string
  lang: Target
  problem: Problem
  en: string
  value: string
}

const forms = (e: Entry) => (typeof e === 'string' ? [e] : [e.one, e.other])
const show = (e: Entry | undefined) => (e === undefined ? '' : typeof e === 'string' ? e : `${e.one} / ${e.other}`)
const placeholders = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(',')

function audit() {
  const issues: Issue[] = []
  const same: { ns: Namespace; key: string; lang: Target; value: string }[] = []
  const namespaces = (Object.keys(EN) as Namespace[]).map((ns) => {
    const english = EN[ns] as Record<string, Entry>
    const keys = Object.keys(english)
    const missing: Record<Target, number> = { hi: 0, kn: 0, te: 0 }
    for (const { lang } of TARGETS) {
      const tr = LOCALES[lang][ns] as Record<string, Entry | undefined>
      for (const key of keys) {
        const en = english[key]
        const v = tr[key]
        if (v === undefined || forms(v).some((f) => !f.trim())) {
          issues.push({ ns, key, lang, problem: 'missing', en: show(en), value: '' })
          missing[lang] += 1
        } else if (typeof en !== typeof v) {
          issues.push({ ns, key, lang, problem: 'plural', en: show(en), value: show(v) })
        } else if (forms(en).map(placeholders).join('|') !== forms(v).map(placeholders).join('|')) {
          issues.push({ ns, key, lang, problem: 'placeholders', en: show(en), value: show(v) })
        } else if (show(v) === show(en) && /[A-Za-z]{3,}/.test(show(en))) {
          same.push({ ns, key, lang, value: show(v) })
        }
      }
      for (const key of Object.keys(tr)) {
        if (!(key in english)) issues.push({ ns, key, lang, problem: 'extra', en: '', value: show(tr[key]) })
      }
    }
    return { ns, keys: keys.length, missing }
  })
  return { issues, same, namespaces }
}

// Heuristic scan of the translated screens for literal English that bypasses t(). Lazy-loaded: only this page pulls
// the sources in. Mark an intentional literal (a brand name, a code) with `// i18n-ignore` on the same line.
const SOURCES = import.meta.glob<string>(
  [
    '/src/pages/parent/**/*.tsx',
    '/src/pages/staff/**/*.tsx',
    '/src/components/parent/*.tsx',
    '/src/components/shell/*.tsx',
    '/src/components/app/*.tsx',
    '/src/pages/PlaceholderPage.tsx',
    '/src/pages/auth/*.tsx',
    '/src/pages/help/**/*.tsx',
  ],
  { query: '?raw', import: 'default' },
)

const PATTERNS: RegExp[] = [
  /\b(?:title|label|placeholder|aria-label|description|confirmLabel|cancelLabel|alt|subtitle)="([^"]*[A-Za-z]{2,}[^"]*)"/g,
  /toast\.(?:success|info|error)\(\s*['"`]([^'"`]*[A-Za-z]{2,}[^'"`]*)['"`]/g,
  /\b(?:header|title|description|label|placeholder|allLabel|subtitle|sub|meta|confirmLabel|cancelLabel):\s*['"`]([^'"`$]*[A-Za-z]{2,}[^'"`]*)['"`]/g,
  />\s*([^<>{}\n]*[A-Za-z]{2,}[^<>{}\n]*?)\s*<\//g,
]
const PLAIN_LINE = /^\s*([A-Z][a-z]+(?:[\s,.'’!?:;–-]+[A-Za-z0-9’']+)+[.!?…]?)\s*$/

interface Hit {
  file: string
  line: number
  text: string
}

function looksLikeWording(s: string) {
  const text = s.trim()
  if (!/[A-Za-z]{2,}/.test(text)) return false
  // Single lower-case tokens are ids and class names ('sec-10a', 'text-sm'), not wording.
  if (!/\s/.test(text) && !/^[A-Z]/.test(text)) return false
  return true
}

async function scanSources(): Promise<Hit[]> {
  const hits: Hit[] = []
  const entries = await Promise.all(Object.entries(SOURCES).map(async ([file, load]) => [file, await load()] as const))
  for (const [file, source] of entries) {
    source.split('\n').forEach((raw, i) => {
      const line = raw.trim()
      if (!line || line.startsWith('//') || line.startsWith('*') || line.startsWith('/*') || line.startsWith('import ') || raw.includes('i18n-ignore')) return
      const found = new Set<string>()
      for (const re of PATTERNS) for (const m of line.matchAll(re)) if (looksLikeWording(m[1])) found.add(m[1].trim())
      const plain = PLAIN_LINE.exec(raw)
      if (plain && looksLikeWording(plain[1])) found.add(plain[1].trim())
      for (const text of found) hits.push({ file: file.replace('/src/', ''), line: i + 1, text })
    })
  }
  return hits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
}

export default function LocaleQA() {
  const { issues, same, namespaces } = useMemo(audit, [])
  const [hits, setHits] = useState<Hit[] | null>(null)

  useEffect(() => {
    let alive = true
    scanSources().then((h) => alive && setHits(h))
    return () => {
      alive = false
    }
  }, [])

  const totalKeys = namespaces.reduce((s, n) => s + n.keys, 0)
  const missing = (lang: Target) => issues.filter((i) => i.lang === lang && i.problem === 'missing').length
  const broken = issues.filter((i) => i.problem !== 'missing').length
  const hitFiles = hits ? new Set(hits.map((h) => h.file)).size : 0

  return (
    <div className="min-h-screen bg-paper2 px-7 py-7">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-6">
        <PageHeader
          title="Locale QA"
          subtitle={`English, Hindi, Kannada and Telugu for the parent and staff portals · ${formatNumber(totalKeys)} keys in ${namespaces.length} namespaces. The admin console stays in English.`}
          back={{ to: '/switch', label: 'Role switcher' }}
        />

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <StatTileLight module="rep" label="Keys" value={formatNumber(totalKeys)} sub={`${namespaces.length} namespaces`} />
          {TARGETS.map((t) => (
            <StatTileLight
              key={t.lang}
              module="rep"
              label={`Missing in ${t.name}`}
              value={formatNumber(missing(t.lang))}
              sub={missing(t.lang) === 0 ? 'Every key translated' : 'Falls back to English'}
            />
          ))}
          <StatTileLight module="rep" label="Placeholder or plural problems" value={formatNumber(broken)} sub="Wording that would print wrongly" />
        </div>

        <SectionCard title="Missing and broken keys" aside={issues.length ? `${issues.length} to fix` : undefined}>
          {issues.length === 0 ? (
            <p className="flex items-center gap-2 px-5 py-4 text-sm text-ink2">
              <StatusPill variant="good">0 missing</StatusPill>
              Every English key has a Hindi, a Kannada and a Telugu translation with the same placeholders.
            </p>
          ) : (
            <IssueTable issues={issues} />
          )}
        </SectionCard>

        <SectionCard title="By namespace">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-paper2 text-left text-xs font-semibold text-ink3">
                <tr>
                  <th className="px-5 py-2">Namespace</th>
                  <th className="px-3 py-2 text-right">Keys</th>
                  <th className="px-3 py-2 text-right">Missing in Hindi</th>
                  <th className="px-3 py-2 text-right">Missing in Kannada</th>
                  <th className="px-5 py-2 text-right">Missing in Telugu</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {namespaces.map((n) => (
                  <tr key={n.ns}>
                    <td className="px-5 py-2 font-semibold text-ink">{n.ns}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{n.keys}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{n.missing.hi ? <StatusPill variant="bad">{String(n.missing.hi)}</StatusPill> : '0'}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{n.missing.kn ? <StatusPill variant="bad">{String(n.missing.kn)}</StatusPill> : '0'}</td>
                    <td className="px-5 py-2 text-right tabular-nums">{n.missing.te ? <StatusPill variant="bad">{String(n.missing.te)}</StatusPill> : '0'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>

        <SectionCard
          title="Text in the source that doesn't use t()"
          aside={hits === null ? 'Scanning…' : `${hits.length} in ${hitFiles} files · heuristic`}
        >
          {hits === null ? (
            <p className="px-5 py-4 text-sm text-ink3">Reading the parent, staff and shared component sources…</p>
          ) : hits.length === 0 ? (
            <p className="flex items-center gap-2 px-5 py-4 text-sm text-ink2">
              <StatusPill variant="good">0 found</StatusPill>
              No literal wording found in the parent and staff screens.
            </p>
          ) : (
            <div className="max-h-[420px] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-paper2 text-left text-xs font-semibold text-ink3">
                  <tr>
                    <th className="px-5 py-2">File</th>
                    <th className="px-5 py-2">Text</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {hits.map((h) => (
                    <tr key={`${h.file}:${h.line}:${h.text}`}>
                      <td className="px-5 py-1.5 font-mono text-xs whitespace-nowrap text-ink3">
                        {h.file}:{h.line}
                      </td>
                      <td className="px-5 py-1.5 text-ink2">{h.text}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>

        <SectionCard title="Same as English" aside={`${same.length} · usually brand words and codes`}>
          {same.length === 0 ? (
            <p className="px-5 py-4 text-sm text-ink3">Every translation differs from the English wording.</p>
          ) : (
            <ul className="flex flex-wrap gap-2 px-5 py-4">
              {same.map((s) => (
                <li key={`${s.ns}.${s.key}.${s.lang}`} className="rounded-control border border-line bg-paper2 px-2 py-1 text-xs text-ink2">
                  <span className="font-mono text-ink3">
                    {s.lang} · {s.ns}.{s.key}
                  </span>{' '}
                  {s.value}
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
    </div>
  )
}

function IssueTable({ issues }: { issues: Issue[] }) {
  return (
    <div className="max-h-[480px] overflow-auto">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-paper2 text-left text-xs font-semibold text-ink3">
          <tr>
            <th className="px-5 py-2">Key</th>
            <th className="px-3 py-2">Language</th>
            <th className="px-3 py-2">Problem</th>
            <th className="px-3 py-2">English</th>
            <th className="px-5 py-2">Translation</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {issues.map((i) => (
            <tr key={`${i.ns}.${i.key}.${i.lang}.${i.problem}`}>
              <td className="px-5 py-1.5 font-mono text-xs text-ink">
                {i.ns}.{i.key}
              </td>
              <td className="px-3 py-1.5 text-ink2">{i.lang}</td>
              <td className="px-3 py-1.5">
                <StatusPill variant={i.problem === 'extra' ? 'warn' : 'bad'}>{PROBLEM_LABEL[i.problem]}</StatusPill>
              </td>
              <td className="px-3 py-1.5 text-ink2">{i.en}</td>
              <td className="px-5 py-1.5 text-ink2" lang={i.lang}>
                {i.value}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
