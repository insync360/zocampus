// Who is warden of which building (hostel_wardens). Being listed is a grant of its own: it gives the person
// hostel.view and hostel.rollcall.take for those buildings only, whatever their staff role (shared/permissions.ts
// holdsFixedAction; Principal.hostelBuildingIds), and the warden role is limited to them (scope own_hostel).
import { and, asc, eq, inArray, ne } from 'drizzle-orm'
import type { ApiHostelWarden } from '@shared/hostel'
import { staff } from '../db/core-schema'
import { hostelWardens } from '../db/hostel-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'

/** The buildings a member of staff is listed against, in id order. */
export async function hostelBuildingIdsOf({ tx }: SchoolScope, staffId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: hostelWardens.buildingId })
    .from(hostelWardens)
    .where(eq(hostelWardens.staffId, staffId))
    .orderBy(asc(hostelWardens.buildingId))
  return rows.map((r) => r.id)
}

/** Each building's wardens, by name. */
export async function wardensOf(
  { tx }: SchoolScope,
  buildingIds: readonly string[],
): Promise<Map<string, ApiHostelWarden[]>> {
  const out = new Map<string, ApiHostelWarden[]>()
  if (buildingIds.length === 0) return out
  const rows = await tx
    .select({ buildingId: hostelWardens.buildingId, staffId: hostelWardens.staffId, name: staff.name })
    .from(hostelWardens)
    .innerJoin(staff, and(eq(staff.schoolId, hostelWardens.schoolId), eq(staff.id, hostelWardens.staffId)))
    .where(inArray(hostelWardens.buildingId, [...buildingIds]))
    .orderBy(asc(staff.name), asc(staff.id))
  for (const r of rows) {
    const list = out.get(r.buildingId) ?? []
    list.push({ staffId: r.staffId, name: r.name })
    out.set(r.buildingId, list)
  }
  return out
}

/**
 * Makes `staffIds` the building's whole warden list (the caller has locked the building). Every id must be a member of
 * this school's staff who has not left (400 otherwise). Returns the list before and after, sorted, for the audit.
 */
export async function setWardens(
  scope: SchoolScope,
  now: Date,
  buildingId: string,
  staffIds: readonly string[],
): Promise<{ before: string[]; after: string[] }> {
  const { tx } = scope
  if (staffIds.length > 0) {
    const found = await tx
      .select({ id: staff.id })
      .from(staff)
      .where(and(inArray(staff.id, [...staffIds]), ne(staff.status, 'left')))
    const ok = new Set(found.map((r) => r.id))
    const refused = staffIds.filter((id) => !ok.has(id))
    if (refused.length > 0) {
      throw new AppError('bad_request', 'Wardens must be people on the staff of this school who have not left.', {
        details: { staffIds: refused },
      })
    }
  }
  const current = await tx
    .select({ staffId: hostelWardens.staffId })
    .from(hostelWardens)
    .where(eq(hostelWardens.buildingId, buildingId))
  const before = current.map((r) => r.staffId).sort()
  const after = [...staffIds].sort()
  const removed = before.filter((id) => !after.includes(id))
  const added = after.filter((id) => !before.includes(id))
  if (removed.length > 0) {
    await tx
      .delete(hostelWardens)
      .where(and(eq(hostelWardens.buildingId, buildingId), inArray(hostelWardens.staffId, removed)))
  }
  if (added.length > 0) {
    await tx
      .insert(hostelWardens)
      .values(added.map((staffId) => ({ schoolId: scope.schoolId, buildingId, staffId, createdAt: now })))
  }
  return { before, after }
}
