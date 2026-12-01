// What a model's circular may say. It may only use facts it was given (what the office typed, the draft being changed,
// the audience, the school) and dates that follow from them ("tomorrow", "Saturday"). A draft that names any other date,
// day, time, number, amount, contact or blank is refused as a whole, with a reason, so the writer asks again: taking the
// sentence out could leave a hole in a message to every family. Only a line that is nothing but a sign-off blank or a
// contact detail ("[Principal]", "Phone: …") is dropped.
//
// These are checks on facts that can be recognised, not a proof: a person reads every draft before it is sent.
import { cleanDraft, type DraftLanguage } from '@shared/circular-draft'

export interface CheckContext {
  /** Everything the facts may come from. */
  given: string
  schoolName: string
  language: DraftLanguage
  /** The school's day, "2026-12-01". */
  todayISO: string
}

export type DraftProblem = 'script' | 'blank' | 'contact' | 'date' | 'weekday' | 'number' | 'name' | 'empty'
export type Checked = { draft: { title: string; body: string } } | { problem: DraftProblem }

const MAX_TEXT = 8_000

/** Look-alike quotes, hyphens and spaces as plain ones, and Indian digits as 0–9. */
export function plain(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/[   ]/g, ' ')
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
    .replace(/[೦-೯]/g, (d) => String(d.charCodeAt(0) - 0xce6))
    .replace(/[^\S\n]+/g, ' ')
}

const SCRIPTS: Record<DraftLanguage, RegExp> = {
  en: /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u,
  hi: /[^\p{Script=Devanagari}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u,
  kn: /[^\p{Script=Kannada}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u,
}

const BLANK = /\[[^\]\n]*\]|X{3,}|_{3,}/g
/** Emails, links (bare domains too) and phone-length numbers. */
const CONTACT =
  /[\w.+-]{1,64}@[\w-]+\.\w+|(?:https?:\/\/|www\.)[^\s)]+|\b[a-z0-9-]{1,63}\.(?:com|in|org|net|edu|co|ly|app)\b[^\s)]*|\+?\d(?:[ -]?\d){6,14}/gi
const CONTACT_LINE = /^\W*(?:phone|tel|telephone|mobile|contact|call|email|e-mail|website|web)\b/i
const ONLY_A_BLANK = /^\W*(?:\[[^\]\n]*\]|X{3,}|_{3,})\W*$/

// ── Dates ────────────────────────────────────────────────────────────────────────────────────────────────────────

const MONTH_NAMES: string[][] = [
  ['january', 'jan', 'जनवरी', 'ಜನವರಿ'],
  ['february', 'feb', 'फरवरी', 'फ़रवरी', 'ಫೆಬ್ರವರಿ'],
  ['march', 'mar', 'मार्च', 'ಮಾರ್ಚ್'],
  ['april', 'apr', 'अप्रैल', 'ಏಪ್ರಿಲ್'],
  ['may', 'मई', 'ಮೇ'],
  ['june', 'jun', 'जून', 'ಜೂನ್'],
  ['july', 'jul', 'जुलाई', 'ಜುಲೈ'],
  ['august', 'aug', 'अगस्त', 'ಆಗಸ್ಟ್'],
  ['september', 'sept', 'sep', 'सितंबर', 'सितम्बर', 'ಸೆಪ್ಟೆಂಬರ್'],
  ['october', 'oct', 'अक्टूबर', 'अक्तूबर', 'ಅಕ್ಟೋಬರ್'],
  ['november', 'nov', 'नवंबर', 'नवम्बर', 'ನವೆಂಬರ್'],
  ['december', 'dec', 'दिसंबर', 'दिसम्बर', 'ಡಿಸೆಂಬರ್'],
]
const MONTH_OF = new Map(MONTH_NAMES.flatMap((names, i) => names.map((n) => [n, i + 1] as const)))
const MONTH = [...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join('|')
const END = '(?![\\p{L}\\p{M}])'
const DAY = '\\d{1,2}(?:st|nd|rd|th)?'
/** "4 December 2026", "3rd to 5th of December", "2 and 3 दिसंबर". */
const DAY_MONTH = new RegExp(
  `(?<![\\d:./])(${DAY}(?: ?(?:,|and|to|&|-|और|से|ಮತ್ತು) ?${DAY}){0,6}) (?:of )?(${MONTH})${END}\\.?(?:,? ?(\\d{4})(?!\\d))?`,
  'giu',
)
/** "December 4, 2026" */
const MONTH_DAY = new RegExp(
  `(?<![\\p{L}\\p{M}])(${MONTH})${END}\\.? (\\d{1,2})(?:st|nd|rd|th)?(?![\\d:])(?:,? ?(\\d{4})(?!\\d))?`,
  'giu',
)
/** "04-12-2026", "4/12" (day first) and "2026-12-04". */
const NUMERIC = /(?<!\d)(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}|\d{2}))(?!\d)/g
const ISO = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g

interface DayMonth {
  day: number
  month: number
  year?: number
}

