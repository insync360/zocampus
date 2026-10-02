// Stable ids for seed rows, so re-running a seed updates the same rows instead of adding new ones.
//
// They keep the UUID v7 layout (version and variant bits, a 48-bit millisecond timestamp first) so they look and
// sort like every other id: the timestamp is fixed (the start of the 2026-27 academic year) and the remaining bits
// come from sha256 of the school and record key instead of a random source.
import { createHash } from 'node:crypto'

const SEED_EPOCH_MS = Date.UTC(2026, 3, 1) // 1 April 2026

export function seedId(schoolKey: string, recordKey: string): string {
  const bytes = createHash('sha256').update(`school-os-seed:${schoolKey}:${recordKey}`).digest().subarray(0, 16)
  const high = Math.floor(SEED_EPOCH_MS / 2 ** 16)
  bytes[0] = (high >>> 24) & 0xff
  bytes[1] = (high >>> 16) & 0xff
  bytes[2] = (high >>> 8) & 0xff
  bytes[3] = high & 0xff
  bytes[4] = (SEED_EPOCH_MS >>> 8) & 0xff
  bytes[5] = SEED_EPOCH_MS & 0xff
  bytes[6] = (bytes[6]! & 0x0f) | 0x70 // version 7
  bytes[8] = (bytes[8]! & 0x3f) | 0x80 // variant 10xx
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
