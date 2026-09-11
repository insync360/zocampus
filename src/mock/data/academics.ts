import type { Chapter, ChapterStatus, Exam, Homework, Mark, ProgressReport, ReportRemark, SyllabusPlan } from '../types'
import { attendanceRecords, students } from './students'
import { createRng, toISO } from './util'

// ── Syllabus: Grade 10 Maths, 10-A, Priya Sharma ────────────────────────────
// Actual 61% (11 completed + 75% + 45%) vs expected 75% (15 of 20 chapters due by today).
type ChapterSeed = [title: string, targetStart: string, targetEnd: string, status: ChapterStatus, progressPct: number, actualEnd?: string]

const MATHS_10: ChapterSeed[] = [
  ['Real Numbers', '2026-04-06', '2026-04-18', 'completed', 100, '2026-04-17'],
  ['Polynomials', '2026-04-20', '2026-04-30', 'completed', 100, '2026-04-30'],
  ['Pair of Linear Equations in Two Variables', '2026-06-01', '2026-06-13', 'completed', 100, '2026-06-15'],
  ['Triangles', '2026-06-15', '2026-06-27', 'completed', 100, '2026-06-29'],
  ['Introduction to Trigonometry', '2026-06-29', '2026-07-08', 'completed', 100, '2026-07-10'],
  ['Some Applications of Trigonometry', '2026-07-09', '2026-07-17', 'completed', 100, '2026-07-18'],
  ['Coordinate Geometry', '2026-07-27', '2026-08-04', 'completed', 100, '2026-08-06'],
  ['Arithmetic Progressions', '2026-08-05', '2026-08-13', 'completed', 100, '2026-08-14'],
  ['Circles', '2026-08-14', '2026-08-20', 'completed', 100, '2026-08-22'],
  ['Statistics', '2026-08-17', '2026-08-22', 'completed', 100, '2026-08-26'],
  ['Probability', '2026-08-20', '2026-08-25', 'completed', 100, '2026-08-28'],
  ['Quadratic Equations', '2026-08-17', '2026-09-05', 'in_progress', 75],
  ['Areas Related to Circles', '2026-08-26', '2026-09-08', 'in_progress', 45],
  ['Surface Areas and Volumes', '2026-09-01', '2026-09-09', 'not_started', 0],
  ['Constructions (practice)', '2026-09-03', '2026-09-10', 'not_started', 0],
  ['Maths Lab Activities', '2026-09-16', '2026-09-30', 'not_started', 0],
  ['Case-study Problems', '2026-10-01', '2026-10-16', 'not_started', 0],
  ['Revision: Algebra', '2026-10-26', '2026-11-07', 'not_started', 0],
  ['Revision: Geometry and Trigonometry', '2026-11-09', '2026-11-21', 'not_started', 0],
  ['Revision: Mensuration and Statistics', '2026-11-23', '2026-12-05', 'not_started', 0],
]

const chapters: Chapter[] = MATHS_10.map(([title, targetStart, targetEnd, status, progressPct, actualEnd], i) => ({
  id: `ch-10a-mat-${String(i + 1).padStart(2, '0')}`,
  title,
  targetStart,
  targetEnd,
  actualEnd,
  progressPct,
  status,
}))

/** A plan with chapters spread evenly from June to December; the first `done` are complete. */
function simplePlan(id: string, sectionId: string, titles: string[], done: number, inProgressPct: number, lastUpdated: string): SyllabusPlan {
  const start = new Date(2026, 5, 1).getTime()
  const per = (190 * 86_400_000) / titles.length
  return {
    id,
    sectionId,
    subjectId: 'sub-mat',
    teacherId: 'stf-priya',
    lastUpdated,
    chapters: titles.map((title, i) => {
      const targetStart = toISO(new Date(start + i * per))
      const targetEnd = toISO(new Date(start + (i + 1) * per - 86_400_000))
      const status: ChapterStatus = i < done ? 'completed' : i === done ? 'in_progress' : 'not_started'
      return {
        id: `ch-${id.slice(4)}-${String(i + 1).padStart(2, '0')}`,
        title,
        targetStart,
        targetEnd,
        actualEnd: i < done ? targetEnd : undefined,
        progressPct: i < done ? 100 : i === done ? inProgressPct : 0,
        status,
      }
    }),
  }
}

const MATHS_9 = [
  'Number Systems', 'Polynomials', 'Coordinate Geometry', 'Linear Equations in Two Variables', "Introduction to Euclid's Geometry",
  'Lines and Angles', 'Triangles', 'Quadrilaterals', 'Circles', "Heron's Formula", 'Surface Areas and Volumes', 'Statistics',
]
const MATHS_8 = [
  'Rational Numbers', 'Linear Equations in One Variable', 'Understanding Quadrilaterals', 'Data Handling', 'Squares and Square Roots',
  'Cubes and Cube Roots', 'Comparing Quantities', 'Algebraic Expressions and Identities', 'Mensuration', 'Exponents and Powers',
  'Direct and Inverse Proportions', 'Factorisation', 'Introduction to Graphs',
]

