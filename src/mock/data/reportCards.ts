// Console Academics and Exams fixtures (Prompt 22): term dates and report-card co-scholastic grades.
import { students } from './students'
import { createRng } from './util'

/** The three terms of 2026-27. New syllabus plans default to Term 2. */
export const TERMS = [
  { name: 'Term 1', months: 'Jun–Sep', start: '2026-06-01', end: '2026-09-30' },
  { name: 'Term 2', months: 'Oct–Dec', start: '2026-10-01', end: '2026-12-31' },
  { name: 'Term 3', months: 'Jan–Mar', start: '2027-01-04', end: '2027-03-31' },
] as const

/** CBSE co-scholastic areas on the report card, graded A (outstanding), B (very good) or C (fair). */
export const CO_SCHOLASTIC_AREAS = ['Work education', 'Art education', 'Health and physical education', 'Discipline'] as const

export const CO_SCHOLASTIC_SCALE = 'A: Outstanding · B: Very good · C: Fair'

/** Rahul's grades are fixed for the demo; everyone else's come from a fixed seed. */
const FIXED: Record<string, string[]> = {
  'stu-rahul': ['A', 'B', 'A', 'A'],
  'stu-ananya': ['A', 'A', 'B', 'A'],
}

function build(): Record<string, string[]> {
  const rng = createRng(2222)
  const grade = () => {
    const r = rng.next()
    return r < 0.45 ? 'A' : r < 0.9 ? 'B' : 'C'
  }
  return Object.fromEntries(students.map((s) => [s.id, FIXED[s.id] ?? CO_SCHOLASTIC_AREAS.map(grade)]))
}

/** studentId → one grade per CO_SCHOLASTIC_AREAS entry. Students added this session get B. */
export const coScholasticGrades: Record<string, string[]> = build()

/**
 * The class teacher's remark for the term on the report card (the monthly reports carry "this month" remarks). They agree
 * with the Sharma children's July and August remarks; everyone else gets a generic term remark.
 */
export const termRemarks: Record<string, string> = {
  'stu-rahul': 'Rahul has shown consistent improvement this term and takes an active part in Maths. Regular revision will help him before the board exams.',
  'stu-ananya': 'Ananya has had a confident term: she reads fluently, helps classmates in group work and should keep practising her multiplication tables.',
}
