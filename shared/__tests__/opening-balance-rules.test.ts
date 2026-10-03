// The opening-balance import's rules (Prompt 16; PRD CORE-4): one opening balance per student, matched by admission
// number, checked against the name when the file gives one, and only for students who have a fee account this year.
import { describe, expect, it } from 'vitest'
import {
  parseSignedRupeesToPaise,
  validateOpeningBalanceRows,
  type OpeningBalanceContext,
} from '../opening-balance-rules'

const ctx: OpeningBalanceContext = {
  today: '2026-10-03',
  yearLabel: '2026-27',
  students: [
    { id: 's-rahul', admissionNo: 'APS-2016-1004', name: 'Rahul Sharma', accountId: 'a-rahul', opening: null },
    { id: 's-ananya', admissionNo: 'APS-2021-1155', name: 'Ananya Sharma', accountId: 'a-ananya', opening: null },
    { id: 's-new', admissionNo: 'APS-2026-1802', name: 'Aarohi Rao', accountId: null, opening: null },
    {
      id: 's-done',
      admissionNo: 'APS-2018-1010',
      name: 'Kabir Shetty',
      accountId: 'a-done',
      opening: { amountPaise: 450_000, asOf: '2026-03-31' },
    },
  ],
}

const row = (rowNo: number, cells: Record<string, string>) => ({ rowNo, cells })

describe('parseSignedRupeesToPaise', () => {
  it('reads rupees as schools write them', () => {
    expect(parseSignedRupeesToPaise('₹4,500')).toEqual({ ok: true, value: 450_000 })
    expect(parseSignedRupeesToPaise('Rs. 1,20,000.50')).toEqual({ ok: true, value: 12_000_050 })
    expect(parseSignedRupeesToPaise('4500 Dr')).toEqual({ ok: true, value: 450_000 })
  })

  it('reads an advance as negative: a minus sign, brackets or Cr', () => {
    expect(parseSignedRupeesToPaise('-2000')).toEqual({ ok: true, value: -200_000 })
    expect(parseSignedRupeesToPaise('(2,000)')).toEqual({ ok: true, value: -200_000 })
    expect(parseSignedRupeesToPaise('2000 Cr')).toEqual({ ok: true, value: -200_000 })
  })

  it('an advance marked twice (or as both) is a question, never money owed', () => {
    for (const raw of ['(2,000) Cr', '-2000 Cr', '(-2000)', '-2000 Dr', '(2000) Dr']) {
      expect(parseSignedRupeesToPaise(raw).ok, raw).toBe(false)
    }
  })

  it('refuses what is not an amount, zero, and more than ₹1 crore', () => {
    expect(parseSignedRupeesToPaise('four thousand').ok).toBe(false)
    expect(parseSignedRupeesToPaise('12.345').ok).toBe(false)
    expect(parseSignedRupeesToPaise('0').ok).toBe(false)
    expect(parseSignedRupeesToPaise('1,00,00,001').ok).toBe(false)
    expect(parseSignedRupeesToPaise('').ok).toBe(false)
  })
})

describe('validateOpeningBalanceRows', () => {
  it('a good row is new, with the student, account, amount in paise and date', () => {
    const [r] = validateOpeningBalanceRows(
      [
        row(2, {
          admissionNo: 'aps-2016-1004',
          studentName: ' rahul  sharma ',
          amount: '₹4,500',
          asOf: '31/03/2026',
          note: 'Term 3 of 2025-26',
        }),
      ],
      ctx,
    )
    expect(r).toMatchObject({
      status: 'new',
      errors: [],
      record: {
        studentId: 's-rahul',
        accountId: 'a-rahul',
        amountPaise: 450_000,
        asOf: '2026-03-31',
        note: 'Term 3 of 2025-26',
      },
    })
  })

  it('without a date the balance is as of today; an advance is negative', () => {
    const [r] = validateOpeningBalanceRows([row(2, { admissionNo: 'APS-2021-1155', amount: '1500 Cr' })], ctx)
    expect(r!.record).toMatchObject({ amountPaise: -150_000, asOf: '2026-10-03', note: null })
  })

  it('flags unknown students, a name that isn’t theirs, and students without a fee account', () => {
    const rows = validateOpeningBalanceRows(
      [
        row(2, { admissionNo: 'APS-9999-0001', amount: '100' }),
        row(3, { admissionNo: 'APS-2016-1004', studentName: 'Ravi Sharma', amount: '100' }),
        row(4, { admissionNo: 'APS-2026-1802', amount: '100' }),
        row(5, { admissionNo: '', amount: '100' }),
      ],
      ctx,
    )
    expect(rows.map((r) => r.status)).toEqual(['error', 'error', 'error', 'error'])
    expect(rows[0]!.errors[0]!.message).toContain('No student with admission no APS-9999-0001')
    expect(rows[1]!.errors[0]).toMatchObject({ field: 'studentName' })
    expect(rows[1]!.errors[0]!.message).toContain('Rahul Sharma')
    expect(rows[2]!.errors[0]!.message).toContain('no fee account for 2026-27')
    expect(rows[3]!.errors[0]!.message).toContain('missing')
  })

  it('flags bad amounts and dates after today', () => {
    const rows = validateOpeningBalanceRows(
      [
        row(2, { admissionNo: 'APS-2016-1004', amount: '0' }),
        row(3, { admissionNo: 'APS-2021-1155', amount: '500', asOf: '01/11/2026' }),
      ],
      ctx,
    )
    expect(rows[0]!.errors[0]).toMatchObject({ field: 'amount' })
    expect(rows[1]!.errors[0]).toMatchObject({ field: 'asOf' })
  })

  it('one opening balance per student: a student twice in the file flags both rows', () => {
    const rows = validateOpeningBalanceRows(
      [
        row(2, { admissionNo: 'APS-2016-1004', amount: '100' }),
        row(7, { admissionNo: 'aps-2016-1004', amount: '200' }),
      ],
      ctx,
    )
    expect(rows.map((r) => r.status)).toEqual(['error', 'error'])
    expect(rows[0]!.errors[0]!.message).toContain('row 7')
  })

  it('a student who already has one: the same amount is existing (left alone), another amount an error', () => {
    const rows = validateOpeningBalanceRows(
      [
        row(2, { admissionNo: 'APS-2018-1010', amount: '4,500' }),
        row(3, { admissionNo: 'APS-2018-1010 ', amount: '5000' }),
      ],
      { ...ctx, students: ctx.students },
    )
    expect(rows[0]).toMatchObject({ status: 'error' }) // duplicate in the file wins: both rows flagged
    const [same] = validateOpeningBalanceRows(
      [row(2, { admissionNo: 'APS-2018-1010', amount: '4,500', asOf: '31/03/2026' })],
      ctx,
    )
    expect(same).toMatchObject({ status: 'existing', matchId: 's-done' })
    const [otherDay] = validateOpeningBalanceRows(
      [row(2, { admissionNo: 'APS-2018-1010', amount: '4,500', asOf: '01/04/2026' })],
      ctx,
    )
    expect(otherDay!.status).toBe('error') // the same amount as of another day is not the same balance
    const [undated] = validateOpeningBalanceRows([row(2, { admissionNo: 'APS-2018-1010', amount: '4,500' })], ctx)
    expect(undated!.status).toBe('existing') // no date in the file: the amount decides
    const [other] = validateOpeningBalanceRows([row(2, { admissionNo: 'APS-2018-1010', amount: '5000' })], ctx)
    expect(other!.status).toBe('error')
    expect(other!.errors[0]!.message).toContain('₹4,500')
  })
})
