// API records → the app's shapes (src/mock/types.ts), so the Inbox, Teacher Today and the console's PTM and Queries tabs
// render threads, queries and PTMs from the API exactly as they rendered the mock's. Ids go through the demo bridge
// (src/data/people/bridge.ts: the demo school keeps the mock's ids, any other school the API's). Pure, for the tests.
import type { ApiCalendarEntry } from '@shared/circulars'
import type { ApiFamilyPtm, ApiParentQuery, ApiPtm, ApiThread, PersonStudent } from '@shared/threads'
import { istLocal } from '@/data/notifications/normalize'
import type { Bridge } from '@/data/people/bridge'
import type { CachedPtm, CachedQuery, CachedThread } from '@/store/threadsCache'

const fullNameOf = (s: PersonStudent) => [s.firstName, s.lastName].filter(Boolean).join(' ')

/** A guardian's app id: the demo bridge matches them by name among the child's mock guardians. */
const guardianIdOf = (bridge: Bridge, g: { id: string; name: string }, studentAppId: string) =>
  bridge.guardian({ id: g.id, name: g.name, phone: '' }, studentAppId)

/** The app id of an empty thread (nobody has written yet): its child and teacher. */
export const emptyThreadId = (studentId: string, staffId: string) => `new:${studentId}:${staffId}`

export function threadFrom(t: ApiThread, bridge: Bridge): CachedThread {
  const studentId = bridge.student(t.student.id, t.student.admissionNo)
  const staffId = bridge.staff(t.staff.id, t.staff.employeeId)
  return {
    id: t.id ?? emptyThreadId(studentId, staffId),
    apiId: t.id,
    studentApiId: t.student.id,
    staffApiId: t.staff.id,
    studentId,
    staffId,
    guardianId: t.guardian ? guardianIdOf(bridge, t.guardian, studentId) : '',
    messages: t.messages.map((m) => ({
      id: m.id,
      from: m.from,
      authorId: m.from === 'staff' ? (m.authorId === t.staff.id ? staffId : m.authorId) : guardianIdOf(bridge, { id: m.authorId, name: m.authorName }, studentId),
      authorName: m.authorName,
      text: m.text,
      at: istLocal(m.sentAt),
    })),
    studentName: fullNameOf(t.student),
    studentFirstName: t.student.firstName,
    classLabel: t.student.sectionLabel ?? '',
    staffName: t.staff.name,
    unread: t.unread,
    waiting: t.waiting,
  }
}

export function queryFrom(q: ApiParentQuery, bridge: Bridge): CachedQuery {
  const studentId = bridge.student(q.student.id, q.student.admissionNo)
  return {
    // The app's id is the ticket's number, as the mock's ("Q-1025"); the API's id goes with the calls.
    id: q.ref,
    apiId: q.id,
    studentId,
    guardianId: guardianIdOf(bridge, q.guardian, studentId),
    category: q.category,
    status: q.status,
    createdAt: istLocal(q.raisedAt),
    updatedAt: istLocal(q.updatedAt),
    messages: q.messages.map((m) => ({ id: m.id, from: m.from, author: m.author, text: m.text, at: istLocal(m.sentAt) })),
    studentName: fullNameOf(q.student),
    classLabel: q.student.sectionLabel ?? '',
    guardianName: q.guardian.name,
    ...(q.guardianPhone ? { guardianPhone: q.guardianPhone } : {}),
    ...(q.assignee ? { assigneeId: bridge.staff(q.assignee.id, q.assignee.employeeId), assigneeName: q.assignee.name } : {}),
    ageHours: q.ageHours,
    pill: q.pill,
  }
}

/** The calendar entry a PTM is (for the calendar's id bridge: the demo's seeded PTM keeps the mock's "ev-ptm"). */
const calendarEntryOf = (p: ApiPtm | ApiFamilyPtm): ApiCalendarEntry => ({
  id: p.eventId,
  title: p.title,
  date: p.date,
  endDate: null,
  type: 'ptm',
  audience: '',
  source: 'event',
  addedHere: false,
  holidayKind: null,
})

/**
 * A PTM as the screens read it. `eventIdOf` is the calendar's id bridge; `childIdOf` maps a parent's own child (their
 * bookings name only the API id) to its app id through the people cache.
 */
export function ptmFrom(
  p: ApiPtm | ApiFamilyPtm,
  bridge: Bridge,
  eventIdOf: (e: ApiCalendarEntry) => string,
  childIdOf: (apiId: string) => string = (id) => id,
): CachedPtm {
  const eventId = eventIdOf(calendarEntryOf(p))
  const teachers = p.teachers.map((t) => ({
    id: bridge.staff(t.id, t.employeeId),
    apiId: t.id,
    name: t.name,
    ...(t.designation ? { designation: t.designation } : {}),
    ...(t.classLabel ? { classLabel: t.classLabel } : {}),
  }))
  const staffApp = new Map(teachers.map((t) => [t.apiId, t.id]))
  const staffOf = (apiId: string) => staffApp.get(apiId) ?? apiId
  const sections = p.sections.map((s) => ({
    id: bridge.section({ id: s.id, className: s.className, sectionName: s.sectionName, label: `${s.className}-${s.sectionName}` }),
    label: `${s.className}-${s.sectionName}`,
  }))
  const base = {
    eventId,
    apiEventId: p.eventId,
    title: p.title,
    date: p.date,
    start: p.start,
    end: p.end,
    slotMinutes: p.slotMinutes,
    teacherIds: teachers.map((t) => t.id),
    sectionIds: sections.map((s) => s.id),
    teachers,
    sectionLabels: Object.fromEntries(sections.map((s) => [s.id, s.label])),
    ...(p.invitedAt ? { invitedAt: istLocal(p.invitedAt) } : {}),
  }
  if ('taken' in p) {
    return {
      ...base,
      taken: Object.fromEntries(Object.entries(p.taken).map(([staffId, times]) => [staffOf(staffId), times])),
      bookings: p.bookings.map((b) => ({
        eventId,
        studentId: childIdOf(b.studentId),
        staffId: staffOf(b.staffId),
        time: b.time,
        bookedAt: istLocal(b.bookedAt),
      })),
      grid: [],
    }
  }
  const grid = p.bookings.map((b) => ({
    staffId: staffOf(b.staffId),
    time: b.time,
    studentId: bridge.student(b.student.id, b.student.admissionNo),
    student: fullNameOf(b.student),
    parent: b.guardianName ?? 'Parent',
    inApp: b.inApp,
  }))
  return {
    ...base,
    taken: {},
    bookings: grid.map((b, i) => ({ eventId, studentId: b.studentId, staffId: b.staffId, time: b.time, bookedAt: istLocal(p.bookings[i]!.bookedAt) })),
    grid,
  }
}
