// Sample data used only by /styleguide stories, derived from the real fixtures.
import { ABSENT_STREAK_IDS, feeAccounts, students } from './data/students'
import { sections } from './data/school'

export interface SampleStudentRow {
  id: string
  admissionNo: string
  name: string
  className: string
  roll: number
  /** fraction */
  attendance: number
  feeDue: number
}

const label = (sectionId: string) => {
  const s = sections.find((x) => x.id === sectionId)!
  return `${s.className}-${s.sectionName}`
}

/** First 15 students of 10-A and 9-B (includes Rahul, roll 12). */
export const sampleStudentRows: SampleStudentRow[] = students
  .filter((s) => (s.sectionId === 'sec-10a' || s.sectionId === 'sec-9b') && s.rollNo <= 15)
  .map((s) => ({
    id: s.id,
    admissionNo: s.admissionNo,
    name: `${s.firstName} ${s.lastName}`,
    className: label(s.sectionId),
    roll: s.rollNo,
    attendance: s.attendancePct / 100,
    feeDue: feeAccounts.find((a) => a.studentId === s.id)?.due ?? 0,
  }))

/** Sample counts for modules whose screens arrive in later prompts. */
export const styleguideSamples = {
  newEnquiries: 18,
  unreadMessages: 6,
  busesOnRoute: 12,
  reportsReady: 4,
  aiQuestions: 32,
  absentStreakStudents: ABSENT_STREAK_IDS.length,
}
