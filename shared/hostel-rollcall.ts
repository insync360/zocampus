// Hostel night roll call (Dec 2026; docs/superpowers/specs/2026-12-16-hostel-design.md "Night roll call"): the contract
// shared by the API, the website and the warden's phone app, and the pure time rules all three apply.
//
// - One register per building per night. A night is named by its evening's date: anything before 06:00 IST belongs to
//   the night before (nightOf). The warden may take and change a night's roll call until 06:00 IST the next morning
//   (wardenCanEdit); after that only the admin corrects it, with a reason.
// - The phone takes marks offline and sends them later (Task 11's outbox). It says when the marks were recorded
//   (recordedAt): a write recorded inside the warden's window is accepted even if it arrives after 06:00, as long as it
//   arrives within LATE_SYNC_MS of the cutoff and the admin has not corrected that night (wardenWriteTime).
// - Marks: present, absent, away_permitted ("Away with permission", with a note), and on_leave, which only the server
//   sets (a boarder on approved student leave that date is never markable absent or away).
// - Pure: no DOM, no Node.
import { z } from 'zod'

// ── Values (as migration 0053's CHECKs) ──────────────────────────────────────────────────────────────────────────────

export const ROLLCALL_MARKS = ['present', 'absent', 'on_leave', 'away_permitted'] as const
export type RollcallMark = (typeof ROLLCALL_MARKS)[number]
/** The marks a person sends: on_leave is the server's (from approved leave). */
export const SENT_MARKS = ['present', 'absent', 'away_permitted'] as const
export type SentMark = (typeof SENT_MARKS)[number]
export const ROLLCALL_STATUSES = ['open', 'submitted'] as const
export type RollcallStatus = (typeof ROLLCALL_STATUSES)[number]

/** A mark's note (required for away_permitted), and a correction's reason. */
export const ROLLCALL_NOTE_MAX = 200
export const ROLLCALL_REASON_MAX = 500
/** The most marks one write carries (a building's boarders). */
export const ROLLCALL_MARKS_MAX = 1000

/** How long after a night's 06:00 cutoff a write recorded before it is still taken (an offline phone syncing late). */
export const LATE_SYNC_MS = 24 * 60 * 60 * 1000
/** How far ahead of the server's clock a phone's recordedAt may be (its clock running fast); later is refused. */
export const CLOCK_SKEW_MS = 5 * 60 * 1000

/**
 * The roll call's own refusals. rollcall_closed (409): the warden's window for that night is over (or the write was
 * recorded after it). rollcall_corrected (409): the admin has corrected that night, so a late sync from a phone can't
 * change it. rollcall_not_open (409): that night hasn't started yet. note_required (422): away_permitted without a
 * note. reason_required (422): a correction without a reason.
 */
export const ROLLCALL_ERRORS = [
  'rollcall_closed',
  'rollcall_corrected',
  'rollcall_not_open',
  'note_required',
  'reason_required',
] as const

// ── Time rules ───────────────────────────────────────────────────────────────────────────────────────────────────────

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const SIX_HOURS_MS = 6 * 60 * 60 * 1000
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** The night an instant belongs to: its IST date, except before 06:00 IST it is the previous date. */
export function nightOf(nowIST: Date): string {
  return new Date(nowIST.getTime() + IST_OFFSET_MS - SIX_HOURS_MS).toISOString().slice(0, 10)
}

function nightMs(night: string): number {
  if (!ISO_DATE.test(night)) throw new RangeError(`a night is a YYYY-MM-DD date, got "${night}"`)
  const ms = Date.parse(`${night}T00:00:00Z`)
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== night) {
    throw new RangeError(`no such date: "${night}"`)
  }
  return ms
}

/** When a night starts: 06:00 IST on its date (the first instant nightOf names it). */
export function nightStartOf(night: string): Date {
  return new Date(nightMs(night) - IST_OFFSET_MS + SIX_HOURS_MS)
}

/** The warden's cutoff: 06:00 IST on the next date. */
export function nightCutoffOf(night: string): Date {
  return new Date(nightStartOf(night).getTime() + DAY_MS)
}

/** Whether the warden may still take or change the night's roll call: until 06:00 IST on the next date. */
export function wardenCanEdit(night: string, nowIST: Date): boolean {
  return nowIST.getTime() < nightCutoffOf(night).getTime()
}

export type WardenWriteTime =
  | {
      ok: true
      /** When the marks count as made: the phone's recordedAt (never later than now), or now. */
      at: Date
      /** Arrived after the cutoff, recorded before it (an offline phone). */
      late: boolean
    }
  | { ok: false; code: 'rollcall_closed' | 'rollcall_not_open' | 'bad_request'; message: string }

