// Usage, cost and margin (Prompt 31): the allocation and margin maths, and the IST month helpers.
import { describe, expect, it } from 'vitest'
import {
  allocateByWeight,
  buildUsageMonth,
  emptyChannels,
  formatBp,
  formatBytes,
  formatPaise,
  isUsageMonth,
  istDayOf,
  istDayStart,
  marginBand,
  marginBp,
  monthCanClose,
  monthFirstDay,
  monthHasEnded,
  monthLastDay,
  monthsBetween,
  parseRupeesInput,
  shiftDay,
  shiftMonth,
  type UsageFacts,
  type UsageSchoolInput,
} from '../usage'

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

describe('allocateByWeight', () => {
  it('splits in proportion, to the paisa, and the shares add up to the total', () => {
    expect(allocateByWeight(1_000_000, [500, 300, 200])).toEqual([500_000, 300_000, 200_000])
    // ₹10,000.00 across 3 equal schools: 3,33,333.33… paise each; the odd paisa goes to the first.
    expect(allocateByWeight(1_000_000, [1, 1, 1])).toEqual([333_334, 333_333, 333_333])
    // The largest fractional parts get the leftover paise: 100 × 1/7 = 14.28, 2/7 = 28.57, 4/7 = 57.14.
    expect(allocateByWeight(100, [1, 2, 4])).toEqual([14, 29, 57])
  })

  it('always sums to the total, whatever the weights', () => {
    let seed = 7
    const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648)
    for (let round = 0; round < 300; round++) {
      const total = next() % 5_000_000
      const weights = Array.from({ length: 1 + (next() % 12) }, () => next() % 2_000)
      const shares = allocateByWeight(total, weights)
      expect(sum(shares)).toBe(total)
      expect(shares.every((s) => Number.isInteger(s) && s >= 0)).toBe(true)
      // Never more than a paisa away from the exact share.
      const weightSum = sum(weights)
      if (weightSum > 0) {
        shares.forEach((s, i) => expect(Math.abs(s - (total * weights[i]!) / weightSum)).toBeLessThan(1))
      }
    }
  })

  it('a school with no students carries nothing; with no students anywhere the split is equal; no schools, no shares', () => {
    expect(allocateByWeight(900, [0, 3, 0])).toEqual([0, 900, 0])
    expect(allocateByWeight(100, [0, 0, 0])).toEqual([34, 33, 33])
    expect(allocateByWeight(100, [])).toEqual([])
    expect(allocateByWeight(0, [5, 5])).toEqual([0, 0])
  })

  it('stays exact for large amounts and refuses anything that is not whole paise', () => {
    expect(sum(allocateByWeight(900_000_000_000, [1_249, 20, 731]))).toBe(900_000_000_000)
    expect(() => allocateByWeight(10.5, [1])).toThrow(RangeError)
    expect(() => allocateByWeight(-1, [1])).toThrow(RangeError)
    expect(() => allocateByWeight(10, [1.5])).toThrow(RangeError)
    expect(() => allocateByWeight(10, [-1])).toThrow(RangeError)
  })
})

describe('margin', () => {
  it('is a share of revenue in basis points, none without revenue', () => {
    expect(marginBp(1_000_000, 850_000)).toBe(8500)
    expect(marginBp(1_000_000, 825_049)).toBe(8250)
    expect(marginBp(1_000_000, -250_000)).toBe(-2500)
    expect(marginBp(0, -5_000)).toBeNull()
  })

  it('names where it stands against the 80% target', () => {
    expect(marginBand(1_000_000, 800_000)).toBe('on_target')
    expect(marginBand(1_000_000, 799_900)).toBe('below_target')
    // Judged on the rounded figure that is shown: 79.996% reads "80.0%", so it must not say "Below target".
    expect([marginBp(1_000_000, 799_960), marginBand(1_000_000, 799_960)]).toEqual([8000, 'on_target'])
    expect([marginBp(1_000_000, 799_949), marginBand(1_000_000, 799_949)]).toEqual([7999, 'below_target'])
    expect(marginBand(1_000_000, 0)).toBe('below_target')
    expect(marginBand(1_000_000, -1)).toBe('loss')
    expect(marginBand(0, -40_000)).toBe('not_billed')
  })

  it('formats basis points', () => {
    expect(formatBp(8250)).toBe('82.5%')
    expect(formatBp(8000)).toBe('80.0%')
    expect(formatBp(-1234)).toBe('−12.3%')
    expect(formatBp(null)).toBe('—')
  })
})

