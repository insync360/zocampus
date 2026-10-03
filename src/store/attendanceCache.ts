// The client cache for attendance registers from the API (Prompt 13, docs/backend/ui-migration-pattern.md). Loaders
// (src/data/attendance/loaders.ts) write here; the '@/mock' register selectors (getPeriodRegister, getRegisterRecords,
// getRegisterSummaries, getCorrections, getApprovedLeave) read it in a real (API) session. A dev-switcher session never
// touches it.
//
// Registers are keyed by slot: "<section app id>|<date>|<period, 0 for the morning register>". Ids are the app's ids
// (the mock's keys for the demo school, src/data/people/bridge.ts; the API's UUIDs otherwise), with maps back to the
// API's ids for calls. Submissions waiting on this phone (offline) are `pending`, from the IndexedDB queue.
import { create } from 'zustand'
import type { MarkStatus, RegisterCounts } from '@shared/attendance'
import type { AttendanceCorrection } from '@/mock/types'

export interface CachedRegister {
  apiId: string
  sectionId: string
  date: string
  period?: number
  /** "08:55", IST */
  markedAt: string
  /** Staff app id, when the submitter has a staff record. */
  markedBy?: string
  markedByName: string
  counts: RegisterCounts
  corrections: number
}

/** A register's marks (and corrections), known once it was opened, submitted or corrected here. */
export interface RegisterDetail {
  /** Student app id → mark. */
  marks: Record<string, MarkStatus>
  corrections: AttendanceCorrection[]
}

/** A submission saved on this phone, waiting to be sent. */
export interface PendingRegister {
  key: string
  sectionId: string
  date: string
  period?: number
  statuses: Record<string, MarkStatus>
  markedAt: string
  markedBy: string
}

/** A register's roster as the API listed it (roll order), with app ids. */
export interface RosterStudent {
  id: string
  admissionNo: string
  firstName: string
  lastName: string
  rollNo: number
}

export interface LeaveNote {
  reason: string
  note?: string
}

export interface AttendanceCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  registers: Record<string, CachedRegister>
  details: Record<string, RegisterDetail>
  /** Dates whose registers (everything in the caller's scope) are loaded. */
  days: Record<string, true>
  /** A loaded range of dates (history), inclusive. */
  range: { from: string; to: string } | null
  /** Slots opened through GET /attendance/registers/open: 'missing' when the API refused or doesn't have it. */
  opened: Record<string, 'ready' | 'missing'>
  /** "<student app id>|<date>" → approved leave the API reported. */
  leave: Record<string, LeaveNote>
  /** Slot → the roster the API gave for it (opened registers). */
  rosters: Record<string, RosterStudent[]>
  pending: Record<string, PendingRegister>
  ids: {
    /** Section app id → API id. */
    section: Record<string, string>
    student: Record<string, string>
    /** Student API id → app id. */
    studentApp: Record<string, string>
  }
  ingestRegisters: (
    registers: CachedRegister[],
    loaded?: { days?: string[]; range?: { from: string; to: string }; ids?: Partial<AttendanceCacheState['ids']> },
  ) => void
  ingestDetail: (slot: string, register: CachedRegister | null, detail: RegisterDetail) => void
  ingestOpen: (input: {
    slot: string
    morningSlot: string | null
    register: CachedRegister | null
    detail: RegisterDetail | null
    morning: Record<string, MarkStatus> | null
    leave: Record<string, LeaveNote>
    roster: RosterStudent[]
    ids: Partial<AttendanceCacheState['ids']>
  }) => void
  setOpened: (slot: string, state: 'ready' | 'missing') => void
  mapIds: (ids: Partial<AttendanceCacheState['ids']>) => void
  setPending: (pending: PendingRegister[]) => void
  reset: () => void
}

export const slotKey = (sectionId: string, date: string, period?: number | null) => `${sectionId}|${date}|${period ?? 0}`

const empty = () => ({
  registers: {},
  details: {},
  days: {},
  range: null,
  opened: {},
  leave: {},
  rosters: {},
  pending: {},
  ids: { section: {}, student: {}, studentApp: {} },
})

const mergeIds = (current: AttendanceCacheState['ids'], add: Partial<AttendanceCacheState['ids']>) => ({
  section: { ...current.section, ...add.section },
  student: { ...current.student, ...add.student },
  studentApp: { ...current.studentApp, ...add.studentApp },
})

export const useAttendanceCache = create<AttendanceCacheState>()((set) => ({
  generation: 0,
  ...empty(),
  ingestRegisters: (registers, loaded) =>
    set((s) => {
      const next = { ...s.registers }
      const days = { ...s.days }
      // A day loaded whole: registers no longer on the server (none are deleted, but stay honest) drop out.
      for (const day of loaded?.days ?? []) {
        days[day] = true
        for (const [slot, r] of Object.entries(next)) if (r.date === day) delete next[slot]
      }
      for (const r of registers) next[slotKey(r.sectionId, r.date, r.period)] = r
      const range = loaded?.range
        ? s.range && s.range.from <= loaded.range.to && loaded.range.from <= s.range.to
          ? { from: s.range.from < loaded.range.from ? s.range.from : loaded.range.from, to: s.range.to > loaded.range.to ? s.range.to : loaded.range.to }
          : loaded.range
        : s.range
      return { registers: next, days, range, ids: mergeIds(s.ids, loaded?.ids ?? {}) }
    }),
  ingestDetail: (slot, register, detail) =>
    set((s) => ({
      registers: register ? { ...s.registers, [slot]: register } : s.registers,
      details: { ...s.details, [slot]: detail },
    })),
  ingestOpen: ({ slot, morningSlot, register, detail, morning, leave, roster, ids }) =>
    set((s) => {
      const registers = { ...s.registers }
      const details = { ...s.details }
      if (register && detail) {
        registers[slot] = register
        details[slot] = detail
      } else {
        delete registers[slot]
        details[slot] = { marks: {}, corrections: [] }
      }
      if (morningSlot) details[morningSlot] = { marks: morning ?? {}, corrections: s.details[morningSlot]?.corrections ?? [] }
      return {
        registers,
        details,
        opened: { ...s.opened, [slot]: 'ready' as const },
        leave: { ...s.leave, ...leave },
        rosters: { ...s.rosters, [slot]: roster },
        ids: mergeIds(s.ids, ids),
      }
    }),
  setOpened: (slot, state) => set((s) => ({ opened: { ...s.opened, [slot]: state } })),
  mapIds: (ids) => set((s) => ({ ids: mergeIds(s.ids, ids) })),
  setPending: (pending) => set({ pending: Object.fromEntries(pending.map((p) => [slotKey(p.sectionId, p.date, p.period), p])) }),
  reset: () => set((s) => ({ generation: s.generation + 1, ...empty() })),
}))
