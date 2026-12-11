// Migration 0049 (Telugu): the SQL that backfills every school's templates carries exactly the Telugu text new
// schools get from shared/message-templates.ts, and every language CHECK that listed ('en', 'hi', 'kn') is widened.
// No database: the file is read as text (integration/telugu-migration.test.ts runs it against Postgres).
import { describe, expect, it } from 'vitest'
import { DEFAULT_MESSAGE_TEMPLATES } from '@shared/message-templates'
import { readMigrationFiles } from '../db/migration-files'

const files = readMigrationFiles()
const telugu = files.find((f) => f.filename === '0049_telugu.sql')!

/** The ('key', 'en', 'te') rows of the backfill's VALUES list. */
function backfill(sql: string): Map<string, { en: string; te: string }> {
  const section = sql.slice(sql.indexOf('UPDATE message_templates'))
  const text = `'((?:[^']|'')*)'`
  const rows = [...section.matchAll(new RegExp(String.raw`\('(tpl-[a-z-]+)',\s*${text},\s*${text}\)`, 'g'))]
  const unquote = (s: string) => s.replace(/''/g, "'")
  return new Map(rows.map((m) => [m[1]!, { en: unquote(m[2]!), te: unquote(m[3]!) }]))
}

describe('0049_telugu', () => {
  it('exists', () => {
    expect(telugu).toBeDefined()
  })

  it('backfills each default template with the same Telugu body new schools get', () => {
    const rows = backfill(telugu.sql)
    expect([...rows.keys()].sort()).toEqual(DEFAULT_MESSAGE_TEMPLATES.map((t) => t.id).sort())
    for (const t of DEFAULT_MESSAGE_TEMPLATES) expect(rows.get(t.id)?.te, t.id).toBe(t.bodies.te)
  })

  it('matches each template on the stock English new schools get, so a changed template gets no Telugu', () => {
    const rows = backfill(telugu.sql)
    for (const t of DEFAULT_MESSAGE_TEMPLATES) expect(rows.get(t.id)?.en, t.id).toBe(t.bodies.en)
    expect(telugu.sql).toMatch(/AND m\.bodies->>'en' = t\.en AND/)
  })

  it('only fills a template that has no Telugu yet (a school’s own Telugu is kept)', () => {
    expect(telugu.sql).toMatch(/WHERE m\.key = t\.key AND .* AND NOT \(m\.bodies \? 'te'\);/)
  })

  it('widens every language CHECK that an earlier migration wrote as en, hi, kn', () => {
    const earlier = files.filter((f) => f.filename < '0049')
    const lists = earlier.flatMap((f) =>
      [
        ...f.sql.matchAll(/(\w+)\s+(?:text\s+NOT NULL(?: DEFAULT 'en')?\s+)?CHECK \((\w+) IN \('en', 'hi', 'kn'\)\)/g),
      ].map((m) => m[2]!),
    )
    // notifications.language, platform_message_templates.language, admission_visits.consent_lang
    expect(lists.sort()).toEqual(['consent_lang', 'language', 'language'])
    for (const constraint of [
      'schools_languages_check',
      'notifications_language_check',
      'platform_message_templates_language_check',
      'admission_visits_consent_lang_check',
    ]) {
      expect(telugu.sql).toContain(`DROP CONSTRAINT ${constraint};`)
      expect(telugu.sql).toContain(`ADD CONSTRAINT ${constraint}`)
    }
    expect(telugu.sql).toContain("ARRAY['en', 'hi', 'kn', 'te']::text[]")
    expect(telugu.sql.match(/IN \('en', 'hi', 'kn', 'te'\)/g)).toHaveLength(3)
  })

  it('gives the platform templates their Telugu rows, the code naming zocampus_otp like the other languages', () => {
    for (const key of ['otp', 'absent_alert', 'circular', 'fee_reminder']) {
      expect(telugu.sql).toContain(`(gen_random_uuid(), '${key}', 'te',`)
    }
    expect(telugu.sql).toMatch(/'otp', 'te', '\{code\}[^']*', '\{code\}',\s*'zocampus_otp', 'te'\)/)
  })
})
