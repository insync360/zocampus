// API exams, papers and marks → the app's shapes (Prompt 25). Pure, for the data tests. Ids go through the demo bridge
// (src/data/people/bridge.ts: sections by class + section, staff by employee id, students by admission number; subjects
// by code, as the learning module's), and for the demo school its three exams keep the mock's ids by name ("Mid-term
// Examination" → ex-mid), so screens still on the mock (the exam cell's moderation, report cards, the parent's marks)
// keep working. Any other school keeps the API's ids.
import type { ApiExam, ApiPaper, ApiPaperStudent, PaperMarks } from '@shared/exams'
import type { LearningRefs } from '@shared/learning'
import type { Exam, Mark, Section, Student, Subject } from '@/mock/types'
import { exams as fixtureExams } from '@/mock/data/academics'
import { subjects as fixtureSubjects } from '@/mock/data/school'
import type { Bridge } from '@/data/people/bridge'
import type { ExamMeta, IdPair, PaperEntry } from '@/store/examsCache'

export interface ExamIdMap {
  exam: (apiId: string, name: string) => string
  section: (apiId: string) => string
  subject: (apiId: string) => string
  staff: (apiId: string) => string
  student: (s: Pick<ApiPaperStudent, 'id' | 'admissionNo'>) => string
  ids: IdPair[]
  sections: Section[]
  subjects: Subject[]
}

/** How the ids a response names become app ids. `known`: earlier loads' mapping, for ids this response doesn't name. */
export function examIdMap(refs: LearningRefs, bridge: Bridge, demo: boolean, known: Record<string, string> = {}): ExamIdMap {
  const ids: IdPair[] = []
  const section = new Map<string, string>()
  const subject = new Map<string, string>()
  const staff = new Map<string, string>()
  const sections: Section[] = []
  const subjects: Subject[] = []
  for (const s of refs.sections) {
    const app = bridge.section({ id: s.id, className: s.className, sectionName: s.sectionName, label: s.label })
    section.set(s.id, app)
    ids.push({ appId: app, apiId: s.id })
    sections.push({ id: app, className: s.className, sectionName: s.sectionName, classTeacherId: '', room: '' })
  }
  const byCode = new Map(fixtureSubjects.map((s) => [s.code, s.id] as const))
  for (const s of refs.subjects) {
    const app = demo ? (byCode.get(s.code) ?? s.id) : s.id
    subject.set(s.id, app)
    ids.push({ appId: app, apiId: s.id })
    subjects.push({ id: app, name: s.name, code: s.code, ...(s.shortName ? { shortName: s.shortName } : {}) })
  }
  for (const t of refs.teachers) {
    const app = bridge.staff(t.id, t.employeeId)
    staff.set(t.id, app)
    ids.push({ appId: app, apiId: t.id })
  }
  const examByName = new Map(fixtureExams.map((e) => [e.name, e.id] as const))
  const of = (map: Map<string, string>) => (apiId: string) => map.get(apiId) ?? known[apiId] ?? apiId
  return {
    exam: (apiId, name) => {
      const app = demo ? (examByName.get(name) ?? apiId) : apiId
      if (!ids.some((p) => p.apiId === apiId)) ids.push({ appId: app, apiId })
      return app
    },
    section: of(section),
    subject: of(subject),
    staff: of(staff),
    student: (s) => {
      const app = bridge.student(s.id, s.admissionNo)
      if (!ids.some((p) => p.apiId === s.id)) ids.push({ appId: app, apiId: s.id })
      return app
    },
    ids,
    sections,
    subjects,
  }
}

export function paperFrom(p: ApiPaper, examId: string, m: ExamIdMap): PaperEntry {
  return {
    apiId: p.id,
    examId,
    sectionId: m.section(p.sectionId),
    subjectId: m.subject(p.subjectId),
    maxMarks: p.maxMarks,
    date: p.date,
    status: p.status,
    entered: p.entered,
    total: p.total,
    ...(p.submittedBy ? { submittedBy: m.staff(p.submittedBy) } : {}),
    ...(p.submittedAt ? { submittedAt: p.submittedAt } : {}),
  }
}

/** The app's Exam from the API's: its sections, and one entry per subject (the first paper's max marks and date). */
export function examFrom(e: Omit<ApiExam, 'papers'>, papers: PaperEntry[], id: string): Exam {
  const subjects = new Map<string, { subjectId: string; maxMarks: number; date: string }>()
  for (const p of [...papers].sort((a, b) => a.date.localeCompare(b.date))) {
    if (!subjects.has(p.subjectId)) subjects.set(p.subjectId, { subjectId: p.subjectId, maxMarks: p.maxMarks, date: p.date })
  }
  return {
    id,
    name: e.name,
    term: e.term,
    sectionIds: [...new Set(papers.map((p) => p.sectionId))],
    subjects: [...subjects.values()],
    status: e.status,
  }
}

export function examsFrom(list: ApiExam[], m: ExamIdMap): { exams: Exam[]; papers: PaperEntry[]; meta: Record<string, ExamMeta> } {
  const exams: Exam[] = []
  const papers: PaperEntry[] = []
  const meta: Record<string, ExamMeta> = {}
  for (const e of list) {
    const id = m.exam(e.id, e.name)
    const own = e.papers.map((p) => paperFrom(p, id, m))
    papers.push(...own)
    exams.push(examFrom(e, own, id))
    meta[id] = { apiId: e.id, publishedOn: e.publishedOn }
  }
  return { exams, papers, meta }
}

/** A paper's class as the app's students (only the fields the marks screens read are the API's). */
export function studentFrom(s: ApiPaperStudent, sectionId: string, m: ExamIdMap): Student {
  return {
    id: m.student(s),
    admissionNo: s.admissionNo,
    firstName: s.firstName,
    lastName: s.lastName,
    sectionId,
    rollNo: s.rollNo,
    dob: '',
    gender: 'M',
    house: '',
    guardianIds: [],
    siblingIds: [],
    apaarId: '',
    attendancePct: 0,
    feeStatus: 'paid',
  }
}

export function paperMarksFrom(body: PaperMarks, m: ExamIdMap) {
  const examId = m.exam(body.exam.id, body.exam.name)
  const paper = paperFrom(body.paper, examId, m)
  const students = body.students.map((s) => studentFrom(s, paper.sectionId, m))
  const appOf = new Map(body.students.map((s, i) => [s.id, students[i]!.id]))
  const marks: Mark[] = body.marks.map((x) => ({
    examId,
    studentId: appOf.get(x.studentId) ?? x.studentId,
    subjectId: paper.subjectId,
    marks: x.marks,
    absent: x.absent,
  }))
  return {
    paper,
    exam: examFrom(body.exam, [paper], examId),
    meta: { apiId: body.exam.id, publishedOn: body.exam.publishedOn },
    students,
    marks,
  }
}
