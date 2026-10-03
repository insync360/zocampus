// The opening-balance import's rules (Prompt 16; PRD CORE-4): pure functions the dry run and the commit both run (the
// commit runs them again against the records as they are then), like shared/import-rules.ts for students and staff.
//
// Each row is one student's balance from before School OS: what they owed (positive) or had paid in advance
// (negative: a minus sign, brackets or "Cr"). The commit writes it as one ledger entry of type opening_balance on the
// student's fee account for the current year. Never a receipt: nothing was collected.
import { parseIndianDate, type Check, type ImportRowResult, type RawImportRow } from './import-rules'
import type { ImportRowProblem } from './imports'
import { MAX_AMOUNT_PAISE, rupeesOfPaise } from './fee-ledger'

export interface OpeningBalanceContext {
  /** Today in IST (ISO): a balance can't be as of a later day. */
  today: string
  /** The current academic year ("2026-27"), whose fee accounts take the balances. */
  yearLabel: string
  students: readonly {
    id: string
    admissionNo: string
    /** "Ananya Sharma" */
    name: string
    /** The student's fee account this year; null when none has been generated. */
    accountId: string | null
    /** The opening balance already on the account and not reversed. */
    opening: { amountPaise: number; asOf: string } | null
  }[]
}

export interface OpeningBalanceRecord {
  studentId: string
  accountId: string
  studentName: string
  amountPaise: number
  asOf: string
  note: string | null
}

const ok = <T>(value: T): Check<T> => ({ ok: true, value })
const fail = <T>(message: string): Check<T> => ({ ok: false, message })
const collapse = (text: string) => text.replace(/\s+/g, ' ').trim()
const nameKey = (text: string) => collapse(text).toLowerCase()

/**
 * An amount in rupees as schools write it ("₹4,500", "1,20,000.50", "Rs. 300", "4500 Dr") → paise. An advance is
 * negative: "-2000", "(2,000)" or "2000 Cr". Zero and more than ₹1 crore are refused.
 */
export function parseSignedRupeesToPaise(raw: string): Check<number> {
  let value = raw.trim()
  if (!value) return fail('The amount is missing.')
  // Each way of marking an advance counts once: two of them ("(2,000) Cr", "-2000 Cr") is a question, never a flip
  // back to money owed.
  let marks = 0
  let owed = false
  const bracketed = /^\((.*)\)$/.exec(value)
  if (bracketed) {
    marks++
    value = bracketed[1]!.trim()
  }
  const suffix = /\s*(cr|dr)\.?$/i.exec(value)
  if (suffix) {
    if (suffix[1]!.toLowerCase() === 'cr') marks++
    else owed = true
    value = value.slice(0, suffix.index).trim()
  }
  if (value.startsWith('-')) {
    marks++
    value = value.slice(1).trim()
  }
  if (marks > 1 || (marks && owed)) {
    return fail(
      `${raw.trim()} is marked as an advance more than once (or as both). Write an advance as -2000 or 2000 Cr.`,
    )
  }
  const negative = marks === 1
  const cleaned = value
    .replace(/^(₹|rs\.?|inr)\s*/i, '')
    .replace(/[,\s]/g, '')
    .replace(/\/-$/, '')
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return fail(`${raw.trim()} is not an amount in rupees.`)
  const paise = Math.round(Number(cleaned) * 100)
  if (paise === 0) return fail('The opening balance is ₹0. Leave the row out.')
  if (paise > MAX_AMOUNT_PAISE) return fail('The amount is more than ₹1 crore. Check it.')
  return ok(negative ? -paise : paise)
}

/**
 * Validates every row: the student by admission number (and name, when the file gives one), the amount, the date,
 * one row per student in the file, and the balance already on file: the same amount again is "existing" (left
 * alone); a different one is an error (undo the earlier import first).
 */