/** Every date a text names, and the text without them. Ranges count every day in between. */
export function datesIn(text: string): { dates: DayMonth[]; rest: string } {
  const dates: DayMonth[] = []
  const add = (days: string, month: number, year?: string) => {
    const ns = (days.match(/\d{1,2}/g) ?? []).map(Number)
    const range = /(?:to|से|-)/i.test(days) && ns.length === 2 && ns[1]! > ns[0]! && ns[1]! <= 31
    const all = range ? Array.from({ length: ns[1]! - ns[0]! + 1 }, (_, i) => ns[0]! + i) : ns
    const y = year ? Number(year.length === 2 ? `20${year}` : year) : undefined
    for (const day of all) dates.push({ day, month, ...(y ? { year: y } : {}) })
  }
  const rest = text
    .replace(ISO, (_m, y: string, mo: string, d: string) => (add(d, Number(mo), y), ' '))
    .replace(NUMERIC, (_m, d: string, mo: string, y?: string) => (add(d, Number(mo), y), ' '))
    .replace(DAY_MONTH, (_m, d: string, mo: string, y?: string) => (add(d, MONTH_OF.get(mo.toLowerCase())!, y), ' '))
    .replace(MONTH_DAY, (_m, mo: string, d: string, y?: string) => (add(d, MONTH_OF.get(mo.toLowerCase())!, y), ' '))
  return { dates, rest }
}

const WEEKDAYS: string[][] = [
  ['sunday', 'sun', 'रविवार', 'ಭಾನುವಾರ'],
  ['monday', 'mon', 'सोमवार', 'ಸೋಮವಾರ'],
  ['tuesday', 'tue', 'मंगलवार', 'ಮಂಗಳವಾರ'],
  ['wednesday', 'wed', 'बुधवार', 'ಬುಧವಾರ'],
  ['thursday', 'thu', 'गुरुवार', 'गुरूवार', 'ಗುರುವಾರ'],
  ['friday', 'fri', 'शुक्रवार', 'ಶುಕ್ರವಾರ'],
  ['saturday', 'sat', 'शनिवार', 'ಶನಿವಾರ'],
]

function weekdaysIn(text: string, { short }: { short: boolean }): number[] {
  return WEEKDAYS.flatMap((names, i) =>
    names.filter((n) => short || n.length > 3).some((n) => new RegExp(`(?<![\\p{L}\\p{M}])${n}${END}`, 'iu').test(text))
      ? [i]
      : [],
  )
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d
}

/** The dates that follow from what was given: today, "tomorrow", "Saturday", "Thursday to Saturday", "this week". */
function impliedDates(given: string, todayISO: string): Date[] {
  const day = (n: number) => addDays(todayISO, n)
  const out = [day(0)]
  if (/\btomorrow\b|कल|ನಾಳೆ/i.test(given)) out.push(day(1))
  if (/\bday after\b|परसों|ನಾಡಿದ್ದು/i.test(given)) out.push(day(1), day(2))
  if (/\bweek\b|सप्ताह|हफ्त|ವಾರ(?![\p{L}\p{M}])/iu.test(given)) for (let n = 1; n <= 13; n++) out.push(day(n))
  const named = weekdaysIn(given, { short: true })
  const upcoming = (w: number) => {
    for (let n = 0; n <= 7; n++) if (day(n).getUTCDay() === w && (n > 0 || named.length === 1)) return n
    return 0
  }
  for (const w of named) {
    const n = upcoming(w)
    // Said on that weekday, it may mean today or a week on.
    out.push(day(n), ...(n === 0 ? [day(7)] : []))
    if (/\bnext\b|अगले|ಮುಂದಿನ/i.test(given)) out.push(day(n + 7))
  }
  if (named.length === 2 && /\bto\b|\btill\b|\buntil\b|-|से/i.test(given)) {
    const a = upcoming(named[0]!)
    const b = upcoming(named[1]!)
    for (let n = Math.min(a, b); n <= Math.max(a, b); n++) out.push(day(n))
  }
  return out
}

// ── Numbers ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Number words that are rarely anything else ("one" and "एक" are, so they aren't here). */
const WORDS: [number, string[]][] = [
  [2, ['two', 'दो']],
  [3, ['three', 'तीन']],
  [4, ['four', 'चार']],
  [5, ['five', 'पाँच', 'पांच']],
  [6, ['six', 'छह']],
  [7, ['seven', 'सात']],
  [8, ['eight', 'आठ']],
  [9, ['nine', 'नौ']],
  [10, ['ten', 'दस']],
  [11, ['eleven', 'ग्यारह']],
  [12, ['twelve', 'noon', 'midday', 'midnight', 'बारह']],
  [15, ['fifteen', 'पंद्रह']],
  [20, ['twenty', 'बीस']],
  [30, ['thirty', 'half past', 'half hour', 'half an hour', 'तीस']],
  [40, ['forty']],
  [45, ['forty-five']],
  [50, ['fifty', 'पचास']],
  [100, ['hundred', 'सौ']],
  [1000, ['thousand', 'हज़ार', 'हजार']],
]

