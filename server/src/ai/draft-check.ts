// What a model's circular may say. It may only use facts it was given (what the office typed, the draft being changed,
// the audience, the school) and dates that follow from them ("tomorrow", "Saturday"). A draft that names any other date,
// day, time, number, amount, contact or blank is refused as a whole, with a reason, so the writer asks again: taking the
// sentence out could leave a hole in a message to every family. Only a line that is nothing but a blank to fill in
// ("[Principal's name]") is dropped.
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
    .replace(/[౦-౯]/g, (d) => String(d.charCodeAt(0) - 0xc66))
    .replace(/[^\S\n]+/g, ' ')
}

const SCRIPTS: Record<DraftLanguage, RegExp> = {
  en: /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u,
  hi: /[^\p{Script=Devanagari}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u,
  kn: /[^\p{Script=Kannada}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u,
  te: /[^\p{Script=Telugu}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u,
}

const BLANK = /\[[^\]\n]*\]|X{3,}|_{3,}/g
/** Emails, links (bare domains too) and phone numbers. */
const CONTACT =
  /[\w.+-]{1,64}@[\w-]+\.\w+|(?:https?:\/\/|www\.)[^\s)।]+|\b[a-z0-9-]{1,63}\.(?:com|in|org|net|edu|co|ly|app)\b[^\s)।]*|(?:\+?91[ -]?|\b0)?\b[6-9]\d{4}[ -]?\d{5}\b|\b0?\d{2,5}-\d{6,8}\b|\b\d{7,15}\b/gi
const ONLY_A_BLANK = /^[^\p{L}\p{N}]*(?:\[[^\]\n]*\]|X{3,}|_{3,})[^\p{L}\p{N}]*$/u

// ── Dates ────────────────────────────────────────────────────────────────────────────────────────────────────────

