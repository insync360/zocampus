// The one source of time for server code. Everything that needs "now", "today" or the academic year takes a Clock,
// so tests can fix the date (fixedClock) instead of depending on when they run.
//
// India has one time zone, Asia/Kolkata, at a fixed UTC+05:30 with no daylight saving, so the IST date is plain
// arithmetic and does not depend on the ICU data the Node build ships with.

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000

export interface Clock {
  /** The current instant. A new Date every call. */
  now(): Date
  /** Today's date in India (Asia/Kolkata), as YYYY-MM-DD. */
  todayIST(): string
  /** The April–March academic year a date falls in, e.g. "2026-27". A Date is read in IST. */
  academicYearOf(date: string | Date): string
}

/** A clock tests control: it stays where it is put. */
export interface FixedClock extends Clock {
  set(instant: string | Date | number): void
  advance(ms: number): void
}

/** The calendar date in India for an instant, as YYYY-MM-DD. */
export function istDateOf(instant: Date): string {
  return new Date(instant.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10)
}

const ISO_DATE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/

/** The academic year (April to March) a date falls in: 2026-04-01 → "2026-27", 2027-03-31 → "2026-27". */
export function academicYearOf(date: string | Date): string {
  const iso = typeof date === 'string' ? date : istDateOf(date)
  const match = ISO_DATE.exec(iso)
  // The round trip rejects dates that don't exist (30 February, 31 April), which Date would roll over.
  if (!match || new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) !== iso) {
    throw new Error(`academicYearOf expects a YYYY-MM-DD date, got "${iso}"`)
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const start = month >= 4 ? year : year - 1
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`
}

function clockFrom(nowMs: () => number): Clock {
  return {
    now: () => new Date(nowMs()),
    todayIST: () => istDateOf(new Date(nowMs())),
    academicYearOf,
  }
}

export const systemClock: Clock = clockFrom(() => Date.now())

function toMs(instant: string | Date | number): number {
  const ms = instant instanceof Date ? instant.getTime() : typeof instant === 'number' ? instant : Date.parse(instant)
  if (Number.isNaN(ms)) throw new Error(`Invalid instant: ${String(instant)}`)
  return ms
}

export function fixedClock(instant: string | Date | number): FixedClock {
  let current = toMs(instant)
  return {
    ...clockFrom(() => current),
    set: (next) => {
      current = toMs(next)
    },
    advance: (ms) => {
      current += ms
    },
  }
}
