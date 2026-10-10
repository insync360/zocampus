// API timetable → the app's shapes (Prompt 12). Pure. Ids go through the demo bridge (src/data/people/bridge.ts):
// for the demo school, sections, teachers and subjects keep the mock's ids (matched by class + section, employee id
// and subject code), so screens and modules still on the mock agree; any other school keeps the API's ids.
import type {
  ApiSubjectTeacher,
  ApiSubstitution,
  ApiTimetableSlot,
  SchoolTimetable,
  TimetableSection,
  TimetableSettingsBody,
  TimetableSubject,
  TimetableTeacher,
} from '@shared/timetable'
import type { Section, Subject, Substitution, TimetableSettings, TimetableSlot, Weekday } from '@/mock/types'
import { subjects as fixtureSubjects } from '@/mock/data/school'
import type { Bridge } from '@/data/people/bridge'
import type { IdPair, SchoolBundle, TimetableBundle, TimetableTeacherRef } from '@/store/timetableCache'

/** How API ids become app ids for one response. */
export interface IdMap {
  section: (apiId: string) => string
  staff: (apiId: string) => string
  subject: (apiId: string) => string
  ids: IdPair[]
}

/** The demo school's subjects by code ("MAT" → "sub-mat"); other schools keep the API's ids. */
function subjectBridge(demo: boolean) {
  const byCode = new Map(fixtureSubjects.map((s) => [s.code, s.id] as const))
  return (s: TimetableSubject) => (demo ? (byCode.get(s.code) ?? s.id) : s.id)
}

export function idMap(
  refs: { sections: TimetableSection[]; subjects: TimetableSubject[]; teachers: TimetableTeacher[] },
  bridge: Bridge,
  demo: boolean,
  known: Record<string, string> = {},
): IdMap {
  const ids: IdPair[] = []
  const section = new Map<string, string>()
  const staff = new Map<string, string>()
  const subject = new Map<string, string>()
  for (const s of refs.sections) {
    const app = bridge.section({ id: s.id, className: s.className, sectionName: s.sectionName, label: `${s.className}-${s.sectionName}` })
    section.set(s.id, app)
    ids.push({ appId: app, apiId: s.id })
  }
  for (const t of refs.teachers) {
    const app = bridge.staff(t.id, t.employeeId)
    staff.set(t.id, app)
    ids.push({ appId: app, apiId: t.id })
  }
  const subjectApp = subjectBridge(demo)
  for (const s of refs.subjects) {
    const app = subjectApp(s)
    subject.set(s.id, app)
    ids.push({ appId: app, apiId: s.id })
  }
  // Ids this response doesn't name (a section only a substitution mentions) keep what an earlier load mapped.
  const of = (map: Map<string, string>) => (apiId: string) => map.get(apiId) ?? known[apiId] ?? apiId
  return { section: of(section), staff: of(staff), subject: of(subject), ids }
}

export const slotAppId = (sectionId: string, day: number, period: number) => `tt-${sectionId}-${day}-${period}`

export function slotFrom(s: ApiTimetableSlot, m: IdMap): TimetableSlot {
  const sectionId = m.section(s.sectionId)
  return {
    id: slotAppId(sectionId, s.day, s.period),
    sectionId,
    day: s.day as Weekday,
    period: s.period,
    startTime: s.startTime,
    endTime: s.endTime,
    subjectId: m.subject(s.subjectId),
    teacherId: m.staff(s.teacherId),
    room: s.room ?? '',
  }
}

export function substitutionFrom(s: ApiSubstitution, m: IdMap): Substitution {
  return {
    id: s.id,
    date: s.date,
    sectionId: m.section(s.sectionId),
    period: s.period,
    subjectId: m.subject(s.subjectId),
    absentTeacherId: m.staff(s.absentTeacherId),
    substituteId: m.staff(s.substituteId),
    assignedAt: s.assignedAt,
    notified: s.notified,
  }
}

export function sectionFrom(s: TimetableSection, m: IdMap): Section {
  return {
    id: m.section(s.id),
    className: s.className,
    sectionName: s.sectionName,
    classTeacherId: s.classTeacherId ? m.staff(s.classTeacherId) : '',
    room: s.room ?? '',
  }
}

export function subjectFrom(s: TimetableSubject, m: IdMap): Subject {
  return { id: m.subject(s.id), name: s.name, code: s.code, ...(s.shortName ? { shortName: s.shortName } : {}) }
}

export function teacherFrom(t: TimetableTeacher, m: IdMap): TimetableTeacherRef {
  return { id: m.staff(t.id), employeeId: t.employeeId, name: t.name, designation: t.designation ?? '', subjectIds: t.subjectIds.map(m.subject) }
}

export function settingsFrom(s: TimetableSettingsBody): TimetableSettings {
  return {
    periodsPerDay: s.periodsPerDay,
    bells: s.bells.map((b) => ({ ...b })),
    lunchAfter: s.lunchAfter,
    lunch: { ...s.lunch },
    workingDays: [...s.workingDays] as Weekday[],
  }
}

export function subjectTeachersFrom(rows: ApiSubjectTeacher[], m: IdMap): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  for (const r of rows) {
    const section = m.section(r.sectionId)
    out[section] = { ...out[section], [m.subject(r.subjectId)]: m.staff(r.teacherId) }
  }
  return out
}

/** Any timetable response: its lessons, substitutions and names. */
export function bundleFrom(
  r: { slots: ApiTimetableSlot[]; substitutions: ApiSubstitution[]; sections: TimetableSection[]; subjects: TimetableSubject[]; teachers: TimetableTeacher[]; bells?: { period: number; startTime: string; endTime: string }[] },
  m: IdMap,
): TimetableBundle {
  return {
    ...(r.bells ? { bells: r.bells.map((b) => ({ period: b.period, startTime: b.startTime, endTime: b.endTime })) } : {}),
    slots: r.slots.map((s) => slotFrom(s, m)),
    substitutions: r.substitutions.map((s) => substitutionFrom(s, m)),
    sections: r.sections.map((s) => sectionFrom(s, m)),
    subjects: r.subjects.map((s) => subjectFrom(s, m)),
    teachers: r.teachers.map((t) => teacherFrom(t, m)),
    ids: m.ids,
  }
}

export function schoolBundleFrom(r: SchoolTimetable, m: IdMap): SchoolBundle {
  return {
    ...bundleFrom(r, m),
    subjectTeachers: subjectTeachersFrom(r.subjectTeachers, m),
    settings: settingsFrom(r.settings),
  }
}