/**
 * Judges a warden's write for `night` arriving at `now`, recorded on the phone at `recordedAt` (an ISO instant; absent
 * for a write made online). The phone's time is trusted only inside bounds: not more than CLOCK_SKEW_MS after now
 * (then it is now), not before the night started, and a write recorded after the cutoff, or arriving more than
 * LATE_SYNC_MS after it, is closed.
 */
export function wardenWriteTime(night: string, now: Date, recordedAt?: string | null): WardenWriteTime {
  const start = nightStartOf(night).getTime()
  const cutoff = nightCutoffOf(night).getTime()
  let at = now.getTime()
  if (recordedAt) {
    const recorded = Date.parse(recordedAt)
    if (Number.isNaN(recorded)) return { ok: false, code: 'bad_request', message: 'recordedAt is not a time.' }
    if (recorded > at + CLOCK_SKEW_MS) {
      return { ok: false, code: 'bad_request', message: "recordedAt is in the future: check the phone's clock." }
    }
    at = Math.min(recorded, at)
  }
  if (at < start) {
    return recordedAt
      ? { ok: false, code: 'bad_request', message: 'These marks were recorded before that night started.' }
      : { ok: false, code: 'rollcall_not_open', message: "That night's roll call hasn't started yet." }
  }
  if (at >= cutoff) {
    return { ok: false, code: 'rollcall_closed', message: "That night's roll call closed at 6 am: ask the admin." }
  }
  const late = now.getTime() >= cutoff
  if (late && now.getTime() - cutoff > LATE_SYNC_MS) {
    return { ok: false, code: 'rollcall_closed', message: 'These marks arrived too late to count: ask the admin.' }
  }
  return { ok: true, at: new Date(at), late }
}

// ── Bodies ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const note = z.string().trim().min(1).max(ROLLCALL_NOTE_MAX)

/** One boarder's mark as a person sends it. away_permitted needs a note (422 note_required). */
export const sentMark = z
  .strictObject({ studentId: z.uuid(), mark: z.enum(SENT_MARKS), note: note.optional() })
  .refine((m) => m.mark !== 'away_permitted' || m.note !== undefined, {
    message: 'Say why the boarder is away (1-200 characters).',
    path: ['note'],
  })

const marksList = z
  .array(sentMark)
  .max(ROLLCALL_MARKS_MAX)
  .refine((ms) => new Set(ms.map((m) => m.studentId)).size === ms.length, 'each boarder once')

/**
 * PUT /v1/hostel/rollcalls/:buildingId/:night: the warden's marks (any subset of the boarders; the rest keep theirs),
 * and submit to close the register (it stays changeable until the cutoff). clientId names this write on the phone:
 * the same clientId again is a replay and changes nothing. recordedAt: when the phone recorded it (offline).
 */
export const rollcallMarksBody = z.strictObject({
  marks: marksList,
  submit: z.boolean(),
  clientId: z.uuid(),
  recordedAt: z.iso.datetime({ offset: true }).optional(),
})
export type RollcallMarksInput = z.input<typeof rollcallMarksBody>

/** POST /v1/hostel/rollcalls/:buildingId/:night/correct: the admin's change, with a reason (422 reason_required). */
export const rollcallCorrectBody = z.strictObject({
  marks: marksList.refine((ms) => ms.length > 0, 'at least one mark'),
  reason: z.string().trim().min(1).max(ROLLCALL_REASON_MAX),
})
export type RollcallCorrectInput = z.input<typeof rollcallCorrectBody>

/** GET /v1/hostel/rollcalls?night= (tonight by default). */
export const rollcallSummaryQuery = z.strictObject({ night: z.iso.date().optional() })

// ── Responses ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A boarder on a night's list: what roll call needs, nothing else of the student's file. */
export interface ApiRollcallBoarder {
  studentId: string
  name: string
  /** "7-A", or "" with no class this year. */
  classLabel: string
  roomNumber: string
  bedLabel: string
  /** null: not marked yet. */
  mark: RollcallMark | null
  note: string | null
  /** On approved student leave that date: shown as on leave, never markable absent or away. */
  onLeave: boolean
  /** The primary guardian (else the first linked), for night emergencies; null with none. */
  guardian: { name: string; phone: string } | null
  /**
   * School-wide readers only (never a warden): the mark came from a phone that synced after the night's 06:00 cutoff
   * (recorded before it, received after).
   */
  syncedLate?: boolean
}

export interface ApiRollcallFloor {
  floorId: string
  name: string
  boarders: ApiRollcallBoarder[]
}

