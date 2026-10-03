// The demo bridge (temporary, Prompt 9 until the last module moves): the demo school's database was seeded from
// src/mock, so its people are the mock's people under new ids. Modules that are still on the mock store (attendance,
// fees, marks, transport, remarks …) key their records by the mock's ids ("stu-rahul", "stf-priya"), so for the demo
// school an API record keeps its mock id when a natural key matches:
//
//   students   admission number      staff      employee id
//   sections   class + section name  guardians  phone (or name) among that student's mock guardians
//
// Any other school, and any record the mock doesn't know (added through the API), uses the API's UUID. Remove this file
// when no screen reads people-keyed data from the mock any more (docs/backend/ui-migration-pattern.md).
import type { ApiGuardian, SectionRef } from '@shared/people'
import { sections as fixtureSections } from '@/mock/data/school'
import { schoolSections } from '@/mock/data/console'
import { staff as fixtureStaff } from '@/mock/data/staff'
import { guardians as fixtureGuardians, students as fixtureStudents } from '@/mock/data/students'

/** The demo school's subdomain (server/db/seed/aarambh.json). */
export const DEMO_SCHOOL = 'aarambh'

export interface Bridge {
  student: (apiId: string, admissionNo: string) => string
  staff: (apiId: string, employeeId: string) => string
  section: (ref: SectionRef) => string
  /** `studentAppId` is the student's app id (a mock id when bridged). */
  guardian: (g: Pick<ApiGuardian, 'id' | 'name' | 'phone'>, studentAppId: string) => string
}

const digits = (phone: string | undefined) => (phone ?? '').replace(/\D/g, '').slice(-10)

export const identityBridge: Bridge = {
  student: (apiId) => apiId,
  staff: (apiId) => apiId,
  section: (ref) => ref.id,
  guardian: (g) => g.id,
}

let demo: Bridge | null = null

function demoBridge(): Bridge {
  if (demo) return demo
  const studentByAdmission = new Map(fixtureStudents.map((s) => [s.admissionNo, s] as const))
  const staffByEmployeeId = new Map(fixtureStaff.map((s) => [s.employeeId, s.id] as const))
  const sectionByName = new Map([...schoolSections, ...fixtureSections].map((s) => [`${s.className}-${s.sectionName}`, s.id] as const))
  const studentById = new Map(fixtureStudents.map((s) => [s.id, s] as const))
  const guardianById = new Map(fixtureGuardians.map((g) => [g.id, g] as const))
  demo = {
    student: (apiId, admissionNo) => studentByAdmission.get(admissionNo)?.id ?? apiId,
    staff: (apiId, employeeId) => staffByEmployeeId.get(employeeId) ?? apiId,
    section: (ref) => sectionByName.get(`${ref.className}-${ref.sectionName}`) ?? ref.id,
    guardian: (g, studentAppId) => {
      const candidates = (studentById.get(studentAppId)?.guardianIds ?? []).map((id) => guardianById.get(id)).filter((x) => x !== undefined)
      const byPhone = g.phone ? candidates.find((c) => digits(c.phone) === digits(g.phone)) : undefined
      return (byPhone ?? candidates.find((c) => c.name === g.name))?.id ?? g.id
    },
  }
  return demo
}

/** The bridge for a school: the demo school's mock ids, or the API's ids. */
export function bridgeFor(subdomain: string | null | undefined): Bridge {
  return subdomain === DEMO_SCHOOL ? demoBridge() : identityBridge
}
