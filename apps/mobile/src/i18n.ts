// The app's translations: the web's dictionaries (shared/locales) and translate(), in the language chosen in prefs.
import { useCallback } from 'react'
import { translate, type Vars } from '@shared/i18n/translate'
import type { Lang, Namespace } from '@shared/locales'
import type { Script } from './theme'
import { usePrefs } from './store/prefs'

export type TFunction = (key: string, vars?: Vars) => string

/** t(key, vars) for one namespace, re-rendering when the language changes. */
export function useT(ns: Namespace): TFunction {
  const language = usePrefs((s) => s.language)
  return useCallback((key: string, vars?: Vars) => translate(language, ns, key, vars), [language, ns])
}

/** The same lookup outside React (push handlers, the API client's messages). */
export function t(ns: Namespace, key: string, vars?: Vars): string {
  return translate(usePrefs.getState().language, ns, key, vars)
}

/** Which font family a language's text needs (Text's `script`). */
export const SCRIPT_OF: Record<Lang, Script> = { en: 'latin', hi: 'devanagari', kn: 'kannada', te: 'telugu' }

export function useScript(): Script {
  return SCRIPT_OF[usePrefs((s) => s.language)]
}

/** Each language's name in itself, for the language switch. */
export const LANGUAGE_NAMES: Record<Lang, string> = { en: 'English', hi: 'हिन्दी', kn: 'ಕನ್ನಡ', te: 'తెలుగు' }
