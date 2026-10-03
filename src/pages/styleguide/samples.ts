// The styleguide's sample people (Rahul, his fees and bus, the principal), read from the demo school's static
// fixtures when a story renders, never at import time. The store's selectors (getStudent and the rest) read the API
// cache in a signed-in session, where a real school has none of the demo's people, so a module-scope read would throw
// for everyone the moment the module loads. Every value has a fallback, so the styleguide renders anyway.
import { formatTime } from '@/lib/format'
import { routes } from '@/mock/data/school'
import { feeAccounts, guardians, students } from '@/mock/data/students'
import { staff } from '@/mock/data/staff'
import { fullName, sectionLabel } from '@/mock'

export interface StyleguideSamples {
  rahul: {
    name: string
    className: string
    roll: number
    attendance: number
    transport: { route: string; area: string; pickupTime: string }
  }
  rahulFees: { due: number; dueDate: string; annual: number }
  principal: { name: string; designation: string }
  guardianNames: string[]
}

let cached: StyleguideSamples | null = null

export function styleguideSamplePeople(): StyleguideSamples {
  if (cached) return cached
  const student = students.find((s) => s.id === 'stu-rahul')
  const account = feeAccounts.find((a) => a.studentId === 'stu-rahul')
  const route = student?.routeId ? routes.find((r) => r.id === student.routeId) : undefined
  const stop = route?.stops.find((s) => s.name === student?.stopName)
  const principal = staff.find((s) => s.id === 'stf-meera')
  const unpaid = account?.instalments.find((i) => i.status !== 'paid') ?? account?.instalments[0]
  cached = {
    rahul: {
      name: student ? fullName(student) : 'Rahul Sharma',
      className: student ? sectionLabel(student.sectionId) : '10-A',
      roll: student?.rollNo ?? 12,
      attendance: (student?.attendancePct ?? 94) / 100,
      transport: {
        route: route?.name ?? 'Route 3',
        area: route?.area ?? 'Jayanagar',
        pickupTime: formatTime(stop?.time ?? '07:42'),
      },
    },
    rahulFees: {
      due: account?.due ?? 20_000,
      dueDate: unpaid?.dueDate ?? '2026-09-15',
      annual: account?.annualFee ?? 60_000,
    },
    principal: { name: principal?.name ?? 'Meera Nair', designation: principal?.designation ?? 'Principal' },
    guardianNames: student
      ? guardians.filter((g) => student.guardianIds?.includes(g.id)).map((g) => g.name)
      : ['Suresh Sharma', 'Kavita Sharma'],
  }
  return cached
}

/** A demo staff member's name from the static fixture (the id itself if it isn't there). */
export function sampleStaffName(id: string | undefined): string {
  return staff.find((s) => s.id === id)?.name ?? id ?? ''
}

/** A demo student's full name from the static fixture (the id itself if it isn't there). */
export function sampleStudentName(id: string): string {
  const student = students.find((s) => s.id === id)
  return student ? fullName(student) : id
}