describe('IST months and days', () => {
  it('reads the IST day of an instant', () => {
    expect(istDayOf(new Date('2026-09-30T18:29:59.999Z'))).toBe('2026-09-30')
    expect(istDayOf(new Date('2026-09-30T18:30:00.000Z'))).toBe('2026-10-01')
    expect(istDayStart('2026-10-01').toISOString()).toBe('2026-09-30T18:30:00.000Z')
  })

  it('knows the first and last day and the neighbours of a month', () => {
    expect(monthFirstDay('2026-02')).toBe('2026-02-01')
    expect(monthLastDay('2026-02')).toBe('2026-02-28')
    expect(monthLastDay('2028-02')).toBe('2028-02-29')
    expect(monthLastDay('2026-12')).toBe('2026-12-31')
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2026-01', -1)).toBe('2025-12')
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28')
    expect(monthsBetween('2026-08', '2026-10')).toEqual(['2026-10', '2026-09', '2026-08'])
    expect(monthsBetween('2026-11', '2026-10')).toEqual([])
  })

  it('a month has ended only once its last IST day is over', () => {
    expect(monthHasEnded('2026-09', new Date('2026-09-30T18:29:59.999Z'))).toBe(false)
    expect(monthHasEnded('2026-09', new Date('2026-09-30T18:30:00.000Z'))).toBe(true)
  })

  it('a month can be closed six hours after it ends, not before', () => {
    expect(monthCanClose('2026-09', new Date('2026-09-30T18:30:00.000Z'))).toBe(false)
    expect(monthCanClose('2026-09', new Date('2026-10-01T00:29:59.999Z'))).toBe(false)
    expect(monthCanClose('2026-09', new Date('2026-10-01T00:30:00.000Z'))).toBe(true)
  })

  it('accepts only YYYY-MM', () => {
    expect(isUsageMonth('2026-10')).toBe(true)
    for (const bad of ['2026-13', '2026-00', '2026-1', '26-10', '2026-10-01', '', null, 202610, '1999-12']) {
      expect(isUsageMonth(bad), String(bad)).toBe(false)
    }
  })
})

const facts = (over: Partial<UsageFacts> = {}): UsageFacts => ({
  day: '2026-09-30',
  students: 100,
  storageBytes: 1_000,
  storageFiles: 2,
  lifecycleState: 'live',
  monthlyPricePaise: 1_000_000,
  billable: true,
  ...over,
})

function school(over: Partial<UsageSchoolInput> & { sms?: [number, number, number] } = {}): UsageSchoolInput {
  const channels = emptyChannels()
  const [messages, costPaise, billedPaise] = over.sms ?? [0, 0, 0]
  channels.sms = { messages, costPaise, billedPaise }
  return {
    schoolId: 'school',
    name: 'School',
    subdomain: 'school',
    lifecycleState: 'live',
    isDemo: false,
    isTraining: false,
    channels,
    activeUsers: 10,
    facts: facts(),
    messageLog: { messages, costPaise, billedPaise },
    ...over,
  }
}

