// Language support for the parent and staff portals (Prompt 31).
// One source of truth: the signed-in user's `language` in the session store (set from the user menu, Settings or
// Ask AI, remembered per user, defaulting to the guardian record's language). The admin console stays in English.
import { createElement, Fragment, useMemo, type ReactNode } from 'react'
import { setFormatLanguage } from '@/lib/format'
import { EN, LOCALES, type Lang, type Namespace } from '@/locales'
import type { Entry } from '@/locales/types'
import { useSession, type AppRole } from '@/store'

export type { Lang, Namespace }

export const LANGUAGES: { value: Lang; name: string; short: string; english: string }[] = [
  { value: 'en', name: 'English', short: 'EN', english: 'English' },
  { value: 'hi', name: 'हिन्दी', short: 'हि', english: 'Hindi' },
  { value: 'kn', name: 'ಕನ್ನಡ', short: 'ಕ', english: 'Kannada' },
]

export const LANGUAGE_NAME = Object.fromEntries(LANGUAGES.map((l) => [l.value, l.name])) as Record<Lang, string>

/** Admin and accountant use the console, which stays in English for now. */
export const isConsoleRole = (role: AppRole | null | undefined) => role === 'admin' || role === 'accountant'

/** The language screens render in: the user's choice, except in the console. */
export function activeLanguage(s: { currentRole: AppRole | null; language: Lang }): Lang {
  return isConsoleRole(s.currentRole) ? 'en' : s.language
}

export type Key<N extends Namespace> = Extract<keyof (typeof EN)[N], string>
export type ShellKey = Key<'shell'>
export type CommonKey = Key<'common'>
/** Values for `{name}` placeholders. Numbers print as-is: format money, counts and dates before passing them. */
export type Vars = Record<string, string | number>

const RULES: Record<Lang, Intl.PluralRules> = {
  en: new Intl.PluralRules('en-IN'),
  hi: new Intl.PluralRules('hi-IN'),
  kn: new Intl.PluralRules('kn-IN'),
}

const filled = (e: Entry | undefined): e is Entry =>
  e !== undefined && (typeof e === 'string' ? e.trim() !== '' : e.one.trim() !== '' && e.other.trim() !== '')

/** The entry in `lang`, falling back to English (and to the key itself if even English lacks it). */
function entryFor(lang: Lang, ns: Namespace, key: string): [Entry, Lang] | undefined {
  const own = (LOCALES[lang][ns] as Record<string, Entry | undefined>)[key]
  if (filled(own)) return [own, lang]
  const en = (EN[ns] as Record<string, Entry | undefined>)[key]
  return en === undefined ? undefined : [en, 'en']
}

function pick(entry: Entry, lang: Lang, count: unknown): string {
  if (typeof entry === 'string') return entry
  return RULES[lang].select(Number(count ?? 0)) === 'one' ? entry.one : entry.other
}

const interpolate = (s: string, vars?: Vars) =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s

function resolve(lang: Lang, ns: Namespace, key: string, vars?: Vars): string {
  const found = entryFor(lang, ns, key)
  if (!found) return key
  return interpolate(pick(found[0], found[1], vars?.count), vars)
}

/** Like resolve, but placeholders may be React nodes (a bold name, a link) instead of text. */
function resolveRich(lang: Lang, ns: Namespace, key: string, vars: Record<string, ReactNode>): ReactNode {
  const scalars: Vars = {}
  for (const [k, v] of Object.entries(vars)) if (typeof v === 'string' || typeof v === 'number') scalars[k] = v
  return resolve(lang, ns, key, scalars)
    .split(/(\{\w+\})/g)
    .filter(Boolean)
    .map((part, i) => {
      const name = /^\{(\w+)\}$/.exec(part)?.[1]
      return createElement(Fragment, { key: i }, name !== undefined && name in vars ? vars[name] : part)
    })
}

export interface TFunction<N extends Namespace> {
  /** t('home.title'), t('home.greeting', { name }), t('students', { count }) for plural entries. */
  (key: Key<N>, vars?: Vars): string
  /** t.rich('fees.dueOn', { amount: <b>₹20,000</b> }) → nodes, for wording with styled parts. */
  rich: (key: Key<N>, vars: Record<string, ReactNode>) => ReactNode
  /** The language this function translates into. */
  lang: Lang
}

export function makeT<N extends Namespace>(ns: N, lang: Lang): TFunction<N> {
  const t = ((key: Key<N>, vars?: Vars) => resolve(lang, ns, key, vars)) as TFunction<N>
  t.rich = (key, vars) => resolveRich(lang, ns, key, vars)
  t.lang = lang
  return t
}

/** The active language; re-renders when it changes. */
export function useLang(): Lang {
  return useSession((s) => activeLanguage(s))
}

/** Translator for one namespace. Use two hooks for two namespaces: const t = useT('parentCore'); const c = useT('common'). */
export function useT<N extends Namespace>(ns: N): TFunction<N> {
  const lang = useLang()
  return useMemo(() => makeT(ns, lang), [ns, lang])
}

/** Outside components (helpers, event handlers that run after a language switch): reads the language at call time. */
export function translate<N extends Namespace>(ns: N, key: Key<N>, vars?: Vars, lang: Lang = activeLanguage(useSession.getState())): string {
  return resolve(lang, ns, key, vars)
}

// Month and day names in src/lib/format.ts and <html lang> follow the active language. Subscribed at import,
// before any component, so formatting is already switched when screens re-render.
function sync() {
  const lang = activeLanguage(useSession.getState())
  setFormatLanguage(lang)
  document.documentElement.lang = lang === 'en' ? 'en-IN' : lang
}
sync()
useSession.subscribe(sync)
