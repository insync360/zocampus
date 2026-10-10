// API exams, papers and marks → the app's shapes (Prompt 25). Pure, for the data tests. Ids go through the demo bridge
// (src/data/people/bridge.ts: sections by class + section, staff by employee id, students by admission number; subjects
// by code, as the learning module's), and for the demo school its three exams keep the mock's ids by name ("Mid-term
// Examination" → ex-mid), so screens still on the mock (the exam cell's moderation, report cards, the parent's marks)
// keep working. Any other school keeps the API's ids.
import type { ApiExam, ApiMarkModeration, ApiPaper, ApiPaperStudent, PaperMarks } from '@shared/exams'
import type { LearningRefs } from '@shared/learning'
import type { ApiReportCard, ResultExam } from '@shared/report-cards'
import type { Exam, Mark, Section, Student, Subject } from '@/mock/types'
import { exams as fixtureExams } from '@/mock/data/academics'
import { subjects as fixtureSubjects } from '@/mock/data/school'
import type { Bridge } from '@/data/people/bridge'
import type { ExamMeta, IdPair, ModerationEntry, PaperEntry } from '@/store/examsCache'

export interface ExamIdMap {
  exam: (apiId: string, name: string) => string
  section: (apiId: string) => string
  subject: (apiId: string) => string
  staff: (apiId: string) => string
  student: (s: Pick<ApiPaperStudent, 'id' | 'admissionNo'>) => string
  ids: IdPair[]
  sections: Section[]
  subjects: Subject[]
  /** The staff the response named (who submitted, approved, sent back or moderated), by app id. */
  staffNames: Record<string, string>
}

/** How the ids a response names become app ids. `known`: earlier loads' mapping, for ids this response doesn't name. */
export function examIdMap(refs: LearningRefs, bridge: Bridge, demo: boolean, known: Record<string, string> = {}): ExamIdMap {
  const ids: IdPair[] = []
  const section = new Map<string, string>()
  const subject = new Map<string, string>()
  const staff = new Map<string, string>()
  const sections: Section[] = []
  const subjects: Subject[] = []
  const staffNames: Record<string, string> = {}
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
    staffNames[app] = t.name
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
    staffNames,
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
    ...(p.decidedBy ? { decidedBy: m.staff(p.decidedBy) } : {}),
    ...(p.decidedByRole ? { decidedByRole: p.decidedByRole } : {}),
    ...(p.decidedAt ? { decidedAt: p.decidedAt } : {}),
    ...(p.sentBackBy ? { sentBackBy: m.staff(p.sentBackBy) } : {}),
    ...(p.sentBackAt ? { sentBackAt: p.sentBackAt } : {}),
    ...(p.sentBackReason ? { sentBackReason: p.sentBackReason } : {}),
    moderations: p.moderations ?? 0,
  }
}

/** A change the exam cell made to a mark, with app ids and marks as the screens print them. */
export function moderationFrom(x: ApiMarkModeration, studentOf: (apiId: string) => string, m: ExamIdMap): ModerationEntry {
  const had = x.oldAbsent || x.oldMarks !== null
  return {
    id: x.id,
    studentId: studentOf(x.studentId),
    kind: x.kind,
    from: !had ? null : x.oldAbsent ? 'AB' : x.oldMarks,
    to: x.newAbsent ? 'AB' : (x.newMarks ?? 0),
    reason: x.reason,
    ...(x.byStaffId ? { by: m.staff(x.byStaffId) } : {}),
    at: x.at,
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
  const studentOf = (apiId: string) => appOf.get(apiId) ?? apiId
  return {
    paper,
    exam: examFrom(body.exam, [paper], examId),
    meta: { apiId: body.exam.id, publishedOn: body.exam.publishedOn },
    students,
    marks,
    moderations: (body.moderations ?? []).map((x) => moderationFrom(x, studentOf, m)),
  }
}

// ── Results and report cards (Prompt 26) ────────────────────────────────────────────────────────────────────────────

/** A frozen card with its ids turned into app ids (the student, the class, the exam, each subject). */
export function cardFrom(card: ApiReportCard, m: ExamIdMap): ApiReportCard {
  return {
    ...card,
    exam: { ...card.exam, id: m.exam(card.exam.id, card.exam.name) },
    student: {
      ...card.student,
      id: m.student({ id: card.student.id, admissionNo: card.student.admissionNo }),
      sectionId: m.section(card.student.sectionId),
    },
    subjects: card.subjects.map((s) => ({ ...s, subjectId: m.subject(s.subjectId) })),
  }
}

/** An exam as a student's results name it: the student's class and its papers only. */
export function resultExamFrom(e: ResultExam, sectionId: string, published: boolean, m: ExamIdMap): { exam: Exam; meta: ExamMeta } {
  const id = m.exam(e.id, e.name)
  return {
    exam: {
      id,
      name: e.name,
      term: e.term,
      sectionIds: [sectionId],
      subjects: e.papers.map((p) => ({ subjectId: m.subject(p.subjectId), maxMarks: p.maxMarks, date: p.date })),
      // What matters to a family is whether results are out; an exam still to come reads as "marks entry".
      status: published ? 'published' : 'marks_entry',
    },
    meta: { apiId: e.id, publishedOn: e.publishedOn },
  }
}
