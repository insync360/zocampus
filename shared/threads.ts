// Messages, parent queries and PTM booking (Prompt 23; PRD COM-6, COM-7). The contract between the API
// (server/src/routes/threads.ts, queries.ts, ptm.ts and server/src/threads/*) and the app (src/data/threads/*), plus the
// pure rules both sides need: messaging hours, query numbers and response pills, and PTM slots.
//
// Threads: one per child per teacher (the child's class teacher, or a teacher who teaches the child's section). The
// family's guardians see it; the teacher in it sees it. Nobody else reads it, the school's admins included. Each side
// has its own unread count. Messages go both ways only within messaging hours (school days, 9 AM to 5 PM IST), and each
// one notifies the other side in the app and by push (never with the message itself: a push says who wrote).
//
// Queries: a parent's ticket to the school (numbered Q-1001 upwards per school), answered "as the school" from the
// console, with a status and an assignee; the console's 24 h / 48 h pills come from the timestamps.
//
// PTM: a PTM is a calendar event (calendar_events, type ptm) with a setup (times, slot length, teachers, classes).
// Each child gets at most one booking per PTM, and each teacher's slot at most one family: the database refuses the
// second (two parents booking the same slot at once get one success and one 409).

// ── Time ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Parents and teachers message each other 9 AM to 5 PM on school days (Monday to Saturday, not a holiday). */
export const MESSAGING_HOURS = { start: '09:00', end: '17:00' } as const

/**
 * The demo school's clock (the mock's TODAY_ISO and NOW_TIME): Thursday 10 September 2026, 1:10 PM IST. The demo's
 * messaging hours, query ages and new messages use it, as the mock does; every other school uses the real clock.
 */
export const DEMO_NOW = '2026-09-10T07:40:00.000Z'

const IST_OFFSET_MS = 330 * 60_000

/** An instant as India sees it: the date, the time ("13:10") and the weekday (0 = Sunday). */
export function istParts(at: Date): { date: string; time: string; weekday: number } {
  const local = new Date(at.getTime() + IST_OFFSET_MS)
  const iso = local.toISOString()
  return { date: iso.slice(0, 10), time: iso.slice(11, 16), weekday: local.getUTCDay() }
}

/** Whether messages may be sent at this instant: Monday to Saturday, not a holiday, 9 AM up to (not at) 5 PM IST. */
export function canMessageAt(at: Date, holiday: boolean): boolean {
  const { time, weekday } = istParts(at)
  return weekday !== 0 && !holiday && time >= MESSAGING_HOURS.start && time < MESSAGING_HOURS.end
}

/** The longest message or query text. */
export const MAX_MESSAGE_LENGTH = 2000

export type ThreadSide = 'parent' | 'staff'

/** Where a new message's bell item opens: the parent's Messages tab, or the teacher's waiting messages on Today. */
export function threadLink(side: ThreadSide): string {
  return side === 'parent' ? '/parent/inbox?tab=messages' : '/staff?messages=open'
}

// ── Threads ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A child as a thread, query or booking names them (the app matches the demo school's records by admission number). */
export interface PersonStudent {
  id: string
  admissionNo: string
  firstName: string
  lastName: string
  /** "10-A"; null when the child isn't in a section this year. */
  sectionLabel: string | null
}

export interface PersonStaff {
  id: string
  employeeId: string
  name: string
}

export interface PersonGuardian {
  id: string
  name: string
}

export interface ApiThreadMessage {
  id: string
  from: ThreadSide
  /** The guardian's or the staff member's id. */
  authorId: string
  authorName: string
  text: string
  /** ISO instant. */
  sentAt: string
}