/** One building's roll call for one night (GET, and the answer to a PUT or a correction). */
export interface ApiRollcall {
  buildingId: string
  buildingName: string
  night: string
  /** not_taken: nothing recorded yet. */
  status: RollcallStatus | 'not_taken'
  submittedAt: string | null
  submittedByName: string | null
  /** Whether the warden can still change it (until 06:00 IST next morning). */
  wardenCanEdit: boolean
  /** Whether the admin has corrected it. */
  corrected: boolean
  floors: ApiRollcallFloor[]
  /** School-wide readers only (the office; never a warden): every correction, newest first. */
  corrections?: ApiRollcallCorrection[]
}

/** One boarder changed by an admin correction (append-only history). */
export interface ApiRollcallCorrection {
  studentId: string
  name: string
  beforeMark: RollcallMark | null
  afterMark: RollcallMark
  reason: string
  correctedByName: string
  correctedAt: string
}

/** The answer to a PUT: the roll call, plus what the write did. */
export interface ApiRollcallWrite extends ApiRollcall {
  /** The same clientId came before: nothing changed. */
  replayed: boolean
  /** Marks not applied because a newer one (recorded later) was already in. */
  stale: string[]
}

export interface RollcallCounts {
  boarders: number
  present: number
  absent: number
  onLeave: number
  away: number
  unmarked: number
}

/** A building's line in the night's overview (GET /v1/hostel/rollcalls). */
export interface ApiRollcallBuildingSummary {
  buildingId: string
  buildingName: string
  status: RollcallStatus | 'not_taken'
  submittedAt: string | null
  counts: RollcallCounts
  absentees: { studentId: string; name: string; roomNumber: string; bedLabel: string }[]
}

export interface ApiRollcallSummary {
  night: string
  /** The school's "roll call expected by" time, HH:MM IST (schools.settings.hostel.rollcallBy; 22:00 by default). */
  rollcallBy: string
  buildings: ApiRollcallBuildingSummary[]
}

/** Counts a night's list. */
export function countMarks(boarders: readonly Pick<ApiRollcallBoarder, 'mark' | 'onLeave'>[]): RollcallCounts {
  const counts: RollcallCounts = { boarders: boarders.length, present: 0, absent: 0, onLeave: 0, away: 0, unmarked: 0 }
  for (const b of boarders) {
    if (b.mark === 'present') counts.present++
    else if (b.mark === 'absent') counts.absent++
    else if (b.mark === 'on_leave' || (b.mark === null && b.onLeave)) counts.onLeave++
    else if (b.mark === 'away_permitted') counts.away++
    else counts.unmarked++
  }
  return counts
}

// ── "Roll call expected by" (schools.settings.hostel.rollcallBy) ────────────────────────────────────────────────────

/** When a night's roll call is expected by, unless the admin sets another time. */
export const ROLLCALL_BY_DEFAULT = '22:00'
const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/

/** An evening or night time: 17:00 to 23:59, or 00:00 to 05:59 (after midnight, still that night). */
export function isRollcallBy(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const m = HH_MM.exec(value)
  if (!m) return false
  const hour = Number(m[1])
  return hour >= 17 || hour < 6
}

/** The school's time from its settings JSON (schools.settings), the default when unset or not a valid time. */
export function rollcallByOf(settings: unknown): string {
  const hostel = (settings as { hostel?: { rollcallBy?: unknown } } | null)?.hostel
  return isRollcallBy(hostel?.rollcallBy) ? hostel.rollcallBy : ROLLCALL_BY_DEFAULT
}

/** The instant a night's roll call is expected by: that time IST on the night's date (before 06:00: the next date). */
export function rollcallDeadlineOf(night: string, rollcallBy: string): Date {
  const [h, m] = (isRollcallBy(rollcallBy) ? rollcallBy : ROLLCALL_BY_DEFAULT).split(':').map(Number) as [
    number,
    number,
  ]
  const minutes = h * 60 + m
  const sinceStart = (minutes - 6 * 60 + 24 * 60) % (24 * 60)
  return new Date(nightStartOf(night).getTime() + sinceStart * 60 * 1000)
}

/** PUT /v1/hostel/rollcall-settings: the admin's "roll call expected by" time. */
export const rollcallSettingsBody = z.strictObject({
  rollcallBy: z.string().refine(isRollcallBy, 'Pick a time between 5 pm and 6 am (HH:MM).'),
})
export type RollcallSettingsInput = z.input<typeof rollcallSettingsBody>
export interface ApiRollcallSettings {
  rollcallBy: string
}

// ── The parent's hostel line (GET /v1/hostel/children/:studentId, hostel.child.view, own children) ─────────────────

/** Where the parent's own child sleeps now; null when the child is not a current boarder. Nothing else of the hostel. */
export interface ApiHostelChildLine {
  hostel: { buildingName: string; roomNumber: string; bedLabel: string } | null
}