const MONTH_NAMES: string[][] = [
  ['january', 'jan', 'जनवरी', 'ಜನವರಿ', 'జనవరి'],
  ['february', 'feb', 'फरवरी', 'फ़रवरी', 'ಫೆಬ್ರವರಿ', 'ఫిబ్రవరి'],
  ['march', 'mar', 'मार्च', 'ಮಾರ್ಚ್', 'మార్చి'],
  ['april', 'apr', 'अप्रैल', 'ಏಪ್ರಿಲ್', 'ఏప్రిల్', 'ఎప్రిల్'],
  ['may', 'मई', 'ಮೇ', 'మే'],
  ['june', 'jun', 'जून', 'ಜೂನ್', 'జూన్'],
  ['july', 'jul', 'जुलाई', 'ಜುಲೈ', 'జులై', 'జూలై'],
  ['august', 'aug', 'अगस्त', 'ಆಗಸ್ಟ್', 'ఆగస్టు', 'ఆగష్టు', 'ఆగస్ట్'],
  ['september', 'sept', 'sep', 'सितंबर', 'सितम्बर', 'ಸೆಪ್ಟೆಂಬರ್', 'సెప్టెంబర్', 'సెప్టెంబరు'],
  ['october', 'oct', 'अक्टूबर', 'अक्तूबर', 'ಅಕ್ಟೋಬರ್', 'అక్టోబర్', 'అక్టోబరు'],
  ['november', 'nov', 'नवंबर', 'नवम्बर', 'ನವೆಂಬರ್', 'నవంబర్', 'నవంబరు'],
  ['december', 'dec', 'दिसंबर', 'दिसम्बर', 'ಡಿಸೆಂಬರ್', 'డిసెంబర్', 'డిసెంబరు'],
]
const MONTH_OF = new Map(MONTH_NAMES.flatMap((names, i) => names.map((n) => [n, i + 1] as const)))
const MONTH = [...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join('|')
const END = '(?![\\p{L}\\p{M}])'
const START = '(?<![\\p{L}\\p{M}])'
// "may" is also a verb: a month only before a year, punctuation, the end or a word that can follow a date.
const MONTH_WORD = `(${MONTH})${END}(?<!${START}may(?! ?(?:\\d{4}|[,.;:!?)\\n-]|$|at|from|to|till|for|in|the|onwards|and)(?![\\p{L}])))`
const WEEKDAYS: string[][] = [
  ['sunday', 'sun', 'रविवार', 'ಭಾನುವಾರ', 'ఆదివారం'],
  ['monday', 'mon', 'सोमवार', 'ಸೋಮವಾರ', 'సోమవారం'],
  ['tuesday', 'tues', 'tue', 'मंगलवार', 'ಮಂಗಳವಾರ', 'మంగళవారం'],
  ['wednesday', 'weds', 'wed', 'बुधवार', 'ಬುಧವಾರ', 'బుధవారం'],
  ['thursday', 'thurs', 'thur', 'thu', 'गुरुवार', 'गुरूवार', 'ಗುರುವಾರ', 'గురువారం'],
  ['friday', 'fri', 'शुक्रवार', 'ಶುಕ್ರವಾರ', 'శుక్రవారం'],
  ['saturday', 'sat', 'शनिवार', 'ಶನಿವಾರ', 'శనివారం'],
]
const WEEKDAY = WEEKDAYS.flat().join('|')
const TO = '(?:to|till|until|through|upto|up to|-|से)'
const DAY = '\\d{1,2}(?:st|nd|rd|th)?'
const JOIN = `(?: ?(?:,|and|&|और|ಮತ್ತು|మరియు|${TO}) ?(?:and )?(?:(?:${WEEKDAY}),? )?)`
/** "4 December 2026", "3rd to 5th of December", "2 and Friday, 3 दिसंबर". */
const DAY_MONTH = new RegExp(
  `(?<![\\d:./])(${DAY}(?:${JOIN}${DAY}){0,6}) (?:of )?${MONTH_WORD}\\.?(?:,? ?(\\d{4})(?!\\d))?`,
  'giu',
)
const WEEKDAY_DATE = new RegExp(
  `${START}(${WEEKDAY})${END},? ?((?:${DAY} (?:of )?(?:${MONTH})|(?:${MONTH}) ${DAY})(?![\\p{L}\\p{M}\\d])(?:,? ?\\d{4})?)`,
  'giu',
)
/** "December 4, 2026", "dec 14-18" */
const MONTH_DAY = new RegExp(
  `${START}${MONTH_WORD}\\.? (${DAY}(?: ?${TO} ?${DAY})?)(?![\\d:])(?:,? ?(\\d{4})(?!\\d))?`,
  'giu',
)
/** "04-12-2026", "4/12" (day first) and "2026-12-04". */
const NUMERIC = /(?<![\d/])(\d{1,2})(?:[/.-](\d{1,2})[/.-](\d{4}|\d{2})|\/(\d{1,2}))(?![\d/])/g
const ISO = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g
/** Classes aren't days: "classes 1 to 5", "कक्षा 10". */
const CLASSES = new RegExp(
  `${START}(?:class(?:es)?|grades?|std|standards?|कक्षा(?:ओं|एँ)?|ತರಗತಿ(?:ಗಳು)?|తరగతి(?:లు)?)[ :]+\\d{1,2}(?:${JOIN}\\d{1,2}(?![\\d]|[:.]\\d| ?[ap]\\.?m|(?:st|nd|rd|th)| (?:of )?(?:${MONTH})${END})){0,12}`,
  'giu',
)

interface DayMonth {
  day: number
  month: number
  year?: number
}

const daysFrom = (a: Date, b: Date): Date[] => {
  const n = Math.round((b.getTime() - a.getTime()) / 86_400_000)
  return n > 0 && n <= 62 ? Array.from({ length: n + 1 }, (_, i) => new Date(a.getTime() + i * 86_400_000)) : [a, b]
}

/** Every date a text names, and the text without them. Ranges count every day in between. */
export function datesIn(text: string): { dates: DayMonth[]; rest: string } {
  const dates: DayMonth[] = []
  const classes: string[] = []
  const add = (days: string, month: number, year?: string) => {
    const ns = (days.match(/\d{1,2}/g) ?? []).map(Number)
    const range = new RegExp(TO, 'i').test(days) && ns.length === 2 && ns[1]! > ns[0]! && ns[1]! <= 31
    const all = range ? Array.from({ length: ns[1]! - ns[0]! + 1 }, (_, i) => ns[0]! + i) : ns
    const y = year ? Number(year.length === 2 ? `20${year}` : year) : undefined
    for (const day of all) dates.push({ day, month, ...(y ? { year: y } : {}) })
  }
  const monthOf = (m: string) => MONTH_OF.get(m.toLowerCase())!
  const rest = text
    .replace(CLASSES, (m) => (classes.push(m), ' # '))
    .replace(ISO, (_m, y: string, mo: string, d: string) => (add(d, Number(mo), y), ' @ '))
    .replace(NUMERIC, (_m, d: string, mo: string | undefined, y: string | undefined, mo2: string | undefined) => {
      add(d, Number(mo ?? mo2), y)
      return ' @ '
    })
    .replace(DAY_MONTH, (_m, d: string, mo: string, y?: string) => (add(d, monthOf(mo), y), ' @ '))
    .replace(MONTH_DAY, (_m, mo: string, d: string, y?: string) => (add(d, monthOf(mo), y), ' @ '))
  // "14 December to Friday, 18 December": the days between two dates next to each other.
  const last = dates.at(-1)
  if (dates.length === 2 && last && new RegExp(`@ *,? *${TO} *(?:(?:${WEEKDAY}),? *)?@`, 'iu').test(rest)) {
    const [a, b] = [dates[0]!, last]
    const y = a.year ?? b.year ?? 2001
    const from = new Date(Date.UTC(y, a.month - 1, a.day))
    const to = new Date(Date.UTC(b.year ?? (b.month < a.month ? y + 1 : y), b.month - 1, b.day))
    for (const d of daysFrom(from, to).slice(1, -1)) dates.push({ day: d.getUTCDate(), month: d.getUTCMonth() + 1 })
  }
  return { dates, rest: [rest, ...classes].join('\n') }
}

/** The weekdays a text names, in the order it names them. */
function weekdaysIn(text: string, { short }: { short: boolean }): number[] {
  const found = WEEKDAYS.flatMap((names, i) =>
    names
      .filter((n) => short || n.length > 5 || !/^[a-z]/.test(n))
      .flatMap((n) => {
        const m = new RegExp(`${START}${n}${END}`, 'iu').exec(text)
        return m ? [{ i, at: m.index }] : []
      }),
  )
  return [...new Set(found.sort((a, b) => a.at - b.at).map((f) => f.i))]
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d
}

const TOMORROW = /\b(?:tomorrow|tmrw|tmr|kal|naale)\b|कल(?![\p{L}\p{M}])|ನಾಳೆ|రేపు/iu
const DAY_AFTER = /\bday after\b|\bparso(?:n|m)?\b|परसों|ನಾಡಿದ್ದು|ఎల్లుండి/iu
const TODAY = /\b(?:today|aaj|ivattu)\b|आज|ಇಂದು|ಇವತ್ತು|ఈరోజు|ఈ రోజు|ఇవాళ|నేడు/iu

/** The dates that follow from what was given: today, "tomorrow", "Saturday", "Thursday to Saturday", "the 20th". */
function impliedDates(given: string, todayISO: string): Date[] {
  const day = (n: number) => addDays(todayISO, n)
  const out = [day(0)]
  if (TOMORROW.test(given)) out.push(day(1))
  if (DAY_AFTER.test(given)) out.push(day(1), day(2))
  if (/\bweek\b|सप्ताह|हफ्त|ವಾರ(?![\p{L}\p{M}])|వారం(?![\p{L}\p{M}])/iu.test(given))
    for (let n = 1; n <= 13; n++) out.push(day(n))
  // "the 20th": the next 20th.
  for (const [, d] of datesIn(given).rest.matchAll(/(?<!\d)(\d{1,2})(?:st|nd|rd|th)\b/gi)) {
    for (let n = 0; n <= 62; n++) {
      if (day(n).getUTCDate() === Number(d)) {
        out.push(day(n))
        break
      }
    }
  }
  const named = weekdaysIn(given, { short: true })
  const next = (w: number, after: number) => {
    let n = after
    while (day(n).getUTCDay() !== w) n++
    return n
  }
  for (const w of named) {
    // Said on that weekday, it may mean today or a week on.
    out.push(day(next(w, 0)), ...(next(w, 0) === 0 ? [day(7)] : []))
    if (/\bnext\b|अगले|ಮುಂದಿನ/i.test(given)) out.push(day(next(w, 0) + 7))
  }
  if (named.length === 2 && new RegExp(`${WEEKDAY_TO}`, 'iu').test(given)) {
    // The first one said, then the second after it.
    const a = next(named[0]!, 0)
    const b = next(named[1]!, a)
    // The second one's nearer date isn't meant.
    const wrong = day(next(named[1]!, 0)).getTime()
    const keep = out.filter((d) => b === next(named[1]!, 0) || d.getTime() !== wrong)
    return [...keep, ...daysFrom(day(a), day(b))]
  }
  return out
}
const WEEKDAY_TO = `(?:${WEEKDAY}) ?${TO} ?(?:${WEEKDAY})`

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
    // On the hour, the hour alone says the same.
    return m === '00' ? ` ${h} ` : ' '
  })
  return { times, rest }
}

