import { describe, expect, it } from 'vitest'
import { isUuid, orderedUuidv7, uuidv7, uuidv7Timestamp } from '../lib/uuid'

describe('uuidv7', () => {
  it('produces an RFC 9562 version 7 UUID', () => {
    const id = uuidv7()
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(isUuid(id)).toBe(true)
  })

  it('carries the millisecond timestamp in the first 48 bits', () => {
    const ms = Date.parse('2026-10-02T10:00:00.123Z')
    const id = uuidv7(ms)
    expect(
      id.startsWith(
        ms
          .toString(16)
          .padStart(12, '0')
          .replace(/^(.{8})/, '$1-'),
      ),
    ).toBe(true)
    expect(uuidv7Timestamp(id)).toBe(ms)
  })

  it('sorts by creation time across milliseconds', () => {
    const a = uuidv7(1_000)
    const b = uuidv7(1_001)
    const c = uuidv7(2_000_000_000_000)
    expect([c, a, b].sort()).toEqual([a, b, c])
  })

  it('is unique within one millisecond', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => uuidv7(5_000)))
    expect(ids.size).toBe(1000)
  })
})

describe('isUuid', () => {
  it('accepts any RFC 4122/9562 UUID, upper or lower case', () => {
    expect(isUuid('6f9619ff-8b86-4d01-b42d-00c04fc964ff')).toBe(true)
    expect(isUuid('6F9619FF-8B86-4D01-B42D-00C04FC964FF')).toBe(true)
  })

  it('rejects anything else', () => {
    expect(isUuid('not-a-uuid')).toBe(false)
    expect(isUuid('6f9619ff8b864d01b42d00c04fc964ff')).toBe(false)
    expect(isUuid('6f9619ff-8b86-4d01-b42d-00c04fc964ff ')).toBe(false)
    expect(isUuid('')).toBe(false)
  })
})

describe('orderedUuidv7', () => {
  it('sorts in the order issued, even within one millisecond (a fixed clock)', () => {
    const ids = Array.from({ length: 50 }, () => orderedUuidv7(1_790_000_000_000))
    expect([...ids].sort()).toEqual(ids)
    expect(new Set(ids).size).toBe(50)
  })
})
