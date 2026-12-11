// The import rules (Prompt 10; PRD CORE-4): pure functions the dry run and the commit both run, so what the report
// promised is exactly what the commit checks again (against the records as they are by then).
//
//   matchColumns / checkMapping     header names → fields, and whether the mapping covers what the kind needs
//   parseIndianDate, parseMobile …  one cell → a normalised value, or a message saying what is wrong with it
//   validateStudentRows / …Staff…   every row: its own checks, duplicates inside the file, and matches against the
//                                   school's records (passed in as plain lists, so these functions need no database)
//   reportCsv                       the downloadable validation report, safe to open in Excel
import { startsLikeFormula } from './csv'
import { toE164, type GuardianRelation, type StaffType, type EmploymentTypeName, type StudentGender } from './people'
import {
  IMPORT_KIND_DEFS,
  type ImportKind,
  type ImportMapping,
  type ImportRowProblem,
  type ImportRowStatus,
} from './imports'

export type Check<T> = { ok: true; value: T } | { ok: false; message: string }
const ok = <T>(value: T): Check<T> => ({ ok: true, value })
const fail = <T>(message: string): Check<T> => ({ ok: false, message })

// ── Headers and mapping ──────────────────────────────────────────────────────────────────────────────────────────────

/** "Date of Birth (DD/MM/YYYY)*" → "dateofbirth": lower case, letters and digits only, hints in brackets dropped. */
export function normalizeHeader(header: string): string {
  return header
    .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

/** Proposes a column for each field from the header names, each column used at most once. */
export function matchColumns(
  kind: ImportKind,
  headers: readonly string[],
): { mapping: ImportMapping; ignored: string[] } {
  const normalized = headers.map(normalizeHeader)
  const used = new Set<number>()
  const mapping: ImportMapping = {}
  for (const field of IMPORT_KIND_DEFS[kind].fields) {
    const names = new Set(field.aliases.map(normalizeHeader))
    const index = normalized.findIndex((h, i) => h !== '' && !used.has(i) && names.has(h))
    mapping[field.key] = index >= 0 ? index : null
    if (index >= 0) used.add(index)
  }
  const ignored = headers.filter((h, i) => !used.has(i) && h.trim() !== '')
  return { mapping, ignored }
}

/** What is wrong with a mapping (empty when it can be used): required fields, columns used twice, unknown columns. */
export function checkMapping(kind: ImportKind, mapping: ImportMapping, columnCount: number): string[] {
  const def = IMPORT_KIND_DEFS[kind]
  const problems: string[] = []
  const mapped = (key: string) => typeof mapping[key] === 'number'
  for (const requirement of def.requirements) {
    if (!requirement.anyOf.some((fields) => fields.every(mapped)))
      problems.push(`Match a column to ${requirement.label}.`)
  }
  const columns = def.fields.map((field) => mapping[field.key]).filter((c): c is number => typeof c === 'number')
  if (new Set(columns).size !== columns.length) problems.push('Each column can be matched to one field only.')
  for (const field of def.fields) {
    const column = mapping[field.key]
    if (typeof column === 'number' && (!Number.isInteger(column) || column < 0 || column >= columnCount)) {
      problems.push(`${field.label} is matched to a column the file does not have.`)
    }
  }
  return problems
}

// ── Cells ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const pad = (n: number) => String(n).padStart(2, '0')

function realDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) return null
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
    ? `${y}-${pad(m)}-${pad(d)}`
    : null
}

function monthOf(word: string): number {
  const index = MONTHS.indexOf(word.slice(0, 3).toLowerCase())
  // "Sept" and full names are fine; a word that only starts like a month ("Marching") isn't.
  const full = [
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
  ]
  if (index < 0) return 0
  const lower = word.toLowerCase()
  return lower.length === 3 || full[index]!.startsWith(lower) ? index + 1 : 0
}

/**
 * A date as Indian schools write it, to ISO: day first (05/06/2012, 5-6-2012, 05.06.2012, 5/6/12), ISO (2012-06-05),
 * with a month name (5 Jun 2012, 05-Jun-2012, June 5, 2012), or an Excel serial number (41065). Two-digit years are
 * read as the most recent such year not after today's. `today` is ISO.
 */
