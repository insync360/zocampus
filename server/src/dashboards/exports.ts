// Report exports (Prompt 27), on Prompt 20's pattern (src/fees/exports.ts): an export is planned first (its rows are
// counted, and one over REPORT_EXPORT_MAX_ROWS is refused, never cut short silently), audited by the route, then
// written a page at a time; a paged report reads each page in its own short transaction.
//
// Each file is the report as the viewer shows it, built by the same functions (./reports.ts), and ends with the
// screen's totals row, so a file opens with the same totals as the screen.
//
// CSV: UTF-8 with a byte-order mark, CRLF lines, text cells guarded against spreadsheet formulas (csvCell).
import {
  ATTENDANCE_THRESHOLD,
  REPORT_EXPORT_MAX_ROWS,
  REPORT_EXPORT_PAGE,
  reportFileName,
  type ReportExportBody,
} from '@shared/dashboards'
import { csvRow } from '@shared/fee-reports'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { directoryIds, directoryPage } from './directory'
import type { SchoolFacts } from './facts'
import { attendanceRegisterRows, belowThresholdReport, syllabusPacingRows } from './reports'

/** Runs one short transaction in the export's school. */
export type Transaction = <T>(fn: (scope: SchoolScope) => Promise<T>) => Promise<T>

export interface ReportExportInput {
  body: ReportExportBody
  /** The school's day (the report's "today"). */
  today: string
  /** The school's per-student figures (below-threshold only). */
  facts: () => Promise<SchoolFacts>
  /** The caller may see guardian phone numbers (the guardian_phones field rule). */
  showPhones: boolean
}

export interface ReportExportPlan {
  fileName: string
  contentType: string
  /** Data rows (sections, students, plans), for the audit entry; the totals row isn't counted. */
  rows: number
  body: AsyncGenerator<string>
}

const BOM = '﻿'
const ALL = { all: true } as const

function tooMany(rows: number): never {
  throw new AppError(
    'bad_request',
    `That is ${rows.toLocaleString('en-IN')} rows, more than one export holds (${REPORT_EXPORT_MAX_ROWS.toLocaleString('en-IN')}). Narrow the filters.`,
  )
}

type Cell = string | number | null

/** Rows already in hand, written a page at a time. */
async function* lines(header: Cell[], rows: Cell[][], footer: Cell[]): AsyncGenerator<string> {
  yield BOM + csvRow(header)
  for (let i = 0; i < rows.length; i += REPORT_EXPORT_PAGE) {
    yield rows
      .slice(i, i + REPORT_EXPORT_PAGE)
      .map((r) => csvRow(r))
      .join('')
  }
  yield csvRow(footer)
}

/** "94.5%" for present of total; blank when there is nothing to divide. */
export const rateCell = (present: number, total: number) =>
  total > 0 ? `${((present / total) * 100).toFixed(1)}%` : ''

