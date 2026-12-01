// "Write with AI" in Communication → Compose. The contract between the API (POST /circulars/draft, server/src/ai) and
// the app, the rules a draft must meet, and the sample writer.
//
// A draft is only ever text put in the Compose form: a person reads it, changes it and sends it. Nothing here sends.
// What the writer gets is the office's own request, the school's name, today's date and the audience's label ("Class
// 10 parents"): no student, guardian or number is added to it, and the box asks the office to leave them out.
//
// The sample writer (sampleCircularDraft) is plain rules, no AI: the demo school uses it where no AI provider is
// switched on, labelled as a sample. A real school without a provider doesn't get the box at all.
import { MAX_CIRCULAR_BODY, MAX_CIRCULAR_TITLE } from './circulars'
import { formatDateLong, parseISODate } from './format'

export const DRAFT_TONES = ['standard', 'shorter', 'formal', 'friendly'] as const
export type DraftTone = (typeof DRAFT_TONES)[number]
export const DRAFT_LANGUAGES = ['en', 'hi', 'kn'] as const
export type DraftLanguage = (typeof DRAFT_LANGUAGES)[number]

/** The languages a model writes well enough to offer: gpt-oss is not reliable in Kannada. */
export function draftLanguages(model: string): DraftLanguage[] {
  return model.includes('gpt-oss') ? ['en', 'hi'] : [...DRAFT_LANGUAGES]
}

export const MIN_DRAFT_PROMPT = 3
export const MAX_DRAFT_PROMPT = 500
/** The variables a circular may carry (src/mock COMPOSE_VARIABLES); anything else in braces can't be filled in. */
export const DRAFT_VARIABLES = ['student_name', 'class', 'due_amount', 'due_date'] as const

export interface CircularDraftRequest {
  prompt: string
  tone?: DraftTone
  language?: DraftLanguage
  /** The audience as Compose shows it ("All parents"). */
  audience?: string
  /** The draft on screen, when it is being changed rather than written. */
  current?: { title: string; body: string }
}

/** ai: written by the AI provider. sample: the demo's rules. */
export type DraftSource = 'ai' | 'sample'

