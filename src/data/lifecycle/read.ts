// How the admin student profile words a student's history (Prompt 34): status, events, enrolments, certificates.
// Pure functions over the API's shapes (shared/student-lifecycle.ts); office-facing, so English.
import type { StudentStatus } from '@shared/people'
import {
  WITHDRAWAL_REASON_LABEL,
  type ApiEnrolmentHistory,
  type ApiLifecycleEvent,
  type ApiStudentLifecycle,
  type TransferCertificateData,
} from '@shared/student-lifecycle'
import { formatINR, formatINRPaise } from '@/lib/format'

/** Paise as rupees: "₹12,500", or "₹640.50" when there are paise. */
export function moneyOfPaise(paise: number): string {
  const rupees = paise / 100
  return Number.isInteger(rupees) ? formatINR(rupees) : formatINRPaise(rupees)
}

export const STATUS_LABEL: Record<StudentStatus, string> = {
  active: 'Active',
  withdrawn: 'Withdrawn',
  graduated: 'Graduated (alumni)',
}

export const STATUS_VARIANT: Record<StudentStatus, 'good' | 'warn' | 'neutral'> = {
  active: 'good',
  withdrawn: 'warn',
  graduated: 'neutral',
}

/** One event as a line of the timeline: "Section changed 9-B → 9-A", "Withdrawn (Family is relocating)". */
export function eventTitle(e: Pick<ApiLifecycleEvent, 'kind' | 'fromSection' | 'toSection' | 'reasonCode'>): string {
  const move = e.fromSection && e.toSection ? ` ${e.fromSection} → ${e.toSection}` : ''
  switch (e.kind) {
    case 'admitted':
      return e.toSection ? `Admitted to ${e.toSection}` : 'Admitted'
    case 'section_changed':
      return `Section changed${move}`
    case 'withdrawn':
      return e.reasonCode ? `Withdrawn (${WITHDRAWAL_REASON_LABEL[e.reasonCode] ?? e.reasonCode})` : 'Withdrawn'
    case 'reinstated':
      return e.toSection ? `Reinstated in ${e.toSection}` : 'Reinstated'
    case 'promoted':
      return `Promoted${move}`
    case 'detained':
      return e.toSection || e.fromSection ? `Detained in ${e.toSection ?? e.fromSection}` : 'Detained'
    case 'graduated':
      return e.fromSection ? `Graduated from ${e.fromSection}` : 'Graduated'
  }
}

/** Who did it: the person, or the year rollover. */
export function eventBy(e: Pick<ApiLifecycleEvent, 'byRollover' | 'byName'>): string {
  if (e.byRollover) return e.byName ? `by the year rollover (${e.byName})` : 'by the year rollover'
  return e.byName ? `by ${e.byName}` : ''
}

export const ENROLMENT_STATUS_LABEL: Record<ApiEnrolmentHistory['status'], string> = {
  active: 'In class',
  transferred: 'Moved to another section',
  withdrawn: 'Withdrawn',
  completed: 'Year completed',
}

/**
 * The student's place in a class right now (its first day checks a withdrawal's last day), or null. Enrolments come
 * newest year first, and a student already placed in next year has an active place there that hasn't begun: only a
 * place that has started by `today` (the school's day) counts.
 */
export function currentEnrolment(lifecycle: Pick<ApiStudentLifecycle, 'enrolments'> | null | undefined, today: string): ApiEnrolmentHistory | null {
  return lifecycle?.enrolments.find((e) => e.status === 'active' && e.startsOn <= today) ?? null
}

/**
 * The transfer certificate issued for the student's present leaving, if any: the one whose `eventId` is the latest
 * leaving event's. (An earlier leaving's certificate, before a reinstatement, stays in the list but isn't this one.)
 * Null for an active student.
 */
export function certificateForLeaving(lifecycle: Pick<ApiStudentLifecycle, 'status' | 'events' | 'certificates'> | null | undefined) {
  if (!lifecycle || lifecycle.status === 'active') return null
  // Events come newest RECORDED first (the server's order, not by effective date): the first leaving in the list is
  // the present one, which is the server's own rule. Never re-sort them by date before this.
  const leaving = lifecycle.events.find((e) => e.kind === 'withdrawn' || e.kind === 'graduated')
  if (!leaving) return null
  return lifecycle.certificates.find((c) => c.kind === 'transfer' && c.eventId === leaving.id) ?? null
}

/**
 * The last day of a place in a class. The API's `endsOn` is the first day the student is no longer on the register
 * (exclusive), so the last day is the day before; null for a place that is still open.
 */
export function lastDayOf(endsOn: string | null): string | null {
  if (!endsOn) return null
  const d = new Date(`${endsOn}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/** The certificate's fees line. */
export function duesLine(data: Pick<TransferCertificateData, 'duesPaise'>): string {
  return data.duesPaise > 0 ? `${moneyOfPaise(data.duesPaise)} due` : 'All dues cleared'
}

/** "182 of 196 days marked (92.9%)", or null without registers. */
export function attendanceLine(data: Pick<TransferCertificateData, 'attendance'>): string | null {
  const a = data.attendance
  if (!a || a.marked <= 0) return null
  return `${a.present} of ${a.marked} days marked (${((a.present / a.marked) * 100).toFixed(1)}%)`
}
