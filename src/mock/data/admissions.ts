// Admissions fixtures (Prompt 25): details for the live enquiries, the season's closed enquiries (analytics only),
// waitlists and RTE seats. Fixed seed, so every reload is identical.
import type { ArchivedEnquiry, Enquiry, EnquirySource, EnquiryStage } from '../types'
import { enquiries } from './comms'
import { addDays, createRng } from './util'

const rng = createRng(2525)

/** Staff who handle enquiries: the admissions counsellor, and the office administrator for walk-ins. */
export const COUNSELLOR_IDS = ['stf-divya', 'stf-ramesh']

export const LOST_REASONS = ['Chose another school', 'Fees too high', 'Distance or transport', 'No seat in the class', 'Moved city', 'No response']

/** The same checklist as the seed enquiries. */
export const ENQUIRY_DOCUMENTS = ['Birth certificate', 'Transfer certificate', 'Previous report card', 'Aadhaar card', 'Passport photos']

/** Seats per section. The console's section strengths run 34–44. */
export const SEATS_PER_SECTION = 45

/** Families waiting for a seat, by class. */
export const WAITLIST: Record<string, number> = { '1': 6, '2': 2, '5': 3, '9': 4 }

/** RTE students per class. RTE seats are 25% of each class's seats in Classes 1–8 (the Act covers ages 6–14). */
export const RTE_FILLED: Record<string, number> = { '1': 31, '2': 30, '3': 29, '4': 31, '5': 28, '6': 30, '7': 27, '8': 36 }

// ── Details for the seed enquiries (merged by the selectors; store values win) ──
const FOLLOW_UP_TIMES = ['10:00', '11:30', '15:00', '16:30']

/** Earliest birth date for a class: Class 1 children were born June 2019 – May 2020. */
function dobFrom(cls: string) {
  const n = cls === 'LKG' ? -1 : cls === 'UKG' ? 0 : Number(cls)
  return `${2020 - n}-06-01`
}

const ASSESSMENTS: Record<string, Partial<Enquiry>> = {
  'enq-17': { testSlot: '2026-09-12T10:00' },
  'enq-18': { testSlot: '2026-09-12T11:30' },
  'enq-19': { testSlot: '2026-09-15T10:00' },
  'enq-20': { testSlot: '2026-09-03T10:00', testResult: 'Cleared: reads fluently, confident with numbers' },
  'enq-21': { testSlot: '2026-09-04T11:00', testResult: 'Cleared' },
  'enq-22': { testSlot: '2026-08-26T10:00', testResult: 'Cleared' },
  'enq-23': { testSlot: '2026-08-27T10:30', testResult: 'Cleared' },
}

/** Child's date of birth and gender, follow-up times, assessment slots, and why the two lost enquiries were lost. */
export const ENQUIRY_EXTRAS: Record<string, Partial<Enquiry>> = Object.fromEntries(
  enquiries.map((e, i): [string, Partial<Enquiry>] => [
    e.id,
    {
      childDob: addDays(dobFrom(e.classApplying), rng.int(0, 364)),
      childGender: i % 2 === 0 ? 'M' : 'F',
      followUpTime: rng.pick(FOLLOW_UP_TIMES),
      ...ASSESSMENTS[e.id],
      // Their notes say the parent chose a school closer to home.
      ...(e.stage === 'lost' ? { lostReason: 'Distance or transport', lostFromStage: 'contacted' as const } : {}),
    },
  ]),
)

// ── The season so far: closed enquiries from 1 Jun to 23 Aug ───────────────────
const SOURCE_WEIGHTS: [EnquirySource, number][] = [['website', 30], ['walk-in', 22], ['referral', 20], ['phone', 14], ['whatsapp', 14]]
const LOST_AT: [EnquiryStage, number][] = [['new', 14], ['contacted', 30], ['visit', 22], ['applied', 14], ['test', 12], ['offered', 8]]
const REASON_WEIGHTS: [string, number][] = [
  ['Chose another school', 30], ['Fees too high', 22], ['Distance or transport', 18], ['No response', 16], ['No seat in the class', 8], ['Moved city', 6],
]

function weighted<T>(items: [T, number][]): T {
  let r = rng.next() * items.reduce((s, [, w]) => s + w, 0)
  for (const [value, w] of items) if ((r -= w) < 0) return value
  return items[0][0]
}

/** The admissions season opened on this day (Analytics counts from it). */
export const SEASON_START = '2026-06-01'

/** About 15 a week in June, tapering to 8 by August. About a third were admitted. Analytics only; not on the board. */
export const admissionsArchive: ArchivedEnquiry[] = []
for (let week = 0; week < 12; week++) {
  const weekStart = addDays(SEASON_START, week * 7)
  const count = Math.max(4, Math.round(15 - week * 0.6 + rng.normal() * 1.5))
  for (let n = 0; n < count; n++) {
    const admitted = rng.chance(0.34)
    admissionsArchive.push({
      id: `arc-${admissionsArchive.length + 1}`,
      classApplying: String(rng.int(1, 10)),
      source: weighted(SOURCE_WEIGHTS),
      counsellorId: rng.chance(0.75) ? 'stf-divya' : 'stf-ramesh',
      createdOn: addDays(weekStart, rng.int(0, 5)),
      reached: admitted ? 'admitted' : weighted(LOST_AT),
      outcome: admitted ? 'admitted' : 'lost',
      lostReason: admitted ? undefined : weighted(REASON_WEIGHTS),
    })
  }
}