export async function planReportExport(run: Transaction, input: ReportExportInput): Promise<ReportExportPlan> {
  const { body, today } = input
  const plan = (rows: number, content: AsyncGenerator<string>): ReportExportPlan => {
    if (rows > REPORT_EXPORT_MAX_ROWS) tooMany(rows)
    return { fileName: reportFileName(body.report, today), contentType: 'text/csv; charset=utf-8', rows, body: content }
  }
  const phone = (value: string | null | undefined): Cell[] => (input.showPhones ? [value ?? ''] : [])

  switch (body.report) {
    case 'attendance-register': {
      const rows = await run((scope) =>
        attendanceRegisterRows(scope, today, { className: body.className, status: body.status }),
      )
      const marked = rows.filter((r) => r.present !== null)
      const present = marked.reduce((s, r) => s + (r.present ?? 0), 0)
      const markedTotal = marked.reduce((s, r) => s + r.total, 0)
      return plan(
        rows.length,
        lines(
          ['Date', 'Section', 'Class teacher', 'Present', 'Strength', 'Attendance', 'Marked at', 'Marked by'],
          rows.map((r) => [
            today,
            r.section.label,
            r.classTeacher ?? '',
            r.present ?? 'Not marked',
            r.total,
            r.present === null ? '' : rateCell(r.present, r.total),
            r.markedAt ?? '',
            r.markedBy ?? '',
          ]),
          [
            'Total',
            `${rows.length} sections`,
            '',
            present,
            rows.reduce((s, r) => s + r.total, 0),
            rateCell(present, markedTotal),
            `${rows.length - marked.length} not marked`,
            '',
          ],
        ),
      )
    }
    case 'below-threshold': {
      const facts = await input.facts()
      const threshold = body.threshold ?? ATTENDANCE_THRESHOLD
      const report = await run((scope) =>
        belowThresholdReport(scope, facts, { threshold, sectionId: body.sectionId, cap: REPORT_EXPORT_MAX_ROWS + 1 }),
      )
      const rows = report.rows
      const avg = rows.length ? Math.round(rows.reduce((s, r) => s + r.attendancePct, 0) / rows.length) : null
      return plan(
        rows.length,
        lines(
          [
            'Student',
            'Admission no.',
            'Class',
            'Roll',
            'Attendance %',
            'Register days',
            'Parent',
            ...(input.showPhones ? ['Parent phone'] : []),
          ],
          rows.map((r) => [
            r.name,
            r.admissionNo,
            r.sectionLabel ?? '',
            r.rollNo,
            r.attendancePct,
            r.days,
            r.guardianName ?? '',
            ...phone(r.guardianPhone),
          ]),
          [
            'Total',
            `${rows.length} ${rows.length === 1 ? 'student' : 'students'} below ${threshold}%`,
            '',
            '',
            avg === null ? '' : `avg ${avg}`,
            '',
            `${report.from} to ${report.today}`,
            ...phone(''),
          ],
        ),
      )
    }
    case 'syllabus-pacing': {
      const rows = await run((scope) =>
        syllabusPacingRows(scope, today, { className: body.className, behind: body.behind }),
      )
      const avg = (k: 'expectedPct' | 'actualPct') =>
        rows.length ? Math.round(rows.reduce((s, r) => s + r.plan[k], 0) / rows.length) : null
      return plan(
        rows.length,
        lines(
          ['Class', 'Subject', 'Teacher', 'Expected %', 'Actual %', 'Gap (points behind)', 'Last updated'],
          rows.map((r) => [
            r.classLabel,
            r.subject,
            r.teacher,
            r.plan.expectedPct,
            r.plan.actualPct,
            r.plan.gap,
            r.plan.lastUpdated ?? '',
          ]),
          ['Total', `${rows.length} plans`, '', avg('expectedPct'), avg('actualPct'), '', `As of ${today}`],
        ),
      )
    }
    case 'data-gaps': {
      const filter = { scope: ALL, missingApaar: true, className: body.className }
      // The students are listed once (ids only, in the file's order), so a record changed while the file is written
      // can't shift the pages; the totals row counts the rows actually written.
      const ids = await run((scope) => directoryIds(scope, filter, REPORT_EXPORT_MAX_ROWS + 1))
      const count = ids.length
      const showPhones = input.showPhones
      async function* pages(): AsyncGenerator<string> {
        yield BOM +
          csvRow([
            'Student',
            'Admission no.',
            'Class',
            'Roll',
            'Missing',
            'Parent',
            ...(showPhones ? ['Parent phone'] : []),
          ])
        let written = 0
        for (let at = 0; at < ids.length; at += REPORT_EXPORT_PAGE) {
          const chunk = ids.slice(at, at + REPORT_EXPORT_PAGE)
          // Each page in its own short transaction, written before the next is read.
          const page = await run((scope) => directoryPage(scope, { ...filter, studentIds: chunk }, chunk.length))
          written += page.length
          if (!page.length) continue
          yield page
            .map((s) =>
              csvRow([
                s.name,
                s.admissionNo,
                s.sectionLabel ?? '',
                s.rollNo,
                'APAAR ID',
                s.guardianName ?? '',
                ...phone(s.guardianPhone),
              ]),
            )
            .join('')
        }
        yield csvRow(['Total', `${written} ${written === 1 ? 'student' : 'students'} without an APAAR ID`])
      }
      return plan(count, pages())
    }
  }
}
