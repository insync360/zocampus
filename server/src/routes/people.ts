// Two minimal reads that put scope and field rules to work (Prompt 6); Prompt 9 builds the Students and Staff
// modules on the same pattern.
//
//   GET /sections/:id/students   students.view, in scope: a teacher's own sections, the whole school for the office;
//                                guardian phones only with the role's guardian_phones flag
//   GET /staff/:id               hr.view; basic pay only with the role's salaries flag
//
// Scope is checked before the lookup, so a teacher learns nothing about a section that isn't hers (403 whether it
// exists or not); whole-school roles get 404 for an id that isn't there.
import { and, asc, eq, inArray } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import type { FieldKey } from '@shared/permissions'
import { classes, enrolments, guardians, sections, staff, studentGuardians, students } from '../db/core-schema'
import { signedIn } from '../auth/middleware'
import { withSchool } from '../db/school-scope'
import { authorize, hideFields, permission } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'

const byId = z.object({ id: z.uuid() })

/** Response properties guarded by a field rule. */
export const SECTION_FIELDS: Record<string, FieldKey> = { phone: 'guardian_phones' }
export const STAFF_FIELDS: Record<string, FieldKey> = { basicPayPaise: 'salaries' }

export function peopleRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/sections/:id/students', permission('students.view'), validate('param', byId), async (c) => {
    const session = signedIn(c)
    const { id } = c.req.valid('param')
    const principal = await authorize(c, 'students.view', { sectionId: id })
    const body = await withSchool(c.var.deps.db, session.schoolId, async ({ tx }) => {
      const [section] = await tx
        .select({
          id: sections.id,
          name: sections.name,
          className: classes.name,
          academicYearId: sections.academicYearId,
        })
        .from(sections)
        .innerJoin(classes, and(eq(classes.schoolId, sections.schoolId), eq(classes.id, sections.classId)))
        .where(eq(sections.id, id))
      if (!section) throw new AppError('not_found', 'No such section.')
      const roster = await tx
        .select({
          id: students.id,
          admissionNo: students.admissionNo,
          firstName: students.firstName,
          lastName: students.lastName,
          rollNo: enrolments.rollNo,
        })
        .from(enrolments)
        .innerJoin(students, and(eq(students.schoolId, enrolments.schoolId), eq(students.id, enrolments.studentId)))
        .where(
          and(
            eq(enrolments.sectionId, id),
            eq(enrolments.academicYearId, section.academicYearId),
            eq(enrolments.status, 'active'),
          ),
        )
        .orderBy(asc(enrolments.rollNo), asc(students.firstName))
      const links = roster.length
        ? await tx
            .select({
              studentId: studentGuardians.studentId,
              relation: studentGuardians.relation,
              isPrimary: studentGuardians.isPrimary,
              name: guardians.name,
              phone: guardians.phone,
            })
            .from(studentGuardians)
            .innerJoin(
              guardians,
              and(eq(guardians.schoolId, studentGuardians.schoolId), eq(guardians.id, studentGuardians.guardianId)),
            )
            .where(
              inArray(
                studentGuardians.studentId,
                roster.map((s) => s.id),
              ),
            )
            .orderBy(asc(guardians.name))
        : []
      return {
        section: { id: section.id, name: `${section.className}-${section.name}` },
        students: roster.map((s) => ({
          id: s.id,
          admissionNo: s.admissionNo,
          name: [s.firstName, s.lastName].filter(Boolean).join(' '),
          rollNo: s.rollNo,
          guardians: links
            .filter((g) => g.studentId === s.id)
            .map((g) => ({ name: g.name, relation: g.relation, isPrimary: g.isPrimary, phone: g.phone })),
        })),
      }
    })
    return c.json(hideFields(principal, body, SECTION_FIELDS))
  })

  r.get('/staff/:id', permission('hr.view'), validate('param', byId), async (c) => {
    const session = signedIn(c)
    const { id } = c.req.valid('param')
    const principal = await authorize(c, 'hr.view', { staffId: id })
    const [row] = await withSchool(c.var.deps.db, session.schoolId, ({ tx }) =>
      tx
        .select({
          id: staff.id,
          employeeId: staff.employeeId,
          name: staff.name,
          staffType: staff.staffType,
          department: staff.department,
          designation: staff.designation,
          joiningDate: staff.joiningDate,
          employmentType: staff.employmentType,
          status: staff.status,
          basicPayPaise: staff.basicPayPaise,
        })
        .from(staff)
        .where(eq(staff.id, id)),
    )
    if (!row) throw new AppError('not_found', 'No such staff member.')
    return c.json(hideFields(principal, row, STAFF_FIELDS))
  })

  return r
}