export interface CircularDraft {
  title: string
  body: string
  source: DraftSource
}

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`)

/**
 * A draft as the Compose form can take it: one-line title and body within the limits, and no variable that nothing
 * fills in (unknown ones lose their braces). Null when there is no title or no body.
 */
export function cleanDraft(draft: { title: string; body: string }): { title: string; body: string } | null {
  const known = new Set<string>(DRAFT_VARIABLES)
  const vars = (s: string) => s.replace(/\{(\w+)\}/g, (m, k: string) => (known.has(k) ? m : k.replace(/_/g, ' ')))
  const title = cut(vars(draft.title).replace(/\s+/g, ' ').trim(), MAX_CIRCULAR_TITLE)
  const body = cut(
    vars(draft.body)
      .replace(/\r\n?/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    MAX_CIRCULAR_BODY,
  )
  return title && body ? { title, body } : null
}

const CONTACT = /[\w.+-]+@[\w-]+\.\w+|(?:https?:\/\/|www\.)\S+|\+?\d(?:[\s-]?\d){6,}/gi
/** Blanks to fill in: "[Principal's name]", "XXXX", "____". Family variables ({student_name}) are not blanks. */
const BLANK = /\[[^\]\n]*\]|X{3,}|_{3,}/

/** Numbers as plain digits (a zero, as in 9:00, says nothing new): "8:30" is 8 and 30, "०९" and "೯" are 9; 30.00 counts as 30. */
function numbersIn(text: string): Set<string> {
  const ascii = text
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
    .replace(/[೦-೯]/g, (d) => String(d.charCodeAt(0) - 0xce6))
  return new Set((ascii.replace(/(\d),(?=\d{2,3}\b)/g, '$1').match(/\d+/g) ?? []).map((n) => String(Number(n))))
}

const MONTHS = ['en-GB', 'hi-IN', 'kn-IN'].flatMap((locale) =>
  Array.from({ length: 12 }, (_, month) => ({
    month,
    name: new Date(Date.UTC(2026, month, 1)).toLocaleDateString(locale, { month: 'long', timeZone: 'UTC' }),
  })),
)

/** The text without the dates it may name ("4 December 2026", "४ दिसंबर"), so only its other numbers are left. */
function withoutDates(text: string, datesISO: readonly string[]): string {
  let out = text
  for (const iso of datesISO) {
    const [year, month, day] = iso.split('-').map(Number)
    for (const m of MONTHS) {
      if (m.month !== month! - 1) continue
      const n = String(day)
      const inScript = (zero: number) => n.replace(/\d/g, (d) => String.fromCharCode(zero + Number(d)))
      const days = [n, n.padStart(2, '0'), inScript(0x966), inScript(0xce6)].join('|')
      out = out.replace(
        new RegExp(`(?<![\\d:.])(?:${days})(?:st|nd|rd|th)?\\s+${m.name}(?:,?\\s*(?:${year}))?(?!\\d)`, 'gi'),
        ' ',
      )
      out = out.replace(
        new RegExp(`${m.name}\\s+(?:${days})(?:st|nd|rd|th)?(?:,?\\s*(?:${year}))?(?![\\d:])`, 'gi'),
        ' ',
      )
    }
  }
  return out
}

/** The letters each language may use besides Latin (names, "SMS"); anything else is a model slip. */
const SCRIPTS: Record<DraftLanguage, RegExp> = {
  en: /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u,
  hi: /[^\p{Script=Devanagari}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u,
  kn: /[^\p{Script=Kannada}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u,
}

/**
 * A model's draft without what it had no way to know: lines with a blank to fill in, or with an email, link or phone
 * number nobody gave, are dropped (they are sign-offs). Null, so the caller asks again or gives up, when dropping would
 * leave a hole in the message: a number that isn't in what it was given (a made-up time, date or amount; the dates in
 * `datesISO` may be named), a made-up
 * title, text in another script, or nothing left.
 */
export function withoutInvented(
  draft: { title: string; body: string },
  given: string,
  language: DraftLanguage = 'en',
  datesISO: readonly string[] = [],
): { title: string; body: string } | null {
  if (SCRIPTS[language].test(draft.title + draft.body)) return null
  const known = given.toLowerCase().replace(/[\s-]/g, '')
  const numbers = numbersIn(given)
  const madeUpNumber = (text: string) =>
    [...numbersIn(withoutDates(text, datesISO))].some((n) => n !== '0' && !numbers.has(n))
  const madeUpLine = (line: string) =>
    (BLANK.test(line) && !given.includes(BLANK.exec(line)![0])) ||
    (line.match(CONTACT) ?? []).some((c) => !known.includes(c.toLowerCase().replace(/[\s-]/g, '')))
  if (madeUpLine(draft.title) || madeUpNumber(draft.title)) return null
  const body = draft.body
    .split('\n')
    .filter((line) => !madeUpLine(line))
    .join('\n')
  if (madeUpNumber(body.replace(CONTACT, ''))) return null
  return cleanDraft({ title: draft.title, body })
}

// ── The sample writer ────────────────────────────────────────────────────────────────────────────────────────────

const sentence = (s: string) => {
  const t = s.trim().replace(/[.!?\s]+$/, '')
  return t ? `${t[0]!.toUpperCase()}${t.slice(1)}.` : ''
}

/** "write a holiday today because of rain" → "rain"; "" when no reason is given. */
function reasonIn(prompt: string): string {
  const m = /\b(?:because of|due to|on account of|owing to|because)\s+(?:the\s+)?([^.,;]+)/i.exec(prompt)
  return (m?.[1] ?? '')
    .replace(/\b(today|tomorrow)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function addDays(iso: string, n: number): string {
  const d = parseISODate(iso)
  d.setDate(d.getDate() + n)
  const pad = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** When it is about: "today, Thursday, 10 September 2026". Null when the request names no day. */
function dayIn(prompt: string, todayISO: string): { word: string; text: string } | null {
  const word = /\btomorrow\b/i.test(prompt) ? 'tomorrow' : /\btoday\b/i.test(prompt) ? 'today' : null
  if (!word) return null
  const iso = word === 'today' ? todayISO : addDays(todayISO, 1)
  return { word, text: `${word}, ${formatDateLong(parseISODate(iso))}` }
}

interface Plan {
  title: string
  lines: string[]
}

/** "class 10", "Class 10-A", "classes 1 to 5", "classes 9, 10 and LKG": real class names only, not "classes today". */
const CLASS_NAME = String.raw`(?:\d{1,2}(?:\s?-\s?[A-Z]|[A-Z])?|nursery|LKG|UKG)(?![A-Za-z0-9])`
const CLASS_LIST = new RegExp(
  String.raw`\bclass(?:es)?\s+(${CLASS_NAME}(?:\s*(?:,|&|and|to|–|-)\s*${CLASS_NAME})*)`,
  'i',
)

function planFor(prompt: string, todayISO: string): Plan {
  const day = dayIn(prompt, todayISO)
  const on = day ? day.text : 'on the date shared by the school'
  const word = day ? ` ${day.word}` : ''
  const negated = /\b(?:not|no|never|isn't|won't)\s+(?:be\s+)?(?:a\s+)?(?:holiday|closed)\b/i.test(prompt)
  const whom = CLASS_LIST.exec(prompt)?.[1]?.trim()
  if (
    !negated &&
    /\b(holiday|(?:school|classes) (?:is|are|will be|remains?|will remain)?\s*closed|closure|no school|no classes)\b/i.test(
      prompt,
    )
  ) {
    const reason = reasonIn(prompt)
    return {
      title: `Holiday${word}${reason ? ` due to ${reason}` : ''}`,
      lines: [
        `${whom ? 'There will be no classes' : 'The school will remain closed'} ${on}${reason ? `, because of ${reason}` : ''}. This is a holiday for ${whom ? `Class ${whom}` : 'all classes'}.`,
        'Classes will resume on the next working day as per the regular timetable.',
        /rain|flood|storm|cyclone|weather/i.test(reason) ? 'Please keep your child indoors and stay safe.' : '',
      ],
    }
  }
  if (/\b(fee|fees|dues|payment|instal+ment)\b/i.test(prompt)) {
    return {
      title: 'Fee payment reminder',
      lines: [
        'This is a gentle reminder that a fee payment of {due_amount} for {student_name} (Class {class}) is due on {due_date}.',
        'You can pay in the app under Fees, or at the school office. Please ignore this message if you have already paid.',
      ],
    }
  }
  if (/\b(ptm|parent[- ]teacher|parents? meeting)\b/i.test(prompt)) {
    return {
      title: `Parent-teacher meeting${word}`,
      lines: [
        `A parent-teacher meeting will be held ${on}. Please come and discuss {student_name}'s progress with the class teacher.`,
        'You can book a convenient time slot in the app under Inbox → Calendar.',
      ],
    }
  }
  if (/\b(exam|exams|test|tests|examination)\b/i.test(prompt)) {
    return {
      title: 'Examination notice',
      lines: [
        sentence(stripAsk(prompt)),
        'Please help your child prepare and make sure they reach school on time with their stationery and ID card.',
      ],
    }
  }
  if (/\b(bus|transport|route)\b/i.test(prompt)) {
    const reason = reasonIn(prompt)
    return {
      title: `School bus update${word}`,
      lines: [
        `${sentence(stripAsk(prompt))}`,
        reason ? '' : 'We are sorry for the inconvenience.',
        'Please wait at the stop with your child and contact the school office if you need help.',
      ],
    }
  }
  return { title: cut(sentence(stripAsk(prompt)).replace(/\.$/, ''), 80), lines: [sentence(stripAsk(prompt))] }
}

