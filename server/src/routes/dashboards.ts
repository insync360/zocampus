// Dashboards and reports on real data (Prompt 27; PRD ACA-6, CMP-5). The contract is shared/dashboards.ts; the
// figures are worked out in src/dashboards/ (facts.ts, kept per school for 60 seconds by cache.ts).
//
//   GET  /dashboard/school              dashboard.view, whole school   the tiles and the "Needs attention" alerts;
//                                                                      each block needs its own module's View
//   GET  /dashboard/students            students.view + scope          attendance this year and fee status per
//                                                                      student: the whole school, a teacher's
//                                                                      sections, a parent's children
//   GET  /dashboard/staff               attendance.view, whole school  each staff member's attendance this year
//   GET  /reports/below-threshold       reports.view, whole school     (+ attendance.view and students.view)
//   GET  /reports/data-gaps             reports.view, whole school     (+ students.view)
//   GET  /compliance                    reports.view, whole school     the filings' readiness checks
//   POST /reports/exports               reports.export, whole school   a CSV file; audited before the first byte
//                                                                      (+ the report's own module's View)
//
// A figure the role may not see is left out of the response (and named in `hidden`), never sent as zero.
import { Hono, type Context } from 'hono'
import {
  ATTENDANCE_THRESHOLD,
  buildAttentionAlerts,
  DASHBOARD_BLOCKS,
  percentOf,
  type ApiSchoolDashboard,
  type ApiStaffFigures,
  type ApiStudentFigure,
  type ApiStudentFigures,
  type DashboardBlock,
  type ReportExport,
} from '@shared/dashboards'
import { can, canSeeField, type Action, type Principal } from '@shared/permissions'
import { audit, auditContextOf } from '../audit/audit'
import { signedIn } from '../auth/middleware'
import { principalOf } from '../auth/principal'
import type { SchoolFactsCache } from '../dashboards/cache'
import { complianceChecks } from '../dashboards/compliance'
import { scopedStudents, staffOnRolls } from '../dashboards/directory'
import { planReportExport, type Transaction } from '../dashboards/exports'
import { computeSchoolFacts, scopedStudentFigures, type SchoolFacts } from '../dashboards/facts'
import { schoolDay } from '../learning/common'
import { belowThresholdReport, dataGapsReport } from '../dashboards/reports'
import { viewYearLabel } from '../db/view-year'
import { withSchool } from '../db/school-scope'
import { authorizeList, hideFields, permission, withSchoolFor, schoolIdOf } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { belowThresholdQuery, dataGapsQuery, reportExportBody } from './dashboards-schemas'
import { readSchool } from './students'

const SCHOOL_ONLY = { scope: 'school-only' } as const

/** The module each dashboard block belongs to (the school's permission table decides who sees it). */
const BLOCK_ACTION: Record<DashboardBlock, Action> = {
  students: 'students.view',
  attendance: 'attendance.view',
  staff: 'attendance.view',
  syllabus: 'academics.view',
  fees: 'finance.view',
}

/** What each exported report reads, beyond reports.export. */
const EXPORT_NEEDS: Record<ReportExport, Action[]> = {
  'attendance-register': ['attendance.view'],
  'below-threshold': ['attendance.view', 'students.view'],
  'syllabus-pacing': ['academics.view'],
  'data-gaps': ['students.view'],
}

const REPORT_STUDENT_FIELDS = { guardianPhone: 'guardian_phones' } as const

function need(principal: Principal, ...actions: Action[]): void {
  for (const action of actions) {
    if (!can(principal, action)) throw new AppError('forbidden', "You don't have permission to see this report.")
  }
}