export function parseIndianDate(raw: string, today: string): Check<string> {
  const value = raw.trim()
  if (!value) return fail('The date is missing.')
  const twoDigit = (yy: number) => {
    const century = Number(today.slice(0, 2)) * 100
    return yy <= Number(today.slice(2, 4)) ? century + yy : century - 100 + yy
  }
  const year = (text: string) => (text.length <= 2 ? twoDigit(Number(text)) : Number(text))
  let m = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2}|\d{4})$/.exec(value)
  if (m) {
    const d = Number(m[1])
    const mo = Number(m[2])
    const y = year(m[3]!)
    const iso = realDate(y, mo, d)
    if (iso) return ok(iso)
    if (realDate(y, d, mo)) return fail(`${value} looks month-first. Write dates day first: DD/MM/YYYY.`)
    return fail(`${value} is not a real date.`)
  }
  m = /^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})(?:[T ][\d:.]+Z?)?$/.exec(value)
  if (m)
    return realDate(Number(m[1]), Number(m[2]), Number(m[3]))
      ? ok(realDate(Number(m[1]), Number(m[2]), Number(m[3]))!)
      : fail(`${value} is not a real date.`)
  m = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-/.]*([A-Za-z]{3,9})[\s\-/.,]*(\d{2}|\d{4})$/.exec(value)
  if (m && monthOf(m[2]!)) {
    return realDate(year(m[3]!), monthOf(m[2]!), Number(m[1]))
      ? ok(realDate(year(m[3]!), monthOf(m[2]!), Number(m[1]))!)
      : fail(`${value} is not a real date.`)
  }
  m = /^([A-Za-z]{3,9})[\s\-/.]*(\d{1,2})(?:st|nd|rd|th)?[\s\-/.,]*(\d{4})$/.exec(value)
  if (m && monthOf(m[1]!)) {
    return realDate(Number(m[3]), monthOf(m[1]!), Number(m[2]))
      ? ok(realDate(Number(m[3]), monthOf(m[1]!), Number(m[2]))!)
      : fail(`${value} is not a real date.`)
  }
  // An Excel date serial (days since 30 Dec 1899, the 1900 date system), as a date cell reads without its format.
  if (/^\d{3,5}(\.\d+)?$/.test(value)) {
    const serial = Math.floor(Number(value))
    if (serial >= 367 && serial <= 73_050) {
      const date = new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000)
      return ok(`${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`)
    }
  }
  return fail(`${value} is not a date ZoCampus can read. Write it as DD/MM/YYYY.`)
}

/** Years from one ISO date to another, as a birthday counts them. */
export function yearsBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number]
  const [ty, tm, td] = to.split('-').map(Number) as [number, number, number]
  return ty - fy - (tm < fm || (tm === fm && td < fd) ? 1 : 0)
}

/** A mobile number in any common Indian format (or international E.164) → E.164. */
export function parseMobile(raw: string): Check<string> {
  const value = raw.trim()
  if (!value) return fail('The mobile number is missing.')
  if (/^\d(\.\d+)?e\+?\d+$/i.test(value)) {
    return fail(`Excel shortened this number (${value}). Format the column as text and type it again.`)
  }
  const compact = value.replace(/[\s().-]/g, '')
  const e164 = /^\+?\d+$/.test(compact)
    ? toE164(compact.startsWith('+') ? compact : compact.replace(/^0(?=[6-9]\d{9}$)/, ''))
    : null
  return e164 ? ok(e164) : fail(`${value} is not a 10-digit mobile number.`)
}

export function parseEmail(raw: string): Check<string> {
  const value = raw.trim().toLowerCase()
  return /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(value) && value.length <= 254
    ? ok(value)
    : fail(`${raw.trim()} is not an email address.`)
}

const GENDERS: Record<string, StudentGender> = {
  m: 'M',
  male: 'M',
  boy: 'M',
  b: 'M',
  f: 'F',
  female: 'F',
  girl: 'F',
  g: 'F',
  o: 'O',
  other: 'O',
  others: 'O',
  transgender: 'O',
  t: 'O',
}

export function parseGender(raw: string): Check<StudentGender> {
  const gender = GENDERS[raw.trim().toLowerCase()]
  return gender
    ? ok(gender)
    : fail(raw.trim() ? `${raw.trim()} is not a gender ZoCampus knows. Use M, F or O.` : 'Gender is missing.')
}

/** "₹52,000", "1,20,000.50", "Rs. 30000" → paise. */
export function parseRupeesToPaise(raw: string): Check<number> {
  const value = raw.trim()
  const cleaned = value
    .replace(/^(₹|rs\.?|inr)\s*/i, '')
    .replace(/[,\s]/g, '')
    .replace(/\/-$/, '')
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return fail('The pay is not an amount in rupees.')
  const paise = Math.round(Number(cleaned) * 100)
  return paise <= 100_000_000 ? ok(paise) : fail('The pay is more than ₹10,00,000 a month. Check the amount.')
}

// ── Classes and sections ─────────────────────────────────────────────────────────────────────────────────────────────

export interface SectionChoice {
  id: string
  className: string
  sectionName: string
}

const ROMAN: Record<string, string> = {
  i: '1',
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
  x: '10',
  xi: '11',
  xii: '12',
}