/** "please write a message that school opens at 9" → "school opens at 9". */
function stripAsk(prompt: string): string {
  return prompt
    .trim()
    .replace(
      /^(?:please\s+|can you\s+)?(?:write|send|draft|make|create|prepare|tell|inform)\s+(?:(?:me|us)\s+)?(?:(?:all|the)\s+)?(?:(?:parents|families|everyone|staff)\s+)?(?:a\s+|an\s+|the\s+)?(?:message|circular|notice|note|announcement)?\s*(?:(?:to|for)\s+(?:all\s+)?(?:the\s+)?(?:parents|families|everyone|staff)\s*)?(?:that|about|saying|regarding|on)?\s+/i,
      '',
    )
}

/** A draft by rules, in English, for the demo school: no AI. Deterministic, so the same request reads the same. */
export function sampleCircularDraft(
  request: CircularDraftRequest,
  context: { schoolName: string; todayISO: string },
): CircularDraft {
  const plan = planFor(request.prompt, context.todayISO)
  const staff = /staff/i.test(request.audience ?? '')
  const tone = request.tone ?? 'standard'
  const greeting = staff ? 'Dear colleagues,' : tone === 'formal' ? 'Respected Parents,' : 'Dear Parents,'
  const lines = plan.lines.filter(Boolean)
  const kept = tone === 'shorter' ? lines.slice(0, 1) : lines
  const closing =
    tone === 'shorter'
      ? context.schoolName
      : tone === 'formal'
        ? `Yours sincerely,\n${context.schoolName}`
        : tone === 'friendly'
          ? `Thank you, and take care!\n${context.schoolName}`
          : `Regards,\n${context.schoolName}`
  const body = [greeting, kept.join('\n\n'), closing].join('\n\n')
  const clean = cleanDraft({ title: plan.title, body })!
  return { ...clean, source: 'sample' }
}
