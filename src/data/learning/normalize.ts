// API homework and syllabus → the app's shapes (Prompt 24). Pure, for the data tests. Ids go through the demo bridge
// (src/data/people/bridge.ts, as the timetable's: sections by class + section, teachers by employee id, subjects by
// code), so for the demo school screens and modules still on the mock see the mock's ids; any other school keeps the
// API's. Homework and plan ids are the API's.
import type { ApiChapter, ApiHomework, ApiSyllabusPlan, LearningRefs } from '@shared/learning'
import type { Chapter, SyllabusPlan } from '@/mock/types'
import { subjects as fixtureSubjects } from '@/mock/data/school'
import type { Bridge } from '@/data/people/bridge'
import type { HomeworkEntry, IdPair, PlanMeta } from '@/store/learningCache'

export interface LearningIdMap {
  section: (apiId: string) => string
  subject: (apiId: string) => string
  staff: (apiId: string) => string
  ids: IdPair[]
}

/** How the ids a response names become app ids. `known`: earlier loads' mapping, for ids this response doesn't name. */
export function learningIdMap(refs: LearningRefs, bridge: Bridge, demo: boolean, known: Record<string, string> = {}): LearningIdMap {
  const ids: IdPair[] = []
  const section = new Map<string, string>()
  const subject = new Map<string, string>()
  const staff = new Map<string, string>()
  for (const s of refs.sections) {
    const app = bridge.section({ id: s.id, className: s.className, sectionName: s.sectionName, label: s.label })
    section.set(s.id, app)
    ids.push({ appId: app, apiId: s.id })
  }
  const byCode = new Map(fixtureSubjects.map((s) => [s.code, s.id] as const))
  for (const s of refs.subjects) {
    const app = demo ? (byCode.get(s.code) ?? s.id) : s.id
    subject.set(s.id, app)
    ids.push({ appId: app, apiId: s.id })
  }
  for (const t of refs.teachers) {
    const app = bridge.staff(t.id, t.employeeId)
    staff.set(t.id, app)
    ids.push({ appId: app, apiId: t.id })
  }
  const of = (map: Map<string, string>) => (apiId: string) => map.get(apiId) ?? known[apiId] ?? apiId
  return { section: of(section), subject: of(subject), staff: of(staff), ids }
}

export function homeworkFrom(h: ApiHomework, m: LearningIdMap): HomeworkEntry {
  return {
    id: h.id,
    sectionId: m.section(h.sectionId),
    subjectId: m.subject(h.subjectId),
    teacherId: m.staff(h.teacherId),
    title: h.title,
    description: h.description,
    dueDate: h.dueDate,
    postedAt: h.postedAt,
    ...(h.attachment ? { attachmentName: h.attachment.fileName } : {}),
    hasFile: h.attachment?.hasFile ?? false,
    ...(h.seen !== undefined ? { seen: h.seen } : {}),
    ...(h.total !== undefined ? { total: h.total } : {}),
    ...(h.doneStudentIds ? { doneStudentIds: h.doneStudentIds } : {}),
  }
}

export function chapterFrom(c: ApiChapter): Chapter {
  return {
    id: c.id,
    title: c.title,
    targetStart: c.targetStart,
    targetEnd: c.targetEnd,
    ...(c.actualEnd ? { actualEnd: c.actualEnd } : {}),
    progressPct: c.progressPct,
    status: c.status,
    ...(c.note ? { note: c.note } : {}),
  }
}

export function planFrom(p: ApiSyllabusPlan, m: LearningIdMap): { plan: SyllabusPlan; meta: PlanMeta } {
  return {
    plan: {
      id: p.id,
      sectionId: m.section(p.sectionId),
      subjectId: m.subject(p.subjectId),
      teacherId: m.staff(p.teacherId),
      chapters: [...p.chapters].sort((a, b) => a.position - b.position).map(chapterFrom),
      ...(p.lastUpdated ? { lastUpdated: p.lastUpdated } : {}),
    },
    meta: { tracked: p.tracked, expectedPct: p.expectedPct, actualPct: p.actualPct, gap: p.gap },
  }
}