export function dashboardRoutes(cache: SchoolFactsCache) {
  const r = new Hono<AppEnv>()

  /** The school's figures: the kept ones while fresh, else worked out now (one computation per school at a time). */
  const factsOf = (c: Context<AppEnv>): Promise<SchoolFacts> => {
    const { db, clock } = c.var.deps
    const schoolId = schoolIdOf(c)
    const compute = () => withSchool(db, schoolId, (scope) => computeSchoolFacts(scope, clock))
    // A support view (Prompt 33) works its own figures out and keeps nothing: its transactions see less than the
    // school's (the private tables show it no rows), and what it computed must never be served to the school. The
    // kept figures are also the current year's: someone looking at another year (Prompt 34) gets that year's, worked
    // out for them and never kept.
    if (c.var.support || viewYearLabel()) return compute()
    return cache.get(schoolId, clock, compute)
  }

  r.get('/dashboard/school', permission('dashboard.view', SCHOOL_ONLY), async (c) => {
    const principal = await principalOf(c)
    const facts = await factsOf(c)
    const sees = (block: DashboardBlock) => can(principal, BLOCK_ACTION[block])
    const dues = sees('fees') && canSeeField(principal, 'fee_dues')
    const body: ApiSchoolDashboard = {
      today: facts.today,
      time: facts.time,
      computedAt: facts.computedAt.toISOString(),
      hidden: DASHBOARD_BLOCKS.filter((b) => !sees(b)),
      ...(sees('students') ? { students: facts.students } : {}),
      ...(sees('attendance') ? { attendance: facts.attendance } : {}),
      ...(sees('staff') ? { staff: facts.staff } : {}),
      ...(sees('syllabus') ? { syllabus: facts.syllabus } : {}),
      ...(sees('fees') && facts.fees
        ? {
            fees: {
              today: facts.fees.today,
              collectedTodayPaise: facts.fees.collectedTodayPaise,
              collectedThisMonthPaise: facts.fees.collectedThisMonthPaise,
              ...(dues
                ? {
                    outstandingPaise: facts.fees.outstandingPaise,
                    outstandingStudents: facts.fees.outstandingStudents,
                  }
                : {}),
            },
          }
        : {}),
      alerts: buildAttentionAlerts({
        ...(sees('syllabus') ? { syllabus: facts.alertFacts.syllabus } : {}),
        ...(sees('attendance')
          ? { lowAttendance: facts.alertFacts.lowAttendance, registers: facts.alertFacts.registers }
          : {}),
        ...(dues && facts.alertFacts.fees ? { fees: facts.alertFacts.fees } : {}),
      }),
    }
    return c.json(body)
  })

  r.get('/dashboard/students', permission('students.view'), async (c) => {
    // A teacher: the students of her sections; a parent: their own children; the office: everyone.
    const scope = await authorizeList(c, 'students.view')
    const principal = await principalOf(c)
    const attendance = can(principal, 'attendance.view')
    const feeStatus = can(principal, 'finance.view') && canSeeField(principal, 'fee_dues')
    const students = await readSchool(c, (s) => scopedStudents(s, scope))
    // The office reads the school's kept figures; a teacher or a parent has only their own students' worked out
    // (a few students by the student index), never the whole school's.
    const facts =
      'all' in scope
        ? await factsOf(c)
        : await readSchool(c, (s) =>
            scopedStudentFigures(
              s,
              c.var.deps.clock,
              students.map((x) => x.id),
              { attendance, feeStatus },
            ),
          )
    const body: ApiStudentFigures = {
      today: facts.today,
      from: facts.yearStartsOn,
      threshold: ATTENDANCE_THRESHOLD,
      shows: { attendance, feeStatus },
      students: students.map((s): ApiStudentFigure => {
        const year = facts.studentYear.get(s.id)
        return {
          studentId: s.id,
          admissionNo: s.admissionNo,
          ...(attendance
            ? { attendancePct: year ? percentOf(year.score, year.days) : null, attendanceDays: year?.days ?? 0 }
            : {}),
          ...(feeStatus ? { feeStatus: facts.feeStatus.get(s.id) ?? null } : {}),
        }
      }),
    }
    return c.json(body)
  })

  r.get('/dashboard/staff', permission('attendance.view', SCHOOL_ONLY), async (c) => {
    const facts = await factsOf(c)
    const staff = await readSchool(c, (scope) => staffOnRolls(scope, facts.today))
    const body: ApiStaffFigures = {
      today: facts.today,
      from: facts.yearStartsOn,
      staff: staff.map((s) => {
        const year = facts.staffYear.get(s.id)
        return {
          staffId: s.id,
          employeeId: s.employeeId,
          attendancePct: year ? percentOf(year.score, year.days) : null,
          days: year?.days ?? 0,
        }
      }),
    }
    return c.json(body)
  })

  r.get(
    '/reports/below-threshold',
    permission('reports.view', SCHOOL_ONLY),
    validate('query', belowThresholdQuery),
    async (c) => {
      const query = c.req.valid('query')
      const principal = await principalOf(c)
      need(principal, 'attendance.view', 'students.view')
      const facts = await factsOf(c)
      const report = await readSchool(c, (scope) =>
        belowThresholdReport(scope, facts, { threshold: query.threshold, sectionId: query.sectionId }),
      )
      return c.json(hideFields(principal, report, REPORT_STUDENT_FIELDS))
    },
  )

  r.get('/reports/data-gaps', permission('reports.view', SCHOOL_ONLY), validate('query', dataGapsQuery), async (c) => {
    const query = c.req.valid('query')
    const principal = await principalOf(c)
    need(principal, 'students.view')
    const report = await readSchool(c, (scope) => dataGapsReport(scope, { className: query.className }))
    return c.json(hideFields(principal, report, REPORT_STUDENT_FIELDS))
  })

  r.get('/compliance', permission('reports.view', SCHOOL_ONLY), async (c) => {
    const principal = await principalOf(c)
    const facts = await factsOf(c)
    const feeDay = c.var.deps.clock.todayIST()
    const body = await readSchool(c, (scope) =>
      complianceChecks(scope, facts, feeDay, {
        students: can(principal, 'students.view'),
        attendance: can(principal, 'attendance.view'),
        academics: can(principal, 'academics.view'),
        finance: can(principal, 'finance.view'),
        hr: can(principal, 'hr.view'),
        pay: can(principal, 'payroll.view') && principal.scope === 'school' && canSeeField(principal, 'salaries'),
      }),
    )
    return c.json(body)
  })

  r.post(
    '/reports/exports',
    permission('reports.export', SCHOOL_ONLY),
    validate('json', reportExportBody),
    async (c) => {
      const input = c.req.valid('json')
      const principal = await principalOf(c)
      need(principal, ...EXPORT_NEEDS[input.report])
      const { db } = c.var.deps
      const schoolId = signedIn(c).schoolId
      const run: Transaction = (fn) => withSchool(db, schoolId, fn)
      // Only the below-threshold file needs the school's figures; the others need just the school's day.
      const today = (await run((scope) => schoolDay(scope, c.var.deps.clock))).today
      const plan = await planReportExport(run, {
        body: input,
        today,
        facts: () => factsOf(c),
        showPhones: canSeeField(principal, 'guardian_phones'),
      })
      const { report, ...filters } = input
      // Audited before a byte leaves: who took which report out of School OS, as of which day, and how much of it.
      await withSchoolFor(c, (scope) =>
        audit(scope, auditContextOf(c), 'report.export', { type: 'report_export', key: report }, null, {
          report,
          file: plan.fileName,
          rows: plan.rows,
          asOf: today,
          ...(Object.keys(filters).length ? { filters } : {}),
        }),
      )
      const encoder = new TextEncoder()
      const log = c.var.log
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const next = await plan.body.next()
            if (next.done) controller.close()
            else controller.enqueue(encoder.encode(next.value))
          } catch (error) {
            // The file is already on its way: it can only be cut short (the download fails), never finished wrong.
            log.error({ err: error, report }, 'report export failed part-way')
            controller.error(error)
          }
        },
        async cancel() {
          await plan.body.return(undefined)
        },
      })
      return c.body(body, 200, {
        'content-type': plan.contentType,
        'content-disposition': `attachment; filename="${plan.fileName}"`,
        'cache-control': 'no-store',
        'x-export-rows': String(plan.rows),
      })
    },
  )

  return r
}
