// UUID v7 (RFC 9562): a 48-bit Unix millisecond timestamp followed by random bits.
//
// Why v7, generated in the app:
// - Ids sort by creation time, so new rows land at the end of the primary-key index instead of at random pages
//   (v4), which keeps inserts into big tables such as attendance_marks and ledger_entries cheap.
// - Postgres 16 (our RDS version) has no uuidv7() function (it arrives in Postgres 18), and an extension is not
//   worth it for 20 lines.
// - The app knows a row's id before it writes it, which offline queues and idempotent retries need.
// Node 22's crypto has randomUUID() (v4) only, hence this helper. The timestamp comes from the caller's clock.
import { randomBytes } from 'node:crypto'

export function uuidv7(ms: number = Date.now()): string {
  const bytes = randomBytes(16)
  // 48-bit big-endian timestamp. Split, because bit operations in JS are 32-bit.
  const high = Math.floor(ms / 2 ** 16)
  bytes[0] = (high >>> 24) & 0xff
  bytes[1] = (high >>> 16) & 0xff
  bytes[2] = (high >>> 8) & 0xff
  bytes[3] = high & 0xff
  bytes[4] = (ms >>> 8) & 0xff
  bytes[5] = ms & 0xff
  bytes[6] = (bytes[6]! & 0x0f) | 0x70 // version 7
  bytes[8] = (bytes[8]! & 0x3f) | 0x80 // variant 10xx
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

let lastOrderedMs = 0

/**
 * A UUID v7 that sorts after every one this process made before: when the clock hasn't moved on (the same
 * millisecond, or a fixed test clock) its timestamp is the previous one plus 1 ms. For ids whose order must follow the
 * order they were issued in (document upload ids), at the cost of timestamps up to a few ms ahead under bursts.
 */
export function orderedUuidv7(ms: number): string {
  lastOrderedMs = Math.max(ms, lastOrderedMs + 1)
  return uuidv7(lastOrderedMs)
}

/** The creation time, in Unix milliseconds, of a UUID v7. */
export function uuidv7Timestamp(id: string): number {
  return parseInt(id.replace(/-/g, '').slice(0, 12), 16)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function isUuid(value: string): boolean {
  return UUID.test(value)
}