export interface ApiThread {
  /** Null: nobody has written yet (a parent's thread with a child's class teacher, ready for a first message). */
  id: string | null
  student: PersonStudent
  staff: PersonStaff
  /** The guardian who started it (null until somebody writes). */
  guardian: PersonGuardian | null
  /** Oldest first: the latest THREAD_MESSAGE_LIMIT. A write's response carries only the message it wrote. */
  messages: ApiThreadMessage[]
  /** Messages from the other side the caller's side hasn't opened. */
  unread: number
  lastMessageAt: string | null
  /** The parent wrote last and the teacher hasn't answered. */
  waiting: boolean
}

/** GET /threads */
export interface ThreadsPage {
  threads: ApiThread[]
  /** Whether a message may be sent now (messaging hours, by the school's clock). */
  canMessageNow: boolean
}

/** The most recent messages GET /threads returns per thread. */
export const THREAD_MESSAGE_LIMIT = 50

/** POST /threads/messages: a parent's message to a child's teacher (starts the thread if there is none). */
export interface NewThreadMessageBody {
  studentId: string
  staffId: string
  text: string
}

/** POST /threads/:id/messages */
export interface ThreadMessageBody {
  text: string
}

// ── Parent queries ──────────────────────────────────────────────────────────────────────────────────────────────────

export const QUERY_CATEGORIES = ['Fees', 'Transport', 'Academics', 'Other'] as const
export type QueryCategory = (typeof QUERY_CATEGORIES)[number]

export const QUERY_STATUSES = ['open', 'in_progress', 'resolved'] as const
export type QueryStatus = (typeof QUERY_STATUSES)[number]

/** Each school's queries are numbered from Q-1001 (the demo school's series continues from Q-1025). */
export const FIRST_QUERY_NUMBER = 1001

export const queryRef = (n: number) => `Q-${n}`

export function parseQueryRef(ref: string): number | null {
  const match = /^Q-([1-9]\d{0,8})$/.exec(ref)
  return match ? Number(match[1]) : null
}

/** The number after a school's highest (null: its first query). */
export function nextQueryNumber(highest: number | null): number {
  return Math.max(FIRST_QUERY_NUMBER, (highest ?? 0) + 1)
}

/** The name the school's replies go out under, by category (academic ones under the class teacher's name). */
export const QUERY_TEAM_LABEL: Record<QueryCategory, string> = {
  Fees: 'Accounts office',
  Transport: 'Transport desk',
  Academics: 'Class teacher',
  Other: 'Office',
}

/** Hours a query has been open (until now), or took to resolve. */
export function queryAgeHours(raisedAt: string, resolvedAt: string | null, now: Date): number {
  const end = resolvedAt ? new Date(resolvedAt).getTime() : now.getTime()
  return Math.max(0, (end - new Date(raisedAt).getTime()) / 3_600_000)
}

export type ResponsePill = 'good' | 'warn' | 'bad'

/** The console's response pill: fine within a day, attention after 24 hours, action after 48. */
export function responsePill(hours: number): ResponsePill {
  return hours > 48 ? 'bad' : hours > 24 ? 'warn' : 'good'
}

export interface ApiQueryMessage {
  id: string
  from: 'parent' | 'school'
  /** "Suresh Sharma", "Accounts office". */
  author: string
  text: string
  sentAt: string
}

export interface ApiParentQuery {
  id: string
  /** "Q-1025" */
  ref: string
  number: number
  student: PersonStudent
  guardian: PersonGuardian
  /** The console only, with the guardian_phones field rule. */
  guardianPhone?: string
  category: QueryCategory
  status: QueryStatus
  assignee: PersonStaff | null
  raisedAt: string
  updatedAt: string
  resolvedAt: string | null
  /** Open time so far, or the time it took to resolve (by the school's clock). */
  ageHours: number
  pill: ResponsePill
  messages: ApiQueryMessage[]
}

export interface RaiseQueryBody {
  studentId: string
  category: QueryCategory
  text: string
}

export interface QueryReplyBody {
  text: string
}

/** PATCH /queries/:id (the console): a status, an assignee, or both. */
export interface QueryUpdateBody {
  status?: QueryStatus
  /** null clears it. */
  assigneeStaffId?: string | null
}