export function validateOpeningBalanceRows(
  rows: readonly RawImportRow[],
  ctx: OpeningBalanceContext,
): ImportRowResult<OpeningBalanceRecord>[] {
  const byNo = new Map(ctx.students.map((s) => [s.admissionNo.trim().toLowerCase(), s]))
  const cell = (row: RawImportRow, key: string) => (row.cells[key] ?? '').trim()
  const results = rows.map((row): ImportRowResult<OpeningBalanceRecord> => {
    const errors: ImportRowProblem[] = []
    const problem = (field: string, message: string) => errors.push({ field, message, value: cell(row, field) })
    const admissionNo = cell(row, 'admissionNo')
    const student = admissionNo ? byNo.get(admissionNo.toLowerCase()) : undefined
    if (!admissionNo) problem('admissionNo', 'The admission number is missing.')
    else if (!student) problem('admissionNo', `No student with admission no ${admissionNo} is on School OS.`)
    const given = collapse(cell(row, 'studentName'))
    if (student && given && nameKey(given) !== nameKey(student.name)) {
      problem('studentName', `Admission no ${student.admissionNo} is ${student.name} on School OS, not ${given}.`)
    }
    if (student && !student.accountId) {
      problem(
        'admissionNo',
        `${student.name} has no fee account for ${ctx.yearLabel} yet. Generate fee accounts before importing balances.`,
      )
    }
    const amount = parseSignedRupeesToPaise(cell(row, 'amount'))
    if (!amount.ok) problem('amount', amount.message)
    let asOf = ctx.today
    if (cell(row, 'asOf')) {
      const parsed = parseIndianDate(cell(row, 'asOf'), ctx.today)
      if (!parsed.ok) problem('asOf', parsed.message)
      else if (parsed.value > ctx.today) problem('asOf', `${cell(row, 'asOf')} is after today.`)
      else if (parsed.value < '2000-01-01') problem('asOf', `${cell(row, 'asOf')} is too long ago. Check the year.`)
      else asOf = parsed.value
    }
    const note = collapse(cell(row, 'note')) || null
    if (note && note.length > 200) problem('note', 'The note is longer than 200 characters.')
    const record =
      errors.length || !student?.accountId || !amount.ok
        ? null
        : {
            studentId: student.id,
            accountId: student.accountId,
            studentName: student.name,
            amountPaise: amount.value,
            asOf,
            note,
          }
    return { rowNo: row.rowNo, status: record ? 'new' : 'error', record, errors, notes: [], matchId: null }
  })

  // One balance per student: every row naming the same admission number is flagged.
  const groups = new Map<string, number[]>()
  rows.forEach((row, i) => {
    const key = cell(row, 'admissionNo').toLowerCase()
    if (key) groups.set(key, [...(groups.get(key) ?? []), i])
  })
  for (const indexes of groups.values()) {
    if (indexes.length < 2) continue
    for (const i of indexes) {
      const others = indexes.filter((j) => j !== i).map((j) => String(results[j]!.rowNo))
      results[i]!.errors.push({
        field: 'admissionNo',
        message: `Admission no ${cell(rows[i]!, 'admissionNo')} is also on row ${others.join(', ')}. A student has one opening balance.`,
        value: cell(rows[i]!, 'admissionNo'),
      })
    }
  }

  // The balance already on file.
  results.forEach((r) => {
    if (r.errors.length || !r.record) return
    const onFile = ctx.students.find((s) => s.id === r.record!.studentId)?.opening
    if (!onFile) return
    // The same balance: the same amount, as of the same day (a row without a date matches on the amount alone, so an
    // undated file uploaded again on a later day is still "existing").
    const dated = Boolean((rows[results.indexOf(r)]!.cells.asOf ?? '').trim())
    if (onFile.amountPaise === r.record.amountPaise && (!dated || onFile.asOf === r.record.asOf)) {
      r.status = 'existing'
      r.matchId = r.record.studentId
      r.notes.push(
        `${r.record.studentName} already has this opening balance (${rupeesOfPaise(onFile.amountPaise)} as of ${onFile.asOf}); this row will be left as it is.`,
      )
      return
    }
    r.errors.push({
      field: 'amount',
      message: `${r.record.studentName} already has an opening balance of ${rupeesOfPaise(onFile.amountPaise)} as of ${onFile.asOf}. Undo that import first, then import again.`,
      value: '',
    })
  })
  for (const r of results) {
    if (r.errors.length) {
      r.status = 'error'
      r.record = null
      r.matchId = null
    }
  }
  return results
}
