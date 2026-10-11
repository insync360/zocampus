// The student lifecycle (Prompt 34; PRD CORE-5): the contract and the pure rules for a student's states over time,
// shared by the app (src/data/lifecycle) and the server (server/src/lifecycle, server/src/routes/student-lifecycle.ts).
//
// A student is `active`, `withdrawn` or `graduated` (shared/people.ts STUDENT_STATUSES). What happened, and when, is a
// history of dated events that is only ever added to: admitted, section changed, withdrawn, reinstated, promoted,
// detained, graduated. Every change of status has its event in the same transaction (the database refuses one without
// the other, and refuses a transition that isn't in STATUS_TRANSITIONS: migration 0033).
import type { StudentStatus } from './people'
import type { ISODate } from './types/common'

export const LIFECYCLE_EVENT_KINDS = [
  'admitted',
  'section_changed',
  'withdrawn',
  'reinstated',
  'promoted',
  'detained',
  'graduated',
] as const
export type LifecycleEventKind = (typeof LIFECYCLE_EVENT_KINDS)[number]

/** What each kind of event does to the student's status: `from` (null: no status before) → `to`. */
export const EVENT_STATUS: Record<LifecycleEventKind, { from: readonly (StudentStatus | null)[]; to: StudentStatus }> =
  {
    admitted: { from: [null], to: 'active' },
    section_changed: { from: ['active'], to: 'active' },
    withdrawn: { from: ['active'], to: 'withdrawn' },
    reinstated: { from: ['withdrawn', 'graduated'], to: 'active' },
    promoted: { from: ['active'], to: 'active' },
    detained: { from: ['active'], to: 'active' },
    graduated: { from: ['active'], to: 'graduated' },
  }

/** The status changes that are allowed at all (the same table is a trigger in migration 0033). */
export const STATUS_TRANSITIONS: Record<StudentStatus, readonly StudentStatus[]> = {
  active: ['withdrawn', 'graduated'],
  withdrawn: ['active'],
  graduated: ['active'],
}

export function canTransition(from: StudentStatus, to: StudentStatus): boolean {
  return STATUS_TRANSITIONS[from].includes(to)
}

/** The event that records a change of status. */
export function eventKindFor(from: StudentStatus, to: StudentStatus): LifecycleEventKind | null {
  if (!canTransition(from, to)) return null
  if (to === 'withdrawn') return 'withdrawn'
  if (to === 'graduated') return 'graduated'
  return 'reinstated'
}

export const WITHDRAWAL_REASONS = ['transfer', 'relocation', 'financial', 'medical', 'year_end', 'other'] as const
export type WithdrawalReason = (typeof WITHDRAWAL_REASONS)[number]

export const WITHDRAWAL_REASON_LABEL: Record<WithdrawalReason, string> = {
  transfer: 'Transfer to another school',
  relocation: 'Family is relocating',
  financial: 'Financial reasons',
  medical: 'Medical reasons',
  year_end: 'Left at the end of the year',
  other: 'Other',
}

/** How far back a withdrawal or a reinstatement may be dated. */
export const MAX_BACKDATE_DAYS = 60

/**
 * What is wrong with the day a withdrawal takes effect; null when fine. Never in the future, never before the
 * student's place in the class began, and at most MAX_BACKDATE_DAYS back (a register already marks them present).
 */
export function withdrawalDateProblem(effectiveOn: ISODate, today: ISODate, enrolledOn: ISODate | null): string | null {
  if (effectiveOn > today) return 'The last day can’t be in the future.'
  if (enrolledOn && effectiveOn < enrolledOn) return 'The last day can’t be before the student joined the class.'
  if (daysBetween(effectiveOn, today) > MAX_BACKDATE_DAYS) {
    return `The last day can be at most ${MAX_BACKDATE_DAYS} days back.`
  }
  return null
}

/** Whole days from `from` to `to` (ISO dates). */
export function daysBetween(from: ISODate, to: ISODate): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