// ── The check ────────────────────────────────────────────────────────────────────────────────────────────────────

const digits = (c: string) => c.replace(/\D/g, '')
const key = (c: string) =>
  /^[+\d -]+$/.test(c)
    ? digits(c).slice(-10)
    : c
        .toLowerCase()
        .replace(/[.,;:!?]+$/, '')
        .replace(/^(?:https?:\/\/)?(?:www\.)?/, '')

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
    .filter((line) => !(ONLY_A_BLANK.test(line) && strangeBlank(line)))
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
      // No year was given: this year's, or next year's when this year's has passed.
      const past = Date.UTC(thisYear, d.month - 1, d.day) < today.getTime()
      return d.year === thisYear || (past && d.year === thisYear + 1)
    })
  }
  if (!said.dates.every(allowedDate)) return { problem: 'date' }

  // "tomorrow" and "the day after" say a date too.
  const sayable = (n: number) => {
    const d = addDays(context.todayISO, n)
    return allowedDate({ day: d.getUTCDate(), month: d.getUTCMonth() + 1, year: d.getUTCFullYear() })
  }
  if (TOMORROW.test(all.replace(/\bday after tomorrow\b/gi, 'day after')) && !sayable(1)) return { problem: 'date' }
  if (DAY_AFTER.test(all) && !sayable(2)) return { problem: 'date' }
  // Something on another day, said to be today.
  const otherDay = (TOMORROW.test(given) || DAY_AFTER.test(given)) && !TODAY.test(given)
  if (otherDay && said.dates.some((d) => d.day === today.getUTCDate() && d.month === today.getUTCMonth() + 1)) {
    return { problem: 'date' }
  }
  // A weekday beside a date is that date's.
  for (const m of all.matchAll(WEEKDAY_DATE)) {
    const date = datesIn(m[2]!).dates[0]
    const weekday = weekdaysIn(m[1]!, { short: true })[0]
    if (!date || weekday === undefined) continue
    const years = date.year ? [date.year] : [thisYear, thisYear + 1]
    if (!years.some((y) => new Date(Date.UTC(y, date.month - 1, date.day)).getUTCDay() === weekday)) {
      return { problem: 'weekday' }
    }
  }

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
  const numbers = numbersIn(givenTimes.rest.replace(CONTACT, ' '))
  // A zero says nothing new ("5,000.00").
  numbers.add(0)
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
