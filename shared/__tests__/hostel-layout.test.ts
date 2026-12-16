// Hostel layout rules (Task 3): the quick floor setup and the labels new beds get.
import { describe, expect, it } from 'vitest'
import { bedLabelStyleOf, nextBedLabels, quickFloorRooms, quickRoomsBody, roomPatchBody, wardensBody } from '../hostel'

describe('quickFloorRooms', () => {
  it('numbers 12 rooms from 101 with 4 lettered beds each', () => {
    const rooms = quickFloorRooms({ count: 12, bedsPerRoom: 4, startNumber: 101, bedLabels: 'letters' })
    expect(rooms.map((r) => r.number)).toEqual([
      '101',
      '102',
      '103',
      '104',
      '105',
      '106',
      '107',
      '108',
      '109',
      '110',
      '111',
      '112',
    ])
    for (const room of rooms) expect(room.beds).toEqual(['A', 'B', 'C', 'D'])
  })

  it('numbers beds 1..n when asked', () => {
    expect(quickFloorRooms({ count: 1, bedsPerRoom: 3, startNumber: 1, bedLabels: 'numbers' })).toEqual([
      { number: '1', beds: ['1', '2', '3'] },
    ])
  })

  it('goes up to 60 rooms of 20 beds (A..T, 1..20)', () => {
    const rooms = quickFloorRooms({ count: 60, bedsPerRoom: 20, startNumber: 1, bedLabels: 'letters' })
    expect(rooms).toHaveLength(60)
    expect(rooms[0]!.beds.at(-1)).toBe('T')
    expect(quickFloorRooms({ count: 1, bedsPerRoom: 20, startNumber: 1, bedLabels: 'numbers' })[0]!.beds.at(-1)).toBe(
      '20',
    )
  })

  it('refuses a count outside 1-60 and beds outside 1-20', () => {
    expect(() => quickFloorRooms({ count: 0, bedsPerRoom: 4, startNumber: 101, bedLabels: 'letters' })).toThrow()
    expect(() => quickFloorRooms({ count: 61, bedsPerRoom: 4, startNumber: 101, bedLabels: 'letters' })).toThrow()
    expect(() => quickFloorRooms({ count: 2, bedsPerRoom: 0, startNumber: 101, bedLabels: 'letters' })).toThrow()
    expect(() => quickFloorRooms({ count: 2, bedsPerRoom: 21, startNumber: 101, bedLabels: 'letters' })).toThrow()
    expect(() => quickFloorRooms({ count: 1.5, bedsPerRoom: 4, startNumber: 101, bedLabels: 'letters' })).toThrow()
  })
})

describe('nextBedLabels', () => {
  it('continues the letters after the ones in use', () => {
    expect(nextBedLabels(['A', 'B'], 2, 'letters')).toEqual(['C', 'D'])
  })

  it('fills gaps and skips labels already taken', () => {
    expect(nextBedLabels(['A', 'C'], 2, 'letters')).toEqual(['B', 'D'])
    expect(nextBedLabels(['1', '2', '4'], 2, 'numbers')).toEqual(['3', '5'])
  })

  it('gives nothing for 0 and refuses to run past 20 beds', () => {
    expect(nextBedLabels(['A'], 0, 'letters')).toEqual([])
    const all = nextBedLabels([], 20, 'letters')
    expect(all).toHaveLength(20)
    expect(() => nextBedLabels(all, 1, 'letters')).toThrow()
  })

  it('reads the style of the beds a room has', () => {
    expect(bedLabelStyleOf(['1', '2'])).toBe('numbers')
    expect(bedLabelStyleOf(['A', '2'])).toBe('letters')
    expect(bedLabelStyleOf([])).toBe('letters')
  })
})

describe('bodies', () => {
  it('a quick floor takes letters by default and the same limits', () => {
    expect(quickRoomsBody.parse({ count: 12, bedsPerRoom: 4, startNumber: 101 }).bedLabels).toBe('letters')
    expect(quickRoomsBody.safeParse({ count: 61, bedsPerRoom: 4, startNumber: 101 }).success).toBe(false)
  })

  it('a room patch needs something to change, and an empty note clears it', () => {
    expect(roomPatchBody.safeParse({}).success).toBe(false)
    expect(roomPatchBody.parse({ notes: '' }).notes).toBeNull()
    expect(roomPatchBody.parse({ notes: '  Fan broken ' }).notes).toBe('Fan broken')
    expect(roomPatchBody.safeParse({ bedCount: 21 }).success).toBe(false)
  })

  it('wardens are each listed once', () => {
    const id = '01890000-0000-7000-8000-000000000001'
    expect(wardensBody.safeParse({ staffIds: [id, id] }).success).toBe(false)
    expect(wardensBody.parse({ staffIds: [] }).staffIds).toEqual([])
  })
})