/** "Class 10", "Std X", "10th" → "10"; "LKG" → "lkg". */
function classKey(raw: string): string {
  let value = raw
    .toLowerCase()
    .replace(/\b(class|std|standard|grade)\b\.?/g, '')
    .replace(/[\s.]/g, '')
  value = value.replace(/^(\d+)(st|nd|rd|th)$/, '$1')
  if (ROMAN[value]) value = ROMAN[value]!
  return /^\d+$/.test(value) ? String(Number(value)) : value
}

/** "Sec A", "Division a" → "A". */
function sectionKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\b(section|sec|division|div)\b\.?/g, '')
    .replace(/[\s.]/g, '')
    .toUpperCase()
}

/** "10-A", "10 A", "10A", "X-A", "Class 10 - A", "10th A", "10/A" → class and section parts. */
function splitClassSection(raw: string): { className: string; sectionName: string } | null {
  const value = raw.trim()
  const separated = /^(.*?\S)[\s\-/_.]+([A-Za-z0-9]{1,10})$/.exec(value)
  if (separated) return { className: separated[1]!, sectionName: separated[2]! }
  const joined = /^(\d{1,2})(?:st|nd|rd|th)?([A-Za-z])$/i.exec(value)
  return joined ? { className: joined[1]!, sectionName: joined[2]! } : null
}

/** The school's section for a class and section as written, in separate cells or one. */
export function matchSection(
  input: { className?: string; sectionName?: string; classSection?: string },
  sections: readonly SectionChoice[],
): Check<SectionChoice> {
  let parts: { className: string; sectionName: string } | null
  if (input.classSection !== undefined && !(input.className ?? '').trim()) {
    if (!input.classSection.trim()) return fail('The class and section are missing.')
    parts = splitClassSection(input.classSection)
    if (!parts)
      return fail(`${input.classSection.trim()} is not a class and section ZoCampus can read. Write it like 10-A.`)
  } else {
    parts = { className: input.className ?? '', sectionName: input.sectionName ?? '' }
    if (!parts.className.trim()) return fail('The class is missing.')
    if (!parts.sectionName.trim()) return fail('The section is missing.')
  }
  const cls = classKey(parts.className)
  const sec = sectionKey(parts.sectionName)
  const found = sections.find((s) => classKey(s.className) === cls && sectionKey(s.sectionName) === sec)
  if (found) return ok(found)
  const label = `${/^\d+$/.test(cls) ? cls : parts.className.trim()}-${sec}`
  return fail(`Class ${label} is not set up for this year. Add the section, or correct the class.`)
}

// ── Rows ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One data row after the mapping: field key → what its cell held. */
export interface RawImportRow {
  rowNo: number
  cells: Partial<Record<string, string>>
}

export interface ImportRowResult<R> {
  rowNo: number
  status: ImportRowStatus
  /** The normalised record (null when the row has problems). */
  record: R | null
  errors: ImportRowProblem[]
  notes: string[]
  /** The record already on file that this row is (status existing). */
  matchId: string | null
}

/**
 * An admission number or employee id ZoCampus can store and continue: letters, digits and / . _ -, at most 30
 * characters, and no run of more than 15 digits (the series counts in plain numbers; a longer run would lose precision
 * and hand out the same number twice).
 */
const seriesSafe = (value: string) =>
  value.length <= 30 && /^[A-Za-z0-9][A-Za-z0-9/._-]*$/.test(value) && !/[0-9]{16}/.test(value)
const SERIES_RULE = 'letters, digits and / . _ - only, at most 30 characters and 15 digits in a row'

const cellOf = (row: RawImportRow, key: string) => (row.cells[key] ?? '').trim()
const collapse = (text: string) => text.replace(/\s+/g, ' ').trim()
const nameKey = (text: string) => collapse(text).toLowerCase()
const NAME = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u

function checkName(value: string, what: string): string | null {
  if (value.length > 80) return `${what} is longer than 80 characters.`
  return NAME.test(value) ? null : `${what} has characters other than letters: ${value}.`
}

/** Adds "X is also on row N" to every row sharing a key. */
function flagDuplicates<R>(
  results: ImportRowResult<R>[],
  keyOf: (
    result: ImportRowResult<R>,
    index: number,
  ) => { key: string; field: string; value: string; message: (rows: string) => string } | null,
) {
  const groups = new Map<string, number[]>()
  const keys = results.map((r, i) => keyOf(r, i))
  keys.forEach((k, i) => {
    if (!k) return
    groups.set(k.key, [...(groups.get(k.key) ?? []), i])
  })
  for (const indexes of groups.values()) {
    if (indexes.length < 2) continue
    for (const i of indexes) {
      const others = indexes.filter((j) => j !== i).map((j) => String(results[j]!.rowNo))
      const k = keys[i]!
      results[i]!.errors.push({ field: k.field, message: k.message(others.join(', ')), value: k.value })
    }
  }
}