describe('buildUsageMonth', () => {
  it('works out revenue, cost and margin for a paying school', () => {
    // ₹10,000 subscription, 400 SMS at 25 paise billed at 30 paise, the whole ₹1,500 of infrastructure.
    const { schools } = buildUsageMonth([school({ sms: [400, 10_000, 12_000] })], 150_000)
    expect(schools[0]).toMatchObject({
      billing: 'billed',
      messages: 400,
      subscriptionPaise: 1_000_000,
      messagingBilledPaise: 12_000,
      messagingRevenuePaise: 12_000,
      revenuePaise: 1_012_000,
      messagingCostPaise: 10_000,
      infraSharePaise: 150_000,
      costPaise: 160_000,
      marginPaise: 852_000,
      marginBp: 8419,
      band: 'on_target',
      reconciled: true,
    })
  })

  it('never counts subscription revenue for the demo school, a sandbox, or before billing starts, and still shows their cost', () => {
    const { schools, totals } = buildUsageMonth(
      [
        school({
          schoolId: 'demo',
          isDemo: true,
          facts: facts({ students: 300, monthlyPricePaise: null, billable: false }),
        }),
        school({
          schoolId: 'sandbox',
          isTraining: true,
          facts: facts({ students: 0, monthlyPricePaise: null, billable: false }),
        }),
        school({ schoolId: 'draft', facts: facts({ students: 100, lifecycleState: 'draft', billable: false }) }),
        school({ schoolId: 'unrecorded', facts: null, sms: [4, 100, 120] }),
        school({ schoolId: 'paying', facts: facts({ students: 100 }) }),
      ],
      500_000,
    )
    expect(schools.map((s) => [s.schoolId, s.billing, s.subscriptionPaise, s.infraSharePaise])).toEqual([
      ['demo', 'demo', 0, 300_000],
      ['sandbox', 'training', 0, 0],
      ['draft', 'not_started', 0, 100_000],
      ['unrecorded', 'no_facts', 0, 0],
      ['paying', 'billed', 1_000_000, 100_000],
    ])
    expect(schools[0]).toMatchObject({ revenuePaise: 0, marginPaise: -300_000, marginBp: null, band: 'not_billed' })
    // What message_log says an unbilled school was billed is shown, but earns nothing: it is never invoiced.
    expect(schools[3]).toMatchObject({
      messagingBilledPaise: 120,
      messagingRevenuePaise: 0,
      revenuePaise: 0,
      costPaise: 100,
      marginPaise: -100,
      band: 'not_billed',
    })
    expect(totals.subscriptionPaise).toBe(1_000_000)
    expect(totals.revenuePaise).toBe(1_000_000)
    expect(totals.messagingBilledPaise).toBe(120)
  })

  it('the platform totals are the sums of the school rows, and all of the infrastructure cost is shared', () => {
    const inputs = [
      school({ schoolId: 'a', facts: facts({ students: 1_249 }), sms: [10, 250, 300] }),
      school({ schoolId: 'b', facts: facts({ students: 20, billable: false }), sms: [3, 77, 92] }),
      school({ schoolId: 'c', facts: facts({ students: 731, monthlyPricePaise: 1_200_000 }) }),
    ]
    const month = buildUsageMonth(inputs, 1_000_001)
    const { schools, totals } = month
    const add = (pick: (row: (typeof schools)[number]) => number) => sum(schools.map(pick))
    expect(totals.infraSharePaise).toBe(1_000_001)
    expect(month.infraUnallocatedPaise).toBe(0)
    expect(month.allocationBasis).toBe('students')
    expect(totals.revenuePaise).toBe(add((s) => s.revenuePaise))
    expect(totals.costPaise).toBe(add((s) => s.costPaise))
    expect(totals.marginPaise).toBe(add((s) => s.marginPaise))
    expect(totals.messagingCostPaise).toBe(add((s) => s.messagingCostPaise))
    expect(totals.messagingBilledPaise).toBe(add((s) => s.messagingBilledPaise))
    expect(totals.subscriptionPaise).toBe(add((s) => s.subscriptionPaise))
    expect(totals.messagingRevenuePaise).toBe(add((s) => s.messagingRevenuePaise))
    expect(totals.revenuePaise).toBe(totals.subscriptionPaise + totals.messagingRevenuePaise)
    // School b is not billed: its ₹0.92 of billed messages is in the message figures, not in revenue.
    expect(totals.messagingBilledPaise - totals.messagingRevenuePaise).toBe(92)
    expect(totals.students).toBe(2_000)
    expect(totals.messages).toBe(13)
    expect(totals.marginPaise).toBe(totals.revenuePaise - totals.costPaise)
    expect(totals.channels.sms).toEqual({ messages: 13, costPaise: 327, billedPaise: 392 })
  })

  it('with no students anywhere the cost is split equally; with no schools it stays unallocated', () => {
    const equal = buildUsageMonth(
      [school({ schoolId: 'a', facts: null }), school({ schoolId: 'b', facts: facts({ students: 0 }) })],
      101,
    )
    expect(equal.allocationBasis).toBe('equal')
    expect(equal.schools.map((s) => s.infraSharePaise)).toEqual([51, 50])
    const none = buildUsageMonth([], 101)
    expect(none).toMatchObject({ allocationBasis: 'none', infraUnallocatedPaise: 101, reconciled: true })
    expect(none.totals).toMatchObject({ schools: 0, revenuePaise: 0, costPaise: 0, marginBp: null })
  })

  it('says when a school’s recorded figures differ from the message log', () => {
    const month = buildUsageMonth(
      [
        school({ schoolId: 'a', sms: [1, 25, 30] }),
        school({ schoolId: 'b', sms: [1, 25, 30], messageLog: { messages: 1, costPaise: 50, billedPaise: 60 } }),
        // A free message (a push) the recording has not seen: the amounts agree, the count does not.
        school({ schoolId: 'c', sms: [1, 25, 30], messageLog: { messages: 2, costPaise: 25, billedPaise: 30 } }),
      ],
      0,
    )
    expect(month.schools.map((s) => s.reconciled)).toEqual([true, false, false])
    expect(month.reconciled).toBe(false)
  })
})

describe('what the console types and shows', () => {
  it('reads an amount typed in rupees as paise, exactly', () => {
    expect(parseRupeesInput('11,000')).toBe(1_100_000)
    expect(parseRupeesInput('₹ 11,000.5')).toBe(1_100_050)
    expect(parseRupeesInput('0.07')).toBe(7)
    expect(parseRupeesInput('1,00,00,000')).toBe(1_000_000_000)
    expect(parseRupeesInput('0')).toBe(0)
    for (const bad of ['', '-5', '12.345', 'abc', '1e5', '1,00,00,000.01', '10000001']) {
      expect(parseRupeesInput(bad), bad).toBeNull()
    }
  })

  it('shows paise as rupees in the Indian format, and sizes in KB, MB and GB', () => {
    expect(formatPaise(1_000_142)).toBe('₹10,001.42')
    expect(formatPaise(100_000_000)).toBe('₹10,00,000.00')
    expect(formatPaise(7)).toBe('₹0.07')
    expect(formatPaise(-20_000)).toBe('−₹200.00')
    expect(formatBytes(0)).toBe('0 KB')
    expect(formatBytes(204_800)).toBe('200 KB')
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB')
    expect(formatBytes(3 * 1024 ** 3)).toBe('3.0 GB')
  })
})
