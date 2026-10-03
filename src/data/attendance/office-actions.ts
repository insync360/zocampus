// Prompt 14's writes, under the store actions' names: a parent's leave request (applyStudentLeave), the class
// teacher's decision (setStudentLeaveStatus), the console's head count (recordSectionHeadcount), a staff member's
// check-in and out (checkIn / checkOut) and the office's manual entry (recordStaffAttendance). In an API session each
// calls the API, puts the answer in the cache and invalidates the affected queries; in a mock session it runs the
// store action, as the screens did before. They're async: screens await them and show the error on failure.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { StaffDayStatus } from '@shared/attendance-office'
import type { SectionHeadcount, StaffAttendanceEntry, StudentLeaveRequest } from '@/mock/types'
import { useDataStore } from '@/store/data'
import { useSession } from '@/store/session'
import { useAttendanceOfficeCache } from '@/store/attendanceOfficeCache'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { bridgeFor } from '@/data/people/bridge'
import { NotOnSchoolOsError } from '@/data/people/actions'
import { attendanceKeys } from './loaders'
import { officeApi, type OfficeApi } from './office-api'
import { leaveFrom, staffDayFrom } from './office-normalize'
import { officeSectionApiId, officeStaffApiId, officeStudentApiId } from './office-loaders'
import { attendanceToday } from './today'

export interface ApplyLeaveInput extends Omit<StudentLeaveRequest, 'id' | 'status' | 'appliedOn'> {
  /** One key per opening of the form: a resend of the same request is made once. */
  key?: string
}

export interface OfficeActions {
  applyStudentLeave: (input: ApplyLeaveInput) => Promise<void>
  setStudentLeaveStatus: (id: string, status: 'approved' | 'rejected', key?: string) => Promise<void>
  recordSectionHeadcount: (h: Omit<SectionHeadcount, 'markedAt'> & { key?: string }) => Promise<void>
  checkIn: (staffId: string) => Promise<void>
  checkOut: (staffId: string) => Promise<void>
  recordStaffAttendance: (e: Omit<StaffAttendanceEntry, 'at'> & { key?: string }) => Promise<void>
}

function mockActions(): OfficeActions {
  const store = () => useDataStore.getState()
  return {
    applyStudentLeave: async ({ key: _key, ...req }) => void store().applyStudentLeave(req),
    setStudentLeaveStatus: async (id, status) => store().setStudentLeaveStatus(id, status),
    recordSectionHeadcount: async ({ key: _key, ...h }) => store().recordSectionHeadcount(h),
    checkIn: async (staffId) => store().checkIn(staffId),
    checkOut: async (staffId) => store().checkOut(staffId),
    recordStaffAttendance: async ({ key: _key, ...e }) => store().recordStaffAttendance(e),
  }
}

const bridge = () => bridgeFor(useSession.getState().school?.subdomain)

/** The cache as it is when a write starts: an answer that arrives after a sign-out or role switch is dropped. */
function guardedCache() {
  const generation = useAttendanceOfficeCache.getState().generation
  return () => {
    const state = useAttendanceOfficeCache.getState()
    return state.generation === generation ? state : null
  }
}

export function apiActions(api: OfficeApi = officeApi, client: QueryClient = appQueryClient): OfficeActions {
  // Everything attendance reads (days, leave, Today, registers, staff days) shares the 'attendance' prefix.
  const refresh = () => client.invalidateQueries({ queryKey: attendanceKeys.all })
  const ingestStaffDay = (cache: ReturnType<typeof guardedCache>, day: Parameters<typeof staffDayFrom>[0]) => {
    const state = cache()
    if (!state) return
    const d = staffDayFrom(day, bridge())
    state.mapIds({ staff: { [d.staffId]: day.staffId } })
    state.ingestStaffDays([d], { from: d.date, to: d.date, staffId: d.staffId })
  }

  return {
    async applyStudentLeave({ studentId, from, to, reason, note, key }) {
      const apiId = officeStudentApiId(studentId)
      if (!apiId) throw new NotOnSchoolOsError("This child isn't on School OS. Reload the page and try again.")
      const cache = guardedCache()
      const created = await api.applyLeave({ studentId: apiId, from, to, reason, note: note ?? null }, key)
      cache()?.ingestLeave([leaveFrom(created, bridge())])
      await refresh()
    },

    async setStudentLeaveStatus(id, status, key) {
      const cache = guardedCache()
      const leave = cache()?.leave[id]
      if (!leave) throw new NotOnSchoolOsError("This request isn't on School OS. Reload the page and try again.")
      const decided = await api.decideLeave(leave.apiId, { decision: status === 'rejected' ? 'declined' : 'approved' }, key)
      cache()?.ingestLeave([leaveFrom(decided, bridge())])
      await refresh()
    },

    async recordSectionHeadcount({ sectionId, date, present, total, key }) {
      const apiId = officeSectionApiId(sectionId)
      if (!apiId) throw new NotOnSchoolOsError("This section isn't on School OS. Reload the page and try again.")
      await api.recordHeadcount({ sectionId: apiId, date, present, total }, key)
      await refresh()
    },

    async checkIn() {
      const cache = guardedCache()
      ingestStaffDay(cache, await api.checkIn(attendanceToday()))
      await refresh()
    },

    async checkOut() {
      const cache = guardedCache()
      ingestStaffDay(cache, await api.checkOut(attendanceToday()))
      await refresh()
    },

    async recordStaffAttendance({ staffId, date, status, checkIn, checkOut, reason, key }) {
      const apiId = officeStaffApiId(staffId)
      if (!apiId) throw new NotOnSchoolOsError("This staff member isn't on School OS. Reload the page and try again.")
      const cache = guardedCache()
      const day = await api.recordStaffDay(
        apiId,
        date,
        { status: status as StaffDayStatus, checkIn: checkIn ?? null, checkOut: checkOut ?? null, reason },
        key,
      )
      ingestStaffDay(cache, day)
      await refresh()
    },
  }
}

export function officeActions(source: DataSource): OfficeActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** Prompt 14's writes for the current session (API or mock). */
export function useAttendanceOfficeActions(): OfficeActions {
  const source = useDataSource()
  return useMemo(() => officeActions(source), [source])
}