function settle<R>(result: ImportRowResult<R>) {
  if (result.errors.length) {
    result.status = 'error'
    result.record = null
    result.matchId = null
  }
}

// ── Students ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface StudentImportContext {
  /** Today in IST (ISO): ages are checked against it. */
  today: string
  /** This academic year's sections. */
  sections: readonly SectionChoice[]
  students: readonly {
    id: string
    admissionNo: string
    firstName: string
    lastName: string | null
    dob: string
    apaarId: string | null
  }[]
  /** Roll numbers held by active enrolments this year. */
  rolls: readonly { sectionId: string; rollNo: number }[]
  guardians: readonly { id: string; name: string; phone: string }[]
}

export interface ImportGuardian {
  name: string
  phone: string
  email: string | null
  relation: GuardianRelation
  isPrimary: boolean
  language: string
  /** "<E.164>|<name in lower case>": the same guardian on several rows (siblings) is created once. */
  key: string
  /** A guardian already on file with this name and number: the student is linked to them. */
  existingId: string | null
}

export interface StudentImportRecord {
  /** Null: the commit takes the next number in the school's series. */
  admissionNo: string | null
  firstName: string
  lastName: string | null
  dob: string
  gender: StudentGender
  house: string | null
  apaarId: string | null
  sectionId: string
  sectionLabel: string
  /** Null: the commit takes the next free roll number in the section. */
  rollNo: number | null
  guardians: ImportGuardian[]
}

const GUARDIAN_GROUPS = [
  { prefix: 'guardian', label: 'Parent / guardian' },
  { prefix: 'father', label: 'Father' },
  { prefix: 'mother', label: 'Mother' },
] as const

const LANGUAGES: Record<string, string> = {
  '': 'en',
  en: 'en',
  english: 'en',
  hi: 'hi',
  hindi: 'hi',
  kn: 'kn',
  kannada: 'kn',
  te: 'te',
  telugu: 'te',
}

function relationOf(raw: string, fallback: GuardianRelation): Check<GuardianRelation> {
  const value = raw.trim().toLowerCase()
  if (!value) return ok(fallback)
  if (['father', 'dad', 'f'].includes(value)) return ok('father')
  if (['mother', 'mom', 'mum', 'm'].includes(value)) return ok('mother')
  if (['guardian', 'parent', 'other', 'g', 'grandfather', 'grandmother', 'uncle', 'aunt'].includes(value))
    return ok('guardian')
  return fail(`${raw.trim()} is not a relation ZoCampus knows. Use Father, Mother or Guardian.`)
}

