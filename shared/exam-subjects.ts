// Subjects typed in Create exam ("Add subject": Computer Science, Sanskrit, Drawing …) and the max marks typed for a
// paper. A typed name that matches one of the school's subjects (ignoring case and extra spaces) is that subject; any
// other becomes a new subject of the school, with a code made here that the school doesn't use yet. The app checks
// these as the admin types; the server checks them again and resolves the names inside the exam's transaction.
import { MAX_PAPER_MARKS } from './exams'

/** The longest subject name Create exam takes (the database allows 100). */
export const MAX_SUBJECT_NAME = 60

/** A typed name as stored: single spaces, no spaces at the ends. */
export function cleanSubjectName(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, ' ').trim()
}

/** What two names are compared by: "computer  SCIENCE" and "Computer Science" are the same subject. */
export function subjectNameKey(raw: string): string {
  return cleanSubjectName(raw).toLocaleLowerCase('en-IN')
}

/** What is wrong with a typed subject name (null: nothing). */
export function subjectNameProblem(raw: string): string | null {
  const name = cleanSubjectName(raw)
  if (!name) return 'Enter the subject name.'
  if (name.length > MAX_SUBJECT_NAME) return `Keep the subject name to ${MAX_SUBJECT_NAME} characters.`
  if (!/\p{L}/u.test(name)) return 'A subject name needs letters.'
  return null
}

/** What is wrong with typed max marks (null: nothing): a whole number from 1 to MAX_PAPER_MARKS. */
export function maxMarksProblem(text: string): string | null {
  const t = text.trim()
  const n = Number(t)
  if (!/^\d{1,4}$/.test(t) || n < 1 || n > MAX_PAPER_MARKS)
    return `Max marks: a whole number from 1 to ${MAX_PAPER_MARKS}.`
  return null
}

/**
 * A code for a new subject (the database wants A-Z, 0-9, up to 12, unique in the school): the initials of a name of
 * several words ("Computer Science" → CS), the first three letters of one word ("Sanskrit" → SAN), SUB for a name
 * with no Latin letters; then a number when the school already has it (SL2, SL3 …). `taken` is compared without case.
 */
export function subjectCodeFor(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((c) => c.toUpperCase()))
  const words = cleanSubjectName(name)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
  const base =
    (words.length > 1
      ? words
          .map((w) => w[0])
          .join('')
          .slice(0, 4)
      : (words[0] ?? '').slice(0, 3)) || 'SUB'
  if (!used.has(base)) return base
  for (let n = 2; ; n++) {
    const code = `${base.slice(0, 12 - String(n).length)}${n}`
    if (!used.has(code)) return code
  }
}
