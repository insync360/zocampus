// The translate function, shared by the web app and the native app. Pure: no React, no DOM, no store. The caller
// passes the language; reading "the active language" stays with each app.
import { EN, LOCALES, type Lang, type Namespace } from '../locales'
import type { Entry } from '../locales/types'

/** Values for `{name}` placeholders. Numbers print as-is: format money, counts and dates before passing them. */
export type Vars = Record<string, string | number>

/** What translate reads: the English source and each language's (possibly partial) namespaces. */
export interface TranslationSource {
  en: Record<string, Record<string, Entry | undefined>>
  locales: Record<Lang, Record<string, Record<string, Entry | undefined>>>
}

const LOCALE_TAG: Record<Lang, string> = { en: 'en-IN', hi: 'hi-IN', kn: 'kn-IN', te: 'te-IN' }

// Built on first use, not at import: a runtime without Intl.PluralRules (Hermes on some phones) must still be able to
// load this module. Without it, plurals follow English's rule: exactly 1 is "one", everything else "other".
const rules: Partial<Record<Lang, Intl.PluralRules>> = {}

function pluralCategory(lang: Lang, n: number): 'one' | 'other' {
  if (typeof Intl === 'undefined' || !Intl.PluralRules) return n === 1 ? 'one' : 'other'
  const rule = (rules[lang] ??= new Intl.PluralRules(LOCALE_TAG[lang]))
  return rule.select(n) === 'one' ? 'one' : 'other'
}

const filled = (e: Entry | undefined): e is Entry =>
  e !== undefined && (typeof e === 'string' ? e.trim() !== '' : e.one.trim() !== '' && e.other.trim() !== '')

/** The entry in `lang`, falling back to English (and to undefined if even English lacks it). */
function entryFor(source: TranslationSource, lang: Lang, ns: string, key: string): [Entry, Lang] | undefined {
  const own = source.locales[lang][ns]?.[key]
  if (filled(own)) return [own, lang]
  const en = source.en[ns]?.[key]
  return en === undefined ? undefined : [en, 'en']
}

function pick(entry: Entry, lang: Lang, count: unknown): string {
  if (typeof entry === 'string') return entry
  return pluralCategory(lang, Number(count ?? 0)) === 'one' ? entry.one : entry.other
}

const interpolate = (s: string, vars?: Vars) =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s

/**
 * Like `translate`, but over any source (tests give it small dictionaries). Falls back to English when the language's
 * key is missing or blank, picks a plural from `vars.count`, fills `{name}`, and returns the key itself when even
 * English lacks it.
 */
export function translateFrom(source: TranslationSource, lang: Lang, ns: string, key: string, vars?: Vars): string {
  const found = entryFor(source, lang, ns, key)
  if (!found) return key
  return interpolate(pick(found[0], found[1], vars?.count), vars)
}

const REAL: TranslationSource = { en: EN, locales: LOCALES }

/** The wording for `key` in `ns`, in `lang`, from the app's real translations. */
export function translate(lang: Lang, ns: Namespace, key: string, vars?: Vars): string {
  return translateFrom(REAL, lang, ns, key, vars)
}