function studentRow(row: RawImportRow, ctx: StudentImportContext): ImportRowResult<StudentImportRecord> {
  const errors: ImportRowProblem[] = []
  const notes: string[] = []
  const problem = (field: string, message: string, value = cellOf(row, field)) => errors.push({ field, message, value })

  const admissionRaw = cellOf(row, 'admissionNo')
  if (admissionRaw && !seriesSafe(admissionRaw)) {
    problem('admissionNo', `${admissionRaw} is not an admission number ZoCampus can store (${SERIES_RULE}).`)
  }

  // The name: first and last, or one cell that is split at the last space.
  const nameField = row.cells.firstName !== undefined || row.cells.fullName === undefined ? 'firstName' : 'fullName'
  let firstName = collapse(cellOf(row, 'firstName'))
  let lastName: string | null = collapse(cellOf(row, 'lastName')) || null
  if (!firstName && cellOf(row, 'fullName')) {
    const words = collapse(cellOf(row, 'fullName')).split(' ')
    lastName = words.length > 1 ? words.pop()! : lastName
    firstName = words.join(' ')
  }
  if (!firstName) problem(nameField, 'The student’s name is missing.')
  else {
    const bad = checkName(firstName, 'The name') ?? (lastName ? checkName(lastName, 'The last name') : null)
    if (bad) problem(nameField, bad)
  }

  const dob = parseIndianDate(cellOf(row, 'dob'), ctx.today)
  if (!dob.ok) problem('dob', dob.message.replace('The date is missing.', 'Date of birth is missing.'))
  else {
    const age = yearsBetween(dob.value, ctx.today)
    if (age < 2 || age > 22 || dob.value <= '1980-01-01')
      problem('dob', `Date of birth ${dob.value} makes the student ${age}. Check the year.`)
  }

  const gender = parseGender(cellOf(row, 'gender'))
  if (!gender.ok) problem('gender', gender.message)

  const combined = row.cells.classSection !== undefined && row.cells.className === undefined
  const section = matchSection(
    combined
      ? { classSection: cellOf(row, 'classSection') }
      : { className: cellOf(row, 'className'), sectionName: cellOf(row, 'sectionName') },
    ctx.sections,
  )
  if (!section.ok)
    problem(
      combined ? 'classSection' : 'className',
      section.message,
      combined ? cellOf(row, 'classSection') : `${cellOf(row, 'className')} ${cellOf(row, 'sectionName')}`.trim(),
    )

  const rollRaw = cellOf(row, 'rollNo')
  const rollNo = rollRaw ? Number(rollRaw) : null
  if (rollRaw && (!/^\d{1,3}$/.test(rollRaw) || rollNo! < 1))
    problem('rollNo', `${rollRaw} is not a roll number (1 to 999).`)

  const house = collapse(cellOf(row, 'house')) || null
  if (house && house.length > 40) problem('house', 'The house name is longer than 40 characters.')

  const apaarRaw = cellOf(row, 'apaarId')
  const apaarId = apaarRaw ? apaarRaw.replace(/[\s-]/g, '') : null
  if (apaarId && !/^\d{12}$/.test(apaarId)) problem('apaarId', `${apaarRaw} is not an APAAR ID (12 digits).`)

  const language = LANGUAGES[cellOf(row, 'language').toLowerCase()]
  if (!language)
    problem(
      'language',
      `${cellOf(row, 'language')} is not a language ZoCampus offers parents (English, Hindi, Kannada or Telugu).`,
    )

  const guardians: ImportGuardian[] = []
  let attempted = false
  for (const group of GUARDIAN_GROUPS) {
    const name = collapse(cellOf(row, `${group.prefix}Name`))
    const phoneRaw = cellOf(row, `${group.prefix}Phone`)
    const emailRaw = cellOf(row, `${group.prefix}Email`)
    if (!name && !phoneRaw && !emailRaw) continue
    attempted = true
    if (!name) {
      problem(`${group.prefix}Name`, `Add ${group.label}’s name.`)
      continue
    }
    const badName = checkName(name, `${group.label}’s name`)
    if (badName) problem(`${group.prefix}Name`, badName)
    if (!phoneRaw) {
      problem(`${group.prefix}Phone`, `Add ${group.label}’s mobile number.`)
      continue
    }
    const phone = parseMobile(phoneRaw)
    if (!phone.ok) problem(`${group.prefix}Phone`, phone.message)
    const email = emailRaw ? parseEmail(emailRaw) : ok<string | null>(null)
    if (!email.ok) problem(`${group.prefix}Email`, email.message)
    const relation =
      group.prefix === 'guardian'
        ? relationOf(cellOf(row, 'guardianRelation'), 'guardian')
        : ok<GuardianRelation>(group.prefix)
    if (!relation.ok) problem('guardianRelation', relation.message)
    if (!phone.ok || !email.ok || !relation.ok || badName) continue
    const key = `${phone.value}|${nameKey(name)}`
    if (guardians.some((g) => g.key === key)) continue // the same person in two columns
    const existing = ctx.guardians.find((g) => g.phone === phone.value && nameKey(g.name) === nameKey(name))
    if (existing) notes.push(`${existing.name} is already on file; the student will be linked to them.`)
    guardians.push({
      name,
      phone: phone.value,
      email: email.value,
      relation: relation.value,
      isPrimary: guardians.length === 0,
      language: language ?? 'en',
      key,
      existingId: existing?.id ?? null,
    })
  }
  if (!attempted) {
    const field = ['guardianName', 'fatherName', 'motherName'].find((k) => row.cells[k] !== undefined) ?? 'guardianName'
    problem(field, 'Add at least one parent or guardian with a mobile number.')
  }

  const record: StudentImportRecord | null =
    errors.length || !dob.ok || !gender.ok || !section.ok
      ? null
      : {
          admissionNo: admissionRaw || null,
          firstName,
          lastName,
          dob: dob.value,
          gender: gender.value,
          house,
          apaarId,
          sectionId: section.value.id,
          sectionLabel: `${section.value.className}-${section.value.sectionName}`,
          rollNo,
          guardians,
        }
  return { rowNo: row.rowNo, status: record ? 'new' : 'error', record, errors, notes, matchId: null }
}

/**
 * Validates every student row: each row's own checks, then duplicates inside the file (admission number, APAAR ID,
 * roll number in a section, the same name and birth date), then the school's records: a row whose admission number is
 * already on file for the same student (name and date of birth) is "existing" and left alone; any other clash is an
 * error. Guardians already on file with the same name and number, and siblings' shared guardians, are linked rather
 * than created twice (the commit groups them by `key`).
 */
