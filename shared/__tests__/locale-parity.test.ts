// The /i18n page's main check, run in CI: every English key has a Hindi, a Kannada and a Telugu translation with the
// same placeholders and the same plural shape, and none has keys English doesn't. (The page also lists wording left
// identical to English, which is sometimes right, so that stays a manual review.)
import { describe, expect, it } from 'vitest'
import { EN, LOCALES, type Namespace } from '../locales'
import type { Entry } from '../locales/types'

const forms = (e: Entry) => (typeof e === 'string' ? [e] : [e.one, e.other])
const placeholders = (e: Entry) =>
  forms(e)
    .map((s) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(','))
    .join('|')

describe('locale parity', () => {
  for (const lang of ['hi', 'kn', 'te'] as const) {
    it(`${lang} has every English key, with the same placeholders`, () => {
      const problems: string[] = []
      for (const ns of Object.keys(EN) as Namespace[]) {
        const english = EN[ns] as Record<string, Entry>
        const tr = LOCALES[lang][ns] as Record<string, Entry | undefined>
        for (const [key, en] of Object.entries(english)) {
          const v = tr[key]
          if (v === undefined || forms(v).some((f) => !f.trim())) problems.push(`${ns}.${key}: missing`)
          else if (typeof v !== typeof en) problems.push(`${ns}.${key}: plural shape differs`)
          else if (placeholders(v) !== placeholders(en)) problems.push(`${ns}.${key}: placeholders differ`)
        }
        for (const key of Object.keys(tr)) if (!(key in english)) problems.push(`${ns}.${key}: not in English`)
      }
      expect(problems).toEqual([])
    })
  }
})
