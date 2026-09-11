// Deterministic helpers for generating fixtures. Same seed → same school every reload.

export function createRng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T,>(arr: readonly T[]): T => arr[Math.floor(next() * arr.length)],
    chance: (p: number) => next() < p,
    /** Roughly normal (mean 0, sd 1). */
    normal: () => (next() + next() + next() + next() - 2) * 1.73,
  }
}

export type Rng = ReturnType<typeof createRng>

const pad = (n: number) => String(n).padStart(2, '0')

export function toISO(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function fromISO(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function addDays(iso: string, n: number): string {
  const d = fromISO(iso)
  d.setDate(d.getDate() + n)
  return toISO(d)
}

/** 0 = Sunday … 6 = Saturday */
export function weekdayOf(iso: string): number {
  return fromISO(iso).getDay()
}

/** The last `count` school days (Mon–Sat, not holidays) ending on `endISO`, oldest first. */
export function schoolDaysBack(endISO: string, count: number, holidays: Set<string>): string[] {
  const days: string[] = []
  let cursor = endISO
  while (days.length < count) {
    if (weekdayOf(cursor) !== 0 && !holidays.has(cursor)) days.push(cursor)
    cursor = addDays(cursor, -1)
  }
  return days.reverse()
}

export const round100 = (n: number) => Math.round(n / 100) * 100

export const sum = (items: { amount: number }[]) => items.reduce((s, i) => s + i.amount, 0)