export function validateStudentRows(
  rows: readonly RawImportRow[],
  ctx: StudentImportContext,
): ImportRowResult<StudentImportRecord>[] {
  const results = rows.map((row) => studentRow(row, ctx))
  const lower = (text: string) => text.trim().toLowerCase()

  flagDuplicates(results, (_r, i) => {
    const raw = cellOf(rows[i]!, 'admissionNo')
    return raw
      ? {
          key: lower(raw),
          field: 'admissionNo',
          value: raw,
          message: (others) => `Admission no ${raw} is also on row ${others}.`,
        }
      : null
  })
  flagDuplicates(results, (r, i) =>
    r.record?.rollNo
      ? {
          key: `${r.record.sectionId}|${r.record.rollNo}`,
          field: 'rollNo',
          value: cellOf(rows[i]!, 'rollNo'),
          message: (others) => `Roll no ${r.record!.rollNo} in ${r.record!.sectionLabel} is also on row ${others}.`,
        }
      : null,
  )
  flagDuplicates(results, (r, i) =>
    r.record?.apaarId
      ? {
          key: r.record.apaarId,
          field: 'apaarId',
          value: cellOf(rows[i]!, 'apaarId'),
          message: (others) => `APAAR ID ${r.record!.apaarId} is also on row ${others}.`,
        }
      : null,
  )
  flagDuplicates(results, (r, i) => {
    if (!r.record) return null
    const name = [r.record.firstName, r.record.lastName].filter(Boolean).join(' ')
    const field =
      rows[i]!.cells.firstName !== undefined || rows[i]!.cells.fullName === undefined ? 'firstName' : 'fullName'
    return {
      key: `${nameKey(name)}|${r.record.dob}`,
      field,
      value: name,
      message: (others) => `${name}, born ${r.record!.dob}, is also on row ${others}.`,
    }
  })

  const byAdmission = new Map(ctx.students.map((s) => [lower(s.admissionNo), s]))
  const byApaar = new Map(ctx.students.filter((s) => s.apaarId).map((s) => [s.apaarId!, s]))
  const byPerson = new Map(
    ctx.students.map((s) => [`${nameKey([s.firstName, s.lastName].filter(Boolean).join(' '))}|${s.dob}`, s]),
  )
  const rollsTaken = new Set(ctx.rolls.map((r) => `${r.sectionId}|${r.rollNo}`))
  results.forEach((r, i) => {
    const raw = cellOf(rows[i]!, 'admissionNo')
    const onFile = raw ? byAdmission.get(lower(raw)) : undefined
    if (onFile) {
      // Compared on what the row says (its record is null when it has other problems).
      const cells = rows[i]!
      const rowName = cellOf(cells, 'firstName')
        ? [cellOf(cells, 'firstName'), cellOf(cells, 'lastName')].filter(Boolean).join(' ')
        : cellOf(cells, 'fullName')
      const rowDob = parseIndianDate(cellOf(cells, 'dob'), ctx.today)
      const sameName = nameKey(rowName) === nameKey([onFile.firstName, onFile.lastName].filter(Boolean).join(' '))
      const same = sameName && rowDob.ok && rowDob.value === onFile.dob
      if (same && !r.errors.length) {
        r.status = 'existing'
        r.matchId = onFile.id
        r.notes.push(`Already on ZoCampus; this row will be left as it is.`)
        return
      }
      // The row's own student with another problem: that problem is enough.
      // (A date of birth that can't be read has its own problem; the same name is enough not to add another.)
      if (!same && !(sameName && !rowDob.ok)) {
        const who = [onFile.firstName, onFile.lastName].filter(Boolean).join(' ')
        r.errors.push({ field: 'admissionNo', message: `Admission no ${raw} already belongs to ${who}.`, value: raw })
      }
    } else if (r.record && !r.errors.length) {
      // A student on file with the same name and date of birth, under another admission number or none: most likely
      // the same child (a sheet imported twice, or renumbered), possibly a namesake. Never imported and never skipped
      // silently: the person importing decides (use that admission number to skip the row, or correct the row).
      const record = r.record
      const name = [record.firstName, record.lastName].filter(Boolean).join(' ')
      const twin = byPerson.get(`${nameKey(name)}|${record.dob}`)
      if (twin) {
        r.errors.push({
          field: 'admissionNo',
          message: `${name}, born ${record.dob}, is already on ZoCampus as ${twin.admissionNo}. Use that admission number to leave the row as it is, or check the row.`,
          value: raw,
        })
      }
    }
    if (r.record?.apaarId) {
      const holder = byApaar.get(r.record.apaarId)
      if (holder && holder.id !== onFile?.id) {
        r.errors.push({
          field: 'apaarId',
          message: `APAAR ID ${r.record.apaarId} already belongs to another student.`,
          value: cellOf(rows[i]!, 'apaarId'),
        })
      }
    }
    if (r.record?.rollNo && rollsTaken.has(`${r.record.sectionId}|${r.record.rollNo}`)) {
      r.errors.push({
        field: 'rollNo',
        message: `Roll no ${r.record.rollNo} in ${r.record.sectionLabel} is already taken.`,
        value: cellOf(rows[i]!, 'rollNo'),
      })
    }
  })
  results.forEach(settle)
  return results
}

