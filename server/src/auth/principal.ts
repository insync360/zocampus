// The principal for can() (shared/permissions.ts): who is asking, loaded once per request and kept on the context.
// Role and scope come from the session and user_roles; the role's row of the school's permission table and its field
// flags from role_permissions / field_permissions; a teacher's sections (this year's sections she is class teacher
// of, until the timetable's subject assignments arrive in Prompt 12) and a parent's children (every active student
// linked to a guardian with the person's phone, as /me lists them).
import type { Context } from 'hono'
import { and, eq, sql } from 'drizzle-orm'
import { DEFAULT_SCOPE } from '@shared/auth'
import {
  can,
  FIXED_ACTIONS,
  holdsFixedAction,
  isMatrixRole,
  moduleLevelsOf,
  supportPrincipal,
  type FixedAction,
  type MyPermissions,
  type Principal,
  type SupportPrincipal,
} from '@shared/permissions'
import type { SupportContext } from '../support/context'
import { academicYears, guardians, sections, staff, studentGuardians, students } from '../db/core-schema'
import { userRoles } from '../db/auth-schema'
import { withSchool } from '../db/school-scope'
import type { AppEnv } from '../http/types'
import { AppError } from '../lib/errors'
import { loadRolePermissions } from '../permissions/store'
import { hostelBuildingIdsOf } from '../hostel/wardens'
import { findUserById } from './users'

/** The request's principal (401 without a signed-in school session). Loaded on first use, then reused. */
export async function principalOf(c: Context<AppEnv>): Promise<Principal> {
  const cached = c.var.principal
  if (cached) return cached
  // A support view: nobody at the school. Its principal is built from the grant alone (view-only; can() answers it
  // from SUPPORT_VIEW_ACTIONS), never from user_roles or the school's permission table.
  const support = c.var.support
  if (support) {
    const viewer = supportPrincipal(supportIdentity(support))
    c.set('principal', viewer)
    return viewer
  }
  const session = c.var.session
  if (!session) throw new AppError('unauthorized', 'Sign in to continue.')
  const { db } = c.var.deps
  const role = session.activeRole
  const phone = role === 'parent' ? ((await findUserById(db, session.userId))?.phone ?? null) : null
  const principal = await withSchool(db, session.schoolId, async (scope) => {
    const { tx } = scope
    const [held] = await tx
      .select({ scope: userRoles.scope })
      .from(userRoles)
      .where(and(eq(userRoles.userId, session.userId), eq(userRoles.role, role)))
    // authenticate() already refused a session whose role is gone; this is the same check, failing closed.
    if (!held) throw new AppError('forbidden', "You don't have that role at this school.")
    const [me] = await tx
      .select({ id: staff.id, admissionsField: staff.admissionsField })
      .from(staff)
      .where(eq(staff.userId, session.userId))
    const staffId = me?.id ?? null
    const sectionIds =
      held.scope === 'own_sections' && staffId
        ? (
            await tx
              .select({ id: sections.id })
              .from(sections)
              .innerJoin(
                academicYears,
                and(eq(academicYears.schoolId, sections.schoolId), eq(academicYears.id, sections.academicYearId)),
              )
              .where(and(eq(sections.classTeacherId, staffId), sql`${academicYears.id} = (SELECT app_year_id())`))
          ).map((r) => r.id)
        : []
    const childIds =
      held.scope === 'own_children' && phone
        ? (
            await tx
              .selectDistinct({ id: students.id })
              .from(guardians)
              .innerJoin(
                studentGuardians,
                and(eq(studentGuardians.schoolId, guardians.schoolId), eq(studentGuardians.guardianId, guardians.id)),
              )
              .innerJoin(
                students,
                and(eq(students.schoolId, studentGuardians.schoolId), eq(students.id, studentGuardians.studentId)),
              )
              .where(and(eq(guardians.phone, phone), sql`${students.status} = 'active'`))
          ).map((r) => r.id)
        : []
    // Hostel: the buildings the person is listed as warden of (a grant of its own, whatever their role; never a parent's).
    const hostelBuildingIds = staffId && role !== 'parent' ? await hostelBuildingIdsOf(scope, staffId) : []
    const table = isMatrixRole(role) ? await loadRolePermissions(scope, role) : { modules: {}, fields: {} }
    const p: Principal = {
      userId: session.userId,
      role,
      scope: held.scope ?? DEFAULT_SCOPE[role],
      staffId,
      sectionIds,
      childIds,
      modules: moduleLevelsOf(role, table.modules),
      fields: table.fields,
      // Admissions field visits (Phase 4): the staff profile's "Admissions visits" switch (can() reads it).
      admissionsField: me?.admissionsField ?? false,
      hostelBuildingIds,
    }
    return p
  })
  c.set('principal', principal)
  return principal
}

export function supportIdentity(view: SupportContext): SupportPrincipal {
  return { grantId: view.grantId, platformUserId: view.platformUserId, name: view.name }
}

/** What /me tells the app about the person's own permissions (for hiding controls). */
export function myPermissions(p: Principal): MyPermissions {
  return {
    scope: p.scope,
    modules: p.modules,
    fields: p.fields,
    // A support view holds only what can() gives it: the read-only settings, never a fixed action of the role its
    // screens are drawn as.
    actions: (Object.keys(FIXED_ACTIONS) as FixedAction[]).filter((a) =>
      p.support ? can(p, a) : holdsFixedAction(p, a) && !idleWarden(p, a),
    ),
  }
}

/** A warden (scope own_hostel) listed against no building can take no hostel action yet: /me says so. */
function idleWarden(p: Principal, action: FixedAction): boolean {
  return p.scope === 'own_hostel' && action.startsWith('hostel.') && (p.hostelBuildingIds?.length ?? 0) === 0
}