/** Numbers in digits and words. A thousands comma joins ("5,000", "1,00,000"); a list's doesn't ("9,10 and 11"). */
export function numbersIn(text: string): Set<number> {
  const joined = text.replace(/\d{1,3}(?:,\d{2})*,\d{3}(?!\d)/g, (m) => m.replace(/,/g, ''))
  const out = new Set((joined.match(/\d+/g) ?? []).map(Number))
  for (const [n, words] of WORDS) {
    if (words.some((w) => new RegExp(`(?<![\\p{L}\\p{M}])${w}${END}`, 'iu').test(text))) out.add(n)
  }
  return out
}

/** "9:30", "9.30" and "9 30" as 9:30; the text without them. */
function timesIn(text: string): { times: string[]; rest: string } {
  const times: string[] = []
  const rest = text.replace(/(?<![\d.:])(\d{1,2})[:.](\d{2})(?![\d])/g, (_m, h: string, m: string) => {
    times.push(`${Number(h)}:${m}`)
    return ' '
  })
  return { times, rest }
}

// ── The check ────────────────────────────────────────────────────────────────────────────────────────────────────

const key = (c: string) =>
  c
    .toLowerCase()
    .replace(/[.,;:!?]+$/, '')
    .replace(/^(?:https?:\/\/)?(?:www\.)?/, '')
    .replace(/[ -]/g, '')

/** Contacts in a text, dates set aside first so "04-12-2026" isn't read as a phone number. */
const contactsIn = (text: string) => datesIn(text).rest.match(CONTACT) ?? []

export function checkDraft(raw: { title: string; body: string }, context: CheckContext): Checked {
  const title = plain(raw.title).slice(0, 400)
  const body = plain(raw.body).slice(0, MAX_TEXT)
  const name = plain(context.schoolName).trim()
  const given = plain(context.given)
  const today = new Date(`${context.todayISO}T00:00:00Z`)

  const unnamed = (text: string) => text.split(name).join(' ')
  if (SCRIPTS[context.language].test(unnamed(`${title}\n${body}`))) return { problem: 'script' }

  const knownContacts = contactsIn(given).map(key)
  const strangeContact = (line: string) => contactsIn(line).some((c) => !knownContacts.includes(key(c)))
  const strangeBlank = (line: string) => [...line.matchAll(BLANK)].some(([b]) => !given.includes(b))
  const kept = body
    .split('\n')
    .filter(
      (line) => !(ONLY_A_BLANK.test(line) && strangeBlank(line)) && !(CONTACT_LINE.test(line) && strangeContact(line)),
    )
    .join('\n')
  const all = unnamed(`${title}\n${kept}`)
  if (strangeBlank(all)) return { problem: 'blank' }
  if (all.split('\n').some(strangeContact)) return { problem: 'contact' }

  // Dates: ones the office named (day and month together), or that follow from its words.
  const givenDates = datesIn(given)
  const implied = impliedDates(given, context.todayISO)
  const said = datesIn(all)
  const thisYear = today.getUTCFullYear()
  const allowedDate = (d: DayMonth) => {
    const isImplied = implied.some(
      (i) => i.getUTCDate() === d.day && i.getUTCMonth() + 1 === d.month && (!d.year || i.getUTCFullYear() === d.year),
    )
    if (isImplied) return true
    return givenDates.dates.some((g) => {
      if (g.day !== d.day || g.month !== d.month) return false
      if (!d.year || g.year === d.year) return true
      if (g.year) return false
      // No year was given: the coming one of that date.
      const past = Date.UTC(thisYear, d.month - 1, d.day) < today.getTime()
      return d.year === (past ? thisYear + 1 : thisYear)
    })
  }
  if (!said.dates.every(allowedDate)) return { problem: 'date' }

  // Weekdays: of an allowed date, or named by the office.
  const weekdays = new Set([
    ...weekdaysIn(given, { short: true }),
    ...implied.map((d) => d.getUTCDay()),
    ...givenDates.dates.map((g) => {
      const y = g.year ?? (Date.UTC(thisYear, g.month - 1, g.day) < today.getTime() ? thisYear + 1 : thisYear)
      return new Date(Date.UTC(y, g.month - 1, g.day)).getUTCDay()
    }),
  ])
  if (weekdaysIn(all, { short: false }).some((w) => !weekdays.has(w))) return { problem: 'weekday' }

  // Times as a whole ("10:30" isn't "class 10" plus "8:30"), then every other number.
  const givenTimes = timesIn(givenDates.rest)
  const numbers = numbersIn(givenDates.rest)
  const saidTimes = timesIn(said.rest.replace(CONTACT, ' '))
  const allowedTime = (t: string) => {
    const [h, m] = t.split(':').map(Number) as [number, number]
    return (
      givenTimes.times.includes(t) ||
      (m === 0 && numbers.has(h)) ||
      (m === 30 && numbers.has(30) && numbers.has(h) && /half past/i.test(given))
    )
  }
  if (!saidTimes.times.every(allowedTime)) return { problem: 'number' }
  if ([...numbersIn(saidTimes.rest)].some((n) => !numbers.has(n))) return { problem: 'number' }

  if (!plain(`${title}\n${kept}`).includes(name)) return { problem: 'name' }
  const draft = cleanDraft({ title, body: kept })
  return draft ? { draft } : { problem: 'empty' }
}
