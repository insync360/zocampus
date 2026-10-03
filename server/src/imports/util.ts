// Small helpers for the import commits.

/** The array in pieces of at most `size` (bulk inserts stay under Postgres's 65,535 parameters per statement). */
export function* chunked<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size)
}

/**
 * Hands out a series from its next number ("APS-2026-0042", then "APS-2026-0043" ...), keeping the width, as
 * nextInSeries would for each one in turn without rescanning every number each time.
 */
export function counter(first: string, prefix: string): () => string {
  const digits = first.slice(prefix.length)
  const width = digits.length
  let next = Number(digits)
  return () => `${prefix}${String(next++).padStart(width, '0')}`
}
