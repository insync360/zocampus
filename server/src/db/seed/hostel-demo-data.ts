// The demo school's hostel sample (Hostel Task 13): the layout, the fee categories, the warden and the boarders'
// counts. Everything here has a key, and the seed turns each key into a fixed id (seedId), so a re-seed updates the
// same rows. No real person: the warden is one of the demo school's own (fake) staff.
import type { HostelGender } from '../hostel-schema'

export interface DemoRoom {
  number: string
  beds: number
}
export interface DemoFloor {
  key: string
  name: string
  rooms: DemoRoom[]
}
export interface DemoBuilding {
  key: string
  name: string
  gender: Exclude<HostelGender, 'any'>
  /** The building's one hostel fee category for the current year (amount in paise). */
  category: { name: string; amountPaise: number }
  /** How many boarders live here (taken from the demo school's students of the matching gender). */
  boarders: number
  floors: DemoFloor[]
}

const rooms = (first: number, count: number, beds: number, odd: Record<number, number> = {}): DemoRoom[] =>
  Array.from({ length: count }, (_, i) => ({ number: String(first + i), beds: odd[first + i] ?? beds }))

export const HOSTEL_DEMO_BUILDINGS: DemoBuilding[] = [
  {
    key: 'block-a',
    name: 'Boys Block A',
    gender: 'boys',
    category: { name: 'Boys Block A: 4-bed room', amountPaise: 6_000_000 },
    boarders: 40,
    floors: [
      { key: 'f1', name: 'First floor', rooms: rooms(101, 12, 4) },
      { key: 'f2', name: 'Second floor', rooms: rooms(201, 12, 4) },
    ],
  },
  {
    key: 'block-b',
    name: 'Girls Block B',
    gender: 'girls',
    category: { name: 'Girls Block B: 4-bed room', amountPaise: 6_500_000 },
    boarders: 30,
    // Room 110 is the one 6-bed dormitory.
    floors: [{ key: 'f1', name: 'Ground floor', rooms: rooms(101, 10, 4, { 110: 6 }) }],
  },
]

/** The beds a layout makes. */
export const demoBedCount = (buildings: readonly DemoBuilding[]): number =>
  buildings.reduce((n, b) => n + b.floors.reduce((m, f) => m + f.rooms.reduce((k, r) => k + r.beds, 0), 0), 0)

/** Bed labels in a room: A, B, C ... */
export const bedLabel = (i: number): string => String.fromCharCode(65 + i)

/** Block A's warden: one of the demo school's staff (a non-teaching colleague with a made-up phone and email). */
export const WARDEN = { staffName: 'Mahesh Patil', building: 'block-a' } as const

/** Boarders' stays begin on this day (before the demo school's "today", 3 Oct 2026). */
export const STAY_FROM = '2026-06-01'

/** Students who are never boarders (admission numbers): the demo parent's own children, so the parent scripts stay as written. */
export const NOT_BOARDERS = ['APS-2017-0412', 'APS-2021-0873'] as const

/** Last night's roll call at Block A: how many are absent, and the one away with permission (and its note). */
export const ROLLCALL_ABSENT_AT = [11, 23] // by position among Block A's boarders
export const ROLLCALL_AWAY_AT = 5
export const ROLLCALL_AWAY_NOTE = 'Home for a cousin’s wedding; parent called the warden'
