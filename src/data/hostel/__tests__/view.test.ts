import { describe, expect, it } from 'vitest'
import type { ApiHostelBed, ApiHostelBuilding, ApiHostelFloor, ApiHostelRoom } from '@shared/hostel'
import { occupancyOf } from '../view'

const bed = (id: string, filled = false, status: ApiHostelBed['status'] = 'in_use'): ApiHostelBed => ({
  id,
  label: id,
  status,
  position: 0,
  current: filled ? { allotmentId: `a-${id}`, studentId: `s-${id}`, name: 'Asha', classLabel: '9-A' } : null,
})
const room = (id: string, beds: ApiHostelBed[], kind: ApiHostelRoom['kind'] = 'bedroom'): ApiHostelRoom => ({
  id,
  number: id,
  kind,
  feeCategoryId: null,
  ac: false,
  attachedBath: false,
  notes: null,
  status: 'in_use',
  beds,
})
const floor = (rooms: ApiHostelRoom[]): ApiHostelFloor => ({ id: 'f', name: 'Ground', position: 0, rooms })
const building = (floors: ApiHostelFloor[]): ApiHostelBuilding => ({
  id: 'b',
  name: 'Block A',
  gender: 'boys',
  active: true,
  position: 0,
  wardens: [],
  floors,
})

describe('occupancyOf', () => {
  it('counts the in-use beds of bedrooms and the ones with a boarder', () => {
    const f = floor([room('101', [bed('A', true), bed('B'), bed('C', true)]), room('102', [bed('A')])])
    expect(occupancyOf(f)).toEqual({ beds: 4, filled: 2 })
  })

  it('leaves out-of-order beds, and the beds of rooms that are not bedrooms', () => {
    const f = floor([
      room('101', [bed('A', true), bed('B', false, 'out_of_order')]),
      room('102', [bed('A', true)], 'store'),
      room('103', [bed('A')], 'sick'),
    ])
    expect(occupancyOf(f)).toEqual({ beds: 1, filled: 1 })
  })

  it('adds up a building from its floors, and is zero when empty', () => {
    const b = building([floor([room('101', [bed('A', true)])]), floor([room('201', [bed('A'), bed('B')])])])
    expect(occupancyOf(b)).toEqual({ beds: 3, filled: 1 })
    expect(occupancyOf(building([]))).toEqual({ beds: 0, filled: 0 })
  })
})
