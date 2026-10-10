import type { ModuleKey } from '@/lib/design'
import { formatINR } from '@/lib/format'
import { FINE_PER_DAY } from '@/mock'
import { REPORT_AVAILABILITY, type ReportAvailability } from '@shared/dashboards'

export interface ReportMeta {
  id: string
  title: string
  description: string
  module: ModuleKey
  /** Opened from the compliance checks, not listed in the library. */
  hidden?: boolean
}

/** The report library, in the order the cards appear. Every figure comes from the screen the report summarises. */
export const REPORTS: ReportMeta[] = [
  { id: 'attendance-register', title: 'Attendance register', module: 'att', description: "Today's morning register for every section: present, total, and who marked it when." },
  { id: 'below-threshold', title: 'Below-threshold students', module: 'att', description: 'Students whose attendance is under the level you choose.' },
  { id: 'fee-collection', title: 'Fee collection', module: 'fin', description: 'Whole-school collections by day or month, the same figures as the dashboard.' },
  { id: 'outstanding-by-class', title: 'Outstanding by class', module: 'fin', description: 'What each class still owes, and how much of it is overdue.' },
  { id: 'concession-register', title: 'Concession register', module: 'fin', description: 'Every concession on a fee account, with who approved it.' },
  { id: 'defaulters', title: 'Defaulters', module: 'fin', description: 'Students with fees past the due date, and when they were last reminded.' },
  { id: 'payroll-register', title: 'Payroll register', module: 'hr', description: 'Salary register for a payroll month: days paid, LOP, gross, deductions and net.' },
  { id: 'syllabus-pacing', title: 'Syllabus pacing', module: 'aca', description: 'Each class-subject plan against where it should be today.' },
  { id: 'exam-analysis', title: 'Exam analysis', module: 'aca', description: 'Class averages, toppers and subject averages for an exam.' },
  { id: 'admissions-funnel', title: 'Admissions funnel', module: 'adm', description: 'How far enquiries got, stage by stage, for the season or this week.' },
  { id: 'transport-roster', title: 'Transport roster', module: 'ops', description: 'Who rides each bus, by stop and pickup time, with a parent phone.' },
  { id: 'library-overdue', title: 'Library overdue', module: 'ops', description: `Books past their due date and the fine so far (${formatINR(FINE_PER_DAY)} a day).` },
  { id: 'data-gaps', title: 'Missing student data', module: 'stu', description: 'Students with a field that UDISE+ or the board needs still blank.', hidden: true },
]

export const REPORT_GROUPS: { module: ModuleKey; label: string }[] = [
  { module: 'att', label: 'Attendance' },
  { module: 'fin', label: 'Finance' },
  { module: 'hr', label: 'HR and payroll' },
  { module: 'aca', label: 'Academics' },
  { module: 'adm', label: 'Admissions' },
  { module: 'ops', label: 'Operations' },
]

export const reportById = (id?: string) => REPORTS.find((r) => r.id === id)

/**
 * Where a report stands for a real school (Prompt 27; shared/dashboards.ts): on real data, waiting for its module
 * (the reason is shown), or a v1.1 module ("Coming in v1.1"). The demo school keeps every report.
 */
export function reportAvailability(id: string): ReportAvailability {
  return (REPORT_AVAILABILITY as Record<string, ReportAvailability | undefined>)[id] ?? { state: 'live' }
}