// ── Staff ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface StaffImportContext {
  today: string
  staff: readonly {
    id: string
    employeeId: string
    name: string
    phone: string | null
    email: string | null
    /** ISO; matches a row without an employee id (with the name). */
    joiningDate?: string
  }[]
}

export interface StaffImportRecord {
  /** Null: the commit takes the next id in the school's series for the staff type. */
  employeeId: string | null
  name: string
  staffType: StaffType
  department: string | null
  designation: string | null
  phone: string | null
  email: string | null
  qualification: string | null
  joiningDate: string
  employmentType: EmploymentTypeName
  basicPayPaise: number | null
}

function parseStaffType(raw: string): Check<StaffType> {
  const value = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
  if (['teaching', 'teacher', 't', 'teaching staff', 'academic', 'faculty'].includes(value)) return ok('teaching')
  if (
    [
      'non teaching',
      'nonteaching',
      'nt',
      'non teaching staff',
      'support',
      'support staff',
      'admin',
      'administrative',
    ].includes(value)
  ) {
    return ok('non_teaching')
  }
  return fail(
    value
      ? `${raw.trim()} is not a staff type. Use Teaching or Non-teaching.`
      : 'Say whether they are teaching or non-teaching staff.',
  )
}

function parseEmployment(raw: string): Check<EmploymentTypeName> {
  const value = raw.trim().toLowerCase()
  if (['', 'permanent', 'regular', 'confirmed', 'full time', 'full-time'].includes(value)) return ok('permanent')
  if (['probation', 'on probation', 'probationary'].includes(value)) return ok('probation')
  if (['contract', 'contractual', 'temporary', 'temp', 'part time', 'part-time', 'visiting', 'guest'].includes(value))
    return ok('contract')
  return fail(`${raw.trim()} is not an employment type. Use Permanent, Probation or Contract.`)
}

function staffRow(
  row: RawImportRow,
  ctx: StaffImportContext,
  options: { canSetPay: boolean },
): ImportRowResult<StaffImportRecord> {
  const errors: ImportRowProblem[] = []
  const problem = (field: string, message: string, value = cellOf(row, field)) => errors.push({ field, message, value })
  const text = (field: string, max: number, label: string) => {
    const value = collapse(cellOf(row, field)) || null
    if (value && value.length > max) problem(field, `${label} is longer than ${max} characters.`)
    return value
  }

  const employeeId = cellOf(row, 'employeeId') || null
  if (employeeId && !seriesSafe(employeeId)) {
    problem('employeeId', `${employeeId} is not an employee id ZoCampus can store (${SERIES_RULE}).`)
  }
  const name = collapse(cellOf(row, 'name'))
  if (!name) problem('name', 'The name is missing.')
  else {
    const bad = checkName(name, 'The name')
    if (bad) problem('name', bad)
  }
  const staffType = parseStaffType(cellOf(row, 'staffType'))
  if (!staffType.ok) problem('staffType', staffType.message)
  const joining = parseIndianDate(cellOf(row, 'joiningDate'), ctx.today)
  if (!joining.ok) problem('joiningDate', joining.message.replace('The date is missing.', 'Joining date is missing.'))
  else if (joining.value < '1950-01-01' || yearsBetween(ctx.today, joining.value) >= 1) {
    problem('joiningDate', `Joining date ${joining.value} is too far from today. Check the year.`)
  }
  const employment = parseEmployment(cellOf(row, 'employmentType'))
  if (!employment.ok) problem('employmentType', employment.message)
  const department = text('department', 60, 'The department')
  const designation = text('designation', 80, 'The designation')
  const phone = cellOf(row, 'phone') ? parseMobile(cellOf(row, 'phone')) : ok<string | null>(null)
  if (!phone.ok) problem('phone', phone.message)
  const email = cellOf(row, 'email') ? parseEmail(cellOf(row, 'email')) : ok<string | null>(null)
  if (!email.ok) problem('email', email.message)
  const qualification = text('qualification', 120, 'The qualification')
  let basicPayPaise: number | null = null
  if (cellOf(row, 'basicPay')) {
    if (!options.canSetPay) problem('basicPay', 'Your role can’t set pay. Leave this column out.', '')
    else {
      const pay = parseRupeesToPaise(cellOf(row, 'basicPay'))
      if (pay.ok) basicPayPaise = pay.value
      else problem('basicPay', pay.message)
    }
  }

  const record: StaffImportRecord | null =
    errors.length || !staffType.ok || !joining.ok || !employment.ok || !phone.ok || !email.ok
      ? null
      : {
          employeeId,
          name,
          staffType: staffType.value,
          department,
          designation,
          phone: phone.value,
          email: email.value,
          qualification,
          joiningDate: joining.value,
          employmentType: employment.value,
          basicPayPaise,
        }
  return { rowNo: row.rowNo, status: record ? 'new' : 'error', record, errors, notes: [], matchId: null }
}

