// How the '@/mock' fee selectors read Prompt 20's API answers (the dashboards' summary, the defaulters list, the
// collections, dues and cheque reports), turned into the app's shapes (rupees, the app's student ids) so the admin
// dashboard, Fees → Defaulters and Reports, and the principal's Today and Money stay as they are.
//
// Everything here is as the server worked it out from the ledger on its own day (never the UI's fixed clock): the app
// adds nothing up that the server already has, so a tile and the list behind it can't disagree.
import type { ApiCheque, ApiDefaulter } from '@shared/fee-reports'
import type { ChequeEntry, DailyCollection, PaymentMode, SchoolStats } from '@/mock/types'
import { useFeesCache } from '@/store/feesCache'
import { studentAppId } from './counter-read'
import { toRupees } from './normalize'

const cache = () => useFeesCache.getState()

export const feeSummaryLoaded = () => Boolean(cache().summary)
export const defaultersLoaded = () => Boolean(cache().defaulters)
export const collectionsLoaded = () => Boolean(cache().collections)
export const outstandingLoaded = () => Boolean(cache().outstanding)
export const chequesLoaded = () => Boolean(cache().cheques)

/**
 * What the fee figures on a screen may say (API sessions): 'ready' (the server's figures, dues included), 'no-dues'
 * (collections only: the role has no fee_dues rule), 'hidden' (the role may not read fee figures at all) or 'loading'
 * (not answered yet). A figure that isn't known is shown as "—", never as zero or 100%.
 */
export type FeeFiguresState = 'ready' | 'no-dues' | 'hidden' | 'loading'

export function cachedFeeFiguresState(): FeeFiguresState {
  const { summary, refused } = cache()
  if (!summary) return 'loading'
  if (refused.summary) return 'hidden'
  return summary.outstandingPaise === undefined ? 'no-dues' : 'ready'
}

/** The role may not read the defaulters (or what each class owes): the screen says so instead of "nothing overdue". */
export const defaultersRefused = () => cache().refused.defaulters
export const outstandingRefused = () => cache().refused.outstanding
export const chequesTruncated = () => cache().chequesTruncated

/** The server's day the summary was worked out for ("today" on the fee tiles in an API session). */
export const feeSummaryDay = (): string | undefined => cache().summary?.today || undefined

/**
 * Whether there is a collection rate to print: the server gives none (null) until a fee has fallen due, and a screen
 * then prints "—", not 100%.
 */
export const feeCollectionRateKnown = (): boolean => typeof cache().summary?.collectionRate === 'number'

/** The whole-school fee tiles. A role without the fee_dues rule gets the collections only (dues read as nothing). */
export function cachedSchoolFeeStats(): SchoolStats['fees'] | undefined {
  const s = cache().summary
  if (!s) return undefined
  return {
    collectedToday: toRupees(s.collectedTodayPaise),
    collectedThisMonth: toRupees(s.collectedThisMonthPaise),
    outstanding: toRupees(s.outstandingPaise ?? 0),
    outstandingStudents: s.outstandingStudents ?? 0,
    // Nothing has fallen due yet: nothing is uncollected.
    collectionRate: s.collectionRate ?? 1,
  }
}

/** The last 60 days of collections, every day, oldest first. */
export function cachedDailyCollections(): DailyCollection[] | undefined {
  return cache().summary?.daily.map((d) => ({ date: d.date, amount: toRupees(d.amountPaise) }))
}

/** Collections by day (the last 30) or by month of this academic year. */
export function cachedCollectionSeries(
  by: 'day' | 'month',
): { key: string; amount: number; startsOn?: string; toDate?: boolean }[] | undefined {
  const s = cache().summary
  if (!s) return undefined
  if (by === 'day') return s.daily.slice(-30).map((d) => ({ key: d.date, amount: toRupees(d.amountPaise) }))
  return s.monthly.map((m) => ({
    key: m.month,
    amount: toRupees(m.amountPaise),
    toDate: m.month === s.today.slice(0, 7) || undefined,
  }))
}

/** A defaulter as the list needs it, before the selector attaches the app's student. */
export interface DefaulterView {
  api: ApiDefaulter
  studentId: string
  /** "10-A" */
  classLabel: string
  overdue: number
  due: number
  since: string
  daysOverdue: number
}

export function cachedDefaulters(): DefaulterView[] | undefined {
  return cache().defaulters?.items.map((d) => ({
    api: d,
    studentId: studentAppId(d.student.id, d.student.admissionNo),
    // The same label the dues report gives an account without a section.
    classLabel: d.student.sectionLabel ?? 'No class',
    overdue: toRupees(d.overduePaise),
    due: toRupees(d.duePaise),
    since: d.since,
    daysOverdue: d.daysOverdue,
  }))
}

/** The day the defaulters list was worked out for (the server's). */
export const defaultersDay = (): string | undefined => cache().defaulters?.today || undefined

export function cachedCollectionByHead(): { name: string; amount: number }[] | undefined {
  return cache().collections?.byHead.map((h) => ({ name: h.key, amount: toRupees(h.amountPaise) }))
}

export function cachedCollectionByMode(): { mode: PaymentMode; count: number; amount: number }[] | undefined {
  return cache().collections?.byMode.map((m) => ({
    mode: m.key as PaymentMode,
    count: m.count,
    amount: toRupees(m.amountPaise),
  }))
}

/** Collections per section, with the section's label (the API's sections, not the mock's four). */
export function cachedCollectionByClass(): { sectionId: string; label: string; amount: number; count: number }[] | undefined {
  return cache().collections?.bySection.map((c) => ({
    sectionId: c.key,
    label: c.key,
    amount: toRupees(c.amountPaise),
    count: c.count,
  }))
}

export function cachedOutstandingByClass():
  | { sectionId: string; label: string; due: number; overdue: number; students: number }[]
  | undefined {
  return cache().outstanding?.rows.map((r) => ({
    sectionId: r.sectionId ?? r.sectionLabel,
    label: r.sectionLabel,
    due: toRupees(r.duePaise),
    overdue: toRupees(r.overduePaise),
    students: r.dueStudents,
  }))
}

/** A cheque or DD from the API's register, with the student as the register names them. */
export function chequeOf(c: ApiCheque): ChequeEntry {
  return {
    id: c.id,
    kind: c.kind,
    number: c.number,
    bank: c.bank,
    studentId: studentAppId(c.student.id, c.student.admissionNo),
    studentName: c.student.name,
    classLabel: c.student.sectionLabel ?? undefined,
    amount: toRupees(c.amountPaise),
    receivedOn: c.receivedOn,
    status: c.status,
    // A bounced cheque's receipt was cancelled: it credits no payment any more.
    ...(c.status === 'bounced' ? {} : { paymentId: c.id }),
    ...(c.closedOn ? { depositedOn: c.closedOn } : {}),
    ...(c.note ? { note: c.note } : {}),
  }
}

export function cachedCheques(): ChequeEntry[] | undefined {
  return cache().cheques?.map(chequeOf)
}