// ── PTM ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const PTM_SLOT_MINUTES = [10, 15, 20] as const
export const PTM_TITLE = 'Parent-teacher meeting'

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

/** "HH:MM" on a 24-hour clock. */
export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

/** Every whole slot of a PTM: "09:00", "09:15" … (a slot that would run past the end is left out). */
export function ptmSlotTimes(start: string, end: string, slotMinutes: number): string[] {
  const out: string[] = []
  if (slotMinutes <= 0) return out
  for (let m = minutes(start); m + slotMinutes <= minutes(end); m += slotMinutes) out.push(clock(m))
  return out
}

export type PtmSlotStatus = 'free' | 'taken' | 'mine'

/**
 * Every slot of one teacher on a PTM as a family sees it (the web's getPtmSlots and the app read this): the child's
 * own booking, taken (by another family, or by a sibling with the same teacher), or free. `taken` holds other
 * families' times by teacher; `bookings` the caller's children's.
 */
export function ptmSlotStatuses(
  ptm: {
    start: string
    end: string
    slotMinutes: number
    taken: Record<string, string[]>
    bookings: readonly { staffId: string; studentId: string; time: string }[]
  },
  staffId: string,
  studentId: string,
): { time: string; status: PtmSlotStatus }[] {
  const others = ptm.taken[staffId] ?? []
  const own = ptm.bookings.filter((b) => b.staffId === staffId)
  return ptmSlotTimes(ptm.start, ptm.end, ptm.slotMinutes).map((time) => {
    const mine = own.some((b) => b.time === time && b.studentId === studentId)
    const taken = others.includes(time) || own.some((b) => b.time === time && b.studentId !== studentId)
    return { time, status: mine ? 'mine' : taken ? 'taken' : 'free' }
  })
}

export function isPtmSlot(time: string, start: string, end: string, slotMinutes: number): boolean {
  return TIME_PATTERN.test(time) && ptmSlotTimes(start, end, slotMinutes).includes(time)
}

export interface PtmTeacher extends PersonStaff {
  designation: string | null
  /** "10-A" when they are a class teacher this year. */
  classLabel: string | null
}

export interface PtmSection {
  id: string
  className: string
  sectionName: string
}

export interface PtmSetupBase {
  /** The PTM's calendar event (the id every PTM route takes). */
  eventId: string
  title: string
  date: string
  start: string
  end: string
  slotMinutes: number
  teachers: PtmTeacher[]
  sections: PtmSection[]
  invitedAt: string | null
}

/** A booked slot as the console sees it (the family's names) . */
export interface PtmBookingView {
  staffId: string
  time: string
  student: PersonStudent
  guardianName: string | null
  /** Booked by a parent in the app (else recorded before the school was on ZoCampus). */
  inApp: boolean
  bookedAt: string
}

/** GET /ptm (the console): every PTM with its bookings. */
export interface ApiPtm extends PtmSetupBase {
  bookings: PtmBookingView[]
}

/** A child's own booking. */
export interface PtmOwnBooking {
  staffId: string
  studentId: string
  time: string
  bookedAt: string
}

/** GET /ptm/family (a parent): the PTMs their children are in, which slots are taken (never by whom), their bookings. */
export interface ApiFamilyPtm extends PtmSetupBase {
  /** The times other families took, by teacher. */
  taken: Record<string, string[]>
  /** The caller's children's bookings. */
  bookings: PtmOwnBooking[]
}

export interface CreatePtmBody {
  date: string
  start: string
  end: string
  slotMinutes: number
  teacherIds: string[]
  sectionIds: string[]
}

export interface BookPtmBody {
  studentId: string
  staffId: string
  time: string
}

/** POST /ptm/:eventId/invites */
export interface PtmInvitesResult {
  eventId: string
  circularIds: string[]
  /** Who each circular went to ("All parents", "Class 10-A parents"). */
  audiences: string[]
  recipients: number
  invitedAt: string
}