// ── The API's shapes ────────────────────────────────────────────────────────────────────────────────────────────────

export interface ApiLifecycleEvent {
  id: string
  kind: LifecycleEventKind
  effectiveOn: ISODate
  fromStatus: StudentStatus | null
  toStatus: StudentStatus
  /** "2026-27": the year it happened in. */
  yearLabel: string | null
  /** "9-B" → "10-B". */
  fromSection: string | null
  toSection: string | null
  reasonCode: WithdrawalReason | null
  /** The office's own words. Null for roles that don't read the office's notes (teachers, parents). */
  note: string | null
  /** True when the year rollover wrote it. */
  byRollover: boolean
  byName: string
  at: string
}

/** One row of a student's enrolment history, every year, newest first. */
export interface ApiEnrolmentHistory {
  id: string
  yearLabel: string
  className: string
  sectionName: string
  /** "10-A" */
  label: string
  rollNo: number | null
  status: 'active' | 'transferred' | 'withdrawn' | 'completed'
  startsOn: ISODate
  endsOn: ISODate | null
}

export const CERTIFICATE_KINDS = ['transfer'] as const
export type CertificateKind = (typeof CERTIFICATE_KINDS)[number]

/** What a transfer certificate says, frozen when it is issued: a reprint is the same document. */
export interface TransferCertificateData {
  school: { name: string; address: string | null; city: string | null; state: string | null; board: string | null }
  student: {
    name: string
    admissionNo: string
    dob: ISODate
    gender: 'M' | 'F' | 'O'
    apaarId: string | null
    fatherName: string | null
    motherName: string | null
    guardianName: string | null
  }
  /** The first day of the student's first class on record here. */
  admittedOn: ISODate | null
  /** The class they joined in, when the school's records go back that far. */
  admittedClass: string | null
  /** The class they last studied in, "9-B", and its year, "2026-27". */
  lastClass: string | null
  lastYear: string | null
  leftOn: ISODate
  reason: string
  /** "Promoted to Class 10", "Detained in Class 9", or null when the year's result isn't known. */
  result: string | null
  /** Days present of days the register was marked, in the last year (null: no registers). */
  attendance: { present: number; marked: number } | null
  /** What is still owed, in paise (0: all dues cleared). */
  duesPaise: number
  conduct: string
  remarks: string | null
}

export interface ApiCertificate {
  id: string
  kind: CertificateKind
  /** As printed: "TC/2026-27/001". */
  certificateNo: string
  studentId: string
  issuedOn: ISODate
  issuedByName: string
  data: TransferCertificateData
}

/** GET /v1/students/:id/lifecycle. */
export interface ApiStudentLifecycle {
  studentId: string
  status: StudentStatus
  events: ApiLifecycleEvent[]
  enrolments: ApiEnrolmentHistory[]
  certificates: (Pick<ApiCertificate, 'id' | 'kind' | 'certificateNo' | 'issuedOn' | 'issuedByName'> & {
    /** The leaving it certifies: that event's id (in `events`) and its day. */
    eventId: string
    leftOn: ISODate
  })[]
}

/** POST /v1/students/:id/withdraw. */
export interface WithdrawBody {
  /** The student's last day; today when left out. */
  effectiveOn?: ISODate
  reasonCode: WithdrawalReason
  note?: string
  /** Issue the transfer certificate in the same write. */
  certificate?: IssueCertificateBody
}

/** POST /v1/students/:id/reinstate. */
export interface ReinstateBody {
  sectionId: string
  rollNo?: number
  note: string
}

/** POST /v1/students/:id/certificates. */
export interface IssueCertificateBody {
  kind: CertificateKind
  conduct?: string
  remarks?: string
  /** The office has seen that fees are still owed and issues the certificate anyway. */
  allowDues?: boolean
}

export const DEFAULT_CONDUCT = 'Good'