/**
 * Validates every staff row: its own checks, duplicates in the file (employee id, mobile, email), then the school's
 * staff: the same employee id for the same name is "existing" (left alone), any other clash an error. Mobile numbers
 * and emails must be unique among staff, since staff sign in with them. Pay needs a role that may set it.
 */
export function validateStaffRows(
  rows: readonly RawImportRow[],
  ctx: StaffImportContext,
  options: { canSetPay: boolean },
): ImportRowResult<StaffImportRecord>[] {
  const results = rows.map((row) => staffRow(row, ctx, options))
  flagDuplicates(results, (_r, i) => {
    const raw = cellOf(rows[i]!, 'employeeId')
    return raw
      ? {
          key: raw.toLowerCase(),
          field: 'employeeId',
          value: raw,
          message: (others) => `Employee id ${raw} is also on row ${others}.`,
        }
      : null
  })
  flagDuplicates(results, (r, i) =>
    r.record?.phone
      ? {
          key: r.record.phone,
          field: 'phone',
          value: cellOf(rows[i]!, 'phone'),
          message: (others) => `Mobile ${r.record!.phone} is also on row ${others}.`,
        }
      : null,
  )
  flagDuplicates(results, (r, i) =>
    r.record?.email
      ? {
          key: r.record.email,
          field: 'email',
          value: cellOf(rows[i]!, 'email'),
          message: (others) => `Email ${r.record!.email} is also on row ${others}.`,
        }
      : null,
  )

  const byId = new Map(ctx.staff.map((s) => [s.employeeId.toLowerCase(), s]))
  results.forEach((r, i) => {
    const raw = cellOf(rows[i]!, 'employeeId')
    const onFile = raw ? byId.get(raw.toLowerCase()) : undefined
    if (onFile) {
      if (r.record && nameKey(r.record.name) === nameKey(onFile.name) && !r.errors.length) {
        r.status = 'existing'
        r.matchId = onFile.id
        r.notes.push('Already on ZoCampus; this row will be left as it is.')
        return
      }
      r.errors.push({
        field: 'employeeId',
        message: `Employee id ${raw} already belongs to ${onFile.name}.`,
        value: raw,
      })
    } else if (!raw && r.record && !r.errors.length) {
      // No employee id: the same name and joining date on file is the same person (a sheet imported twice).
      const record = r.record
      const twin = ctx.staff.find(
        (s) => s.joiningDate === record.joiningDate && nameKey(s.name) === nameKey(record.name),
      )
      if (twin) {
        r.status = 'existing'
        r.matchId = twin.id
        r.notes.push(`${twin.name} (${twin.employeeId}) is already on ZoCampus; this row will be left as it is.`)
        return
      }
    }
    const record = r.record
    if (!record) return
    const others = ctx.staff.filter((s) => s.id !== onFile?.id)
    const samePhone = record.phone ? others.find((s) => s.phone === record.phone) : undefined
    if (samePhone)
      r.errors.push({
        field: 'phone',
        message: `Mobile ${record.phone} is already used by ${samePhone.name}.`,
        value: cellOf(rows[i]!, 'phone'),
      })
    const sameEmail = record.email ? others.find((s) => s.email?.toLowerCase() === record.email) : undefined
    if (sameEmail)
      r.errors.push({
        field: 'email',
        message: `Email ${record.email} is already used by ${sameEmail.name}.`,
        value: cellOf(rows[i]!, 'email'),
      })
  })
  results.forEach(settle)
  return results
}

// ── The report ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One CSV cell. A cell starting with = + - @ (or a tab or carriage return) would run as a formula when the report is
 * opened in Excel or Sheets (CSV injection), so it gets a leading apostrophe; then it is quoted if it needs to be.
 */
export function csvCell(value: string): string {
  // Also behind leading spaces, and the full-width signs some spreadsheets treat as formula starts.
  const safe = startsLikeFormula(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** The validation report: one line per problem, with the row number and the file's own column name. */
export function reportCsv(
  rows: readonly { rowNo: number; errors: readonly ImportRowProblem[] }[],
  columnOf: (field: string) => string,
): string {
  const lines = [['Row', 'Column', 'Value', 'Problem']]
  for (const row of rows)
    for (const error of row.errors) lines.push([String(row.rowNo), columnOf(error.field), error.value, error.message])
  return `${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`
}