/** Priya Sharma's Maths plans. 9-B was last updated 6 days ago (drives her reminder). */
export const syllabusPlans: SyllabusPlan[] = [
  { id: 'syl-10a-mat', sectionId: 'sec-10a', subjectId: 'sub-mat', teacherId: 'stf-priya', chapters, lastUpdated: '2026-09-08' },
  simplePlan('syl-9b-mat', 'sec-9b', MATHS_9, 5, 40, '2026-09-04'),
  simplePlan('syl-8a-mat', 'sec-8a', MATHS_8, 6, 60, '2026-09-09'),
]

// ── Homework (recent) ─────────────────────────────────────────────────────────
export const homework: Homework[] = [
  { id: 'hw-1', sectionId: 'sec-10a', subjectId: 'sub-mat', teacherId: 'stf-priya', title: 'Exercise 4.2', description: 'Quadratic equations: solve questions 1 to 8 using the quadratic formula. Show every step.', dueDate: '2026-09-11', postedAt: '2026-09-09T16:10', attachmentName: 'Exercise-4.2.pdf' },
  { id: 'hw-2', sectionId: 'sec-10a', subjectId: 'sub-sci', teacherId: 'stf-ravi', title: 'Life processes: diagram of the human heart', description: 'Draw and label the human heart in your record book.', dueDate: '2026-09-11', postedAt: '2026-09-08T15:20' },
  { id: 'hw-3', sectionId: 'sec-10a', subjectId: 'sub-eng', teacherId: 'stf-anitha', title: 'Letter to the editor', description: 'Write a letter (150 words) about traffic near schools.', dueDate: '2026-09-11', postedAt: '2026-09-09T13:40' },
  { id: 'hw-4', sectionId: 'sec-10a', subjectId: 'sub-sst', teacherId: 'stf-rajesh', title: 'Map work: major rivers of India', description: 'Mark the major rivers on the outline map provided in class.', dueDate: '2026-09-16', postedAt: '2026-09-09T15:05' },
  { id: 'hw-5', sectionId: 'sec-10a', subjectId: 'sub-hin', teacherId: 'stf-sunita', title: 'Kabir ke dohe', description: 'Learn the first five dohe and write their meanings.', dueDate: '2026-09-09', postedAt: '2026-09-07T12:30' },
  { id: 'hw-6', sectionId: 'sec-9b', subjectId: 'sub-mat', teacherId: 'stf-priya', title: 'Polynomials: Exercise 2.2', description: 'Questions 1 to 5 from the NCERT textbook.', dueDate: '2026-09-11', postedAt: '2026-09-09T11:15' },
  { id: 'hw-7', sectionId: 'sec-9b', subjectId: 'sub-eng', teacherId: 'stf-anitha', title: 'Reading: The Fun They Had', description: 'Read the chapter and answer the questions at the end.', dueDate: '2026-09-12', postedAt: '2026-09-10T09:40' },
  { id: 'hw-8', sectionId: 'sec-8a', subjectId: 'sub-sci', teacherId: 'stf-ravi', title: 'Crop production: project notes', description: 'Collect pictures of five farm tools and describe each.', dueDate: '2026-09-15', postedAt: '2026-09-09T14:10' },
  { id: 'hw-9', sectionId: 'sec-8a', subjectId: 'sub-mat', teacherId: 'stf-priya', title: 'Rational numbers worksheet', description: 'Complete the worksheet shared in class.', dueDate: '2026-09-09', postedAt: '2026-09-07T10:20', attachmentName: 'Rational-numbers.pdf' },
  { id: 'hw-10', sectionId: 'sec-6b', subjectId: 'sub-eng', teacherId: 'stf-rebecca', title: 'New words from A Tale of Two Birds', description: 'Write ten new words from the chapter with their meanings.', dueDate: '2026-09-11', postedAt: '2026-09-10T08:55' },
  { id: 'hw-11', sectionId: 'sec-6b', subjectId: 'sub-mat', teacherId: 'stf-venkatesh', title: 'Knowing our numbers: Exercise 1.1', description: 'Questions 1 to 4. Write numbers in the Indian system.', dueDate: '2026-09-11', postedAt: '2026-09-09T13:00' },
  { id: 'hw-12', sectionId: 'sec-6b', subjectId: 'sub-art', teacherId: 'stf-nandini', title: 'Rangoli design', description: 'Draw a rangoli design on an A4 sheet using any colours.', dueDate: '2026-09-18', postedAt: '2026-09-08T12:45' },
]

