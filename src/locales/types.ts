/** One-or-many wording, chosen with Intl.PluralRules from the `count` variable. */
export interface Plural {
  one: string
  other: string
}

export type Entry = string | Plural

/** An English namespace: flat keys ("home.title") → wording. `{name}` placeholders are filled by t(key, vars). */
export type Dict = Record<string, Entry>

/** Hindi and Kannada: the same keys as English. A key may be missing until translated; /i18n lists what is missing. */
export type Translation<T extends Dict> = { [K in keyof T]?: T[K] extends string ? string : Plural }