// ── Exams and marks ──────────────────────────────────────────────────────────
const CORE = ['sub-mat', 'sub-sci', 'sub-eng', 'sub-sst', 'sub-hin', 'sub-kan']
const SECTION_IDS = ['sec-10a', 'sec-9b', 'sec-8a', 'sec-6b']
const CT1_DATES = ['2026-06-22', '2026-06-23', '2026-06-24', '2026-06-25', '2026-06-26', '2026-06-27']
const UT1_DATES = ['2026-07-20', '2026-07-21', '2026-07-22', '2026-07-23', '2026-07-24', '2026-07-25']
const MID_DATES = ['2026-08-31', '2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04', '2026-09-05']

/** In date order. The June class test gives parents' progress chart a second published point. */
export const exams: Exam[] = [
  { id: 'ex-ct1', name: 'June Class Test', term: 'Term 1', sectionIds: SECTION_IDS, subjects: CORE.map((subjectId, i) => ({ subjectId, maxMarks: 20, date: CT1_DATES[i] })), status: 'published' },
  { id: 'ex-ut1', name: 'Unit Test 1', term: 'Term 1', sectionIds: SECTION_IDS, subjects: CORE.map((subjectId, i) => ({ subjectId, maxMarks: 25, date: UT1_DATES[i] })), status: 'published' },
  { id: 'ex-mid', name: 'Mid-term Examination', term: 'Term 1', sectionIds: SECTION_IDS, subjects: CORE.map((subjectId, i) => ({ subjectId, maxMarks: 80, date: MID_DATES[i] })), status: 'marks_entry' },
]

/**
 * Mid-term marks already entered. Social Science is still pending. Maths is done for 6-B, 10-A is a draft up to
 * roll 32 ("32 of 40 entered" on the teacher's marks screen), and 9-B and 8-A are blank.
 */
function midTermEntered(sectionId: string, subjectId: string, rollNo: number) {
  if (subjectId === 'sub-sst') return false
  if (subjectId === 'sub-mat') return sectionId === 'sec-6b' || (sectionId === 'sec-10a' && rollNo <= 32)
  return true
}

function buildMarks(): Mark[] {
  const rng = createRng(4545)
  // The June class test draws from its own stream so Unit Test 1 and Mid-term marks stay unchanged.
  const ctRng = createRng(6262)
  const absentOn = new Set(attendanceRecords.filter((r) => r.status === 'absent').map((r) => `${r.studentId}|${r.date}`))
  const marks: Mark[] = []
  for (const s of students) {
    const ability = s.id === 'stu-rahul' ? 0.82 : Math.min(0.95, Math.max(0.35, 0.7 + rng.normal() * 0.12))
    for (const exam of exams) {
      const r = exam.id === 'ex-ct1' ? ctRng : rng
      for (const { subjectId, maxMarks, date } of exam.subjects) {
        const entered = exam.id !== 'ex-mid' || midTermEntered(s.sectionId, subjectId, s.rollNo)
        const absent = entered && absentOn.has(`${s.id}|${date}`)
        const score = Math.min(1, Math.max(0.15, ability + r.normal() * 0.08))
        marks.push({ examId: exam.id, studentId: s.id, subjectId, marks: entered && !absent ? Math.round(score * maxMarks) : null, absent })
      }
    }
  }
  return marks
}

export const marks: Mark[] = buildMarks()

// ── Monthly progress reports ─────────────────────────────────────────────────
export const progressReports: ProgressReport[] = [
  { id: 'rep-2026-08', title: 'August progress report', month: '2026-08', publishedOn: '2026-09-09', sectionIds: SECTION_IDS },
  { id: 'rep-2026-07', title: 'July progress report', month: '2026-07', publishedOn: '2026-08-07', sectionIds: SECTION_IDS },
]

/** Class teachers' remarks for the Sharma children. Other students fall back to a generic remark. */
export const reportRemarks: ReportRemark[] = [
  { reportId: 'rep-2026-08', studentId: 'stu-rahul', academics: 'Good', behaviour: 'Very good', sports: 'Cricket', interest: 'Drawing', observation: 'Rahul has shown consistent improvement this month.' },
  { reportId: 'rep-2026-07', studentId: 'stu-rahul', academics: 'Good', behaviour: 'Good', sports: 'Cricket', interest: 'Drawing', observation: 'Rahul settled well into the new term and takes an active part in Maths.' },
  { reportId: 'rep-2026-08', studentId: 'stu-ananya', academics: 'Very good', behaviour: 'Very good', sports: 'Athletics', interest: 'Music', observation: 'Ananya reads fluently and helps classmates during group work.' },
  { reportId: 'rep-2026-07', studentId: 'stu-ananya', academics: 'Good', behaviour: 'Very good', sports: 'Athletics', interest: 'Music', observation: 'Ananya is confident in class discussions and should practise her multiplication tables.' },
]
