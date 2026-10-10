// Prompt 28's writes, under the store actions' names where the call shapes agree (addLeaveRequest, setLeaveStatus,
// decideLeave, cancelLeaveRequest, submitClaim, setClaimStatus, saveHoliday, removeHoliday), plus the ones the API
// splits out of the store's updateClaim: decideClaim (approve or reject with a note), payClaimInPayroll and
// payClaimSeparately, and claimReceiptLink (a signed download link). In an API session each calls the API, puts the
// answer in the cache and invalidates the HR queries (balances move with every decision); in a mock session it runs
// the store action, as the screens did before. They're async: screens await them and show the error on failure.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { claimReceiptProblem, CLAIM_RECEIPT_TYPES, type ClaimReceiptInput, type ClaimReceiptType, type HolidayBody } from '@shared/hr'
import { newIdempotencyKey } from '@/lib/api'
import type { Holiday, LeaveRequest, ReimbursementClaim } from '@/mock/types'
import { TODAY_ISO } from '@/mock/data/school'
import { useDataStore } from '@/store/data'
import { useSession } from '@/store/session'
import { useHrCache } from '@/store/hrCache'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { bridgeFor } from '@/data/people/bridge'
import { NotOnSchoolOsError } from '@/data/people/actions'
import { hrApi, putClaimReceipt, type HrApi } from './api'
import { hrKeys } from './loaders'
import { claimFrom, CLAIM_TYPE_KEY, holidayFrom, HOLIDAY_KIND_KEY, leaveRequestFrom } from './normalize'

export type LeaveInput = Omit<LeaveRequest, 'id' | 'status' | 'appliedOn' | 'days'> & {
  /** One key per opening of the form: a resend of the same request is made once. */
  key?: string
}

export type ClaimInput = Omit<ReimbursementClaim, 'id' | 'status' | 'submittedOn'> & {
  /** The bill to attach (API sessions upload it; the mock keeps only its name). */
  file?: File
  key?: string
}

export interface HrActions {
  addLeaveRequest: (input: LeaveInput) => Promise<LeaveRequest>
  cancelLeaveRequest: (id: string, key?: string) => Promise<void>
  /** The principal's Approve / Reject (no note). */
  setLeaveStatus: (id: string, status: 'approved' | 'rejected', key?: string) => Promise<void>
  /** HR's Approve / Reject with a note. `by` is the deciding staff member (the mock records it; the API knows). */
  decideLeave: (id: string, status: 'approved' | 'rejected', note: string, by: string, key?: string) => Promise<void>
  submitClaim: (input: ClaimInput) => Promise<ReimbursementClaim>
  /** The principal's Approve / Reject. */
  setClaimStatus: (id: string, status: 'approved' | 'rejected', key?: string) => Promise<void>
  decideClaim: (id: string, status: 'approved' | 'rejected', options?: { note?: string; by?: string; key?: string }) => Promise<void>
  payClaimInPayroll: (id: string, payrollMonth: string, key?: string) => Promise<void>
  payClaimSeparately: (id: string, key?: string) => Promise<void>
  /** A signed download link for a claim's bill, or null when none is stored (always null in a mock session). */
  claimReceiptLink: (id: string) => Promise<string | null>
  /**
   * `recounted`: approved leave requests whose days changed because of this; `overdrawn`: those whose balance is now
   * below zero (both 0 in a mock session).
   */
  saveHoliday: (h: Omit<Holiday, 'id'> & { id?: string; key?: string }) => Promise<{ holiday: Holiday; recounted: number; overdrawn: number }>
  removeHoliday: (id: string, key?: string) => Promise<{ recounted: number; overdrawn: number }>
}

/** The upload's content type, from the file's type or its extension; null when it isn't a PDF, JPEG or PNG. */
export function claimFileType(file: Pick<File, 'type' | 'name'>): ClaimReceiptType | null {
  if ((CLAIM_RECEIPT_TYPES as readonly string[]).includes(file.type)) return file.type as ClaimReceiptType
  const ext = /\.(\w+)$/.exec(file.name)?.[1]?.toLowerCase()
  return ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : null
}

/** What is wrong with a file as a claim's bill ('type': not a PDF, JPEG or PNG; 'size': empty or over 10 MB), or null. */
export function claimFileProblem(file: Pick<File, 'type' | 'name' | 'size'>): 'type' | 'size' | null {
  const contentType = claimFileType(file)
  if (!contentType) return 'type'
  return claimReceiptProblem({ contentType, sizeBytes: file.size }) ? 'size' : null
}

function mockActions(): HrActions {
  const store = () => useDataStore.getState()
  return {
    addLeaveRequest: async ({ key: _key, ...req }) => store().addLeaveRequest(req),
    cancelLeaveRequest: async (id) => store().cancelLeaveRequest(id),
    setLeaveStatus: async (id, status) => store().setLeaveStatus(id, status),
    decideLeave: async (id, status, note, by) => store().decideLeave(id, status, note, by),
    submitClaim: async ({ key: _key, file: _file, ...claim }) => store().submitClaim(claim),
    setClaimStatus: async (id, status) => store().setClaimStatus(id, status),
    decideClaim: async (id, status, options = {}) =>
      store().updateClaim(id, { status, ...(status === 'rejected' && options.note ? { note: options.note } : {}), ...(options.by ? { decidedBy: options.by } : {}) }),
    payClaimInPayroll: async (id, payrollMonth) => store().updateClaim(id, { payout: 'payroll', payrollMonth }),
    payClaimSeparately: async (id) => store().updateClaim(id, { status: 'paid', payout: 'separate', paidOn: TODAY_ISO }),
    claimReceiptLink: async () => null,
    saveHoliday: async ({ key: _key, ...h }) => ({ holiday: store().saveHoliday(h), recounted: 0, overdrawn: 0 }),
    removeHoliday: async (id) => {
      store().removeHoliday(id)
      return { recounted: 0, overdrawn: 0 }
    },
  }
}

const bridge = () => bridgeFor(useSession.getState().school?.subdomain)

/** The cache as it is when a write starts: an answer that arrives after a sign-out or role switch is dropped. */
function guardedCache() {
  const generation = useHrCache.getState().generation
  return () => {
    const state = useHrCache.getState()
    return state.generation === generation ? state : null
  }
}

/**
 * The bill each claim (by its idempotency key) uploaded: a retry of the same submit reuses the upload, so it sends the
 * same body under the same key and gets the stored answer instead of a "key reused" error.
 */
const uploadsByClaim = new Map<string, { file: File; receipt: ClaimReceiptInput }>()

export function apiActions(api: HrApi = hrApi, client: QueryClient = appQueryClient, putFile: typeof putClaimReceipt = putClaimReceipt): HrActions {
  // Everything HR reads (requests, balances, claims, holidays, who is away) shares the 'hr' prefix.
  const refresh = () => client.invalidateQueries({ queryKey: hrKeys.all })
  // Holidays are the calendar's too (getHoliday everywhere), and attendance skips them.
  const refreshCalendar = () => client.invalidateQueries({ queryKey: ['comms', 'calendar'] })
  /**
   * A decision, cancellation or payout the server refused (someone else got there first, their own request) or that
   * failed: the queues are read again before the error is shown, so what is no longer waiting drops out of them.
   */
  async function orRefresh<T>(call: Promise<T>): Promise<T> {
    try {
      return await call
    } catch (error) {
      await refresh().catch(() => undefined)
      throw error
    }
  }

  function requestApiId(id: string): string {
    const known = useHrCache.getState().requests[id]
    if (!known) throw new NotOnSchoolOsError("This request isn't on School OS. Reload the page and try again.")
    return known.id
  }
  function claimApiId(id: string): string {
    const known = useHrCache.getState().claims[id]
    if (!known) throw new NotOnSchoolOsError("This claim isn't on School OS. Reload the page and try again.")
    return known.apiId
  }
  async function decideLeaveRequest(id: string, status: 'approved' | 'rejected', note: string | null, key?: string) {
    const apiId = requestApiId(id)
    const cache = guardedCache()
    const decided = await orRefresh(api.decideLeave(apiId, { decision: status, note }, key))
    cache()?.ingestRequests([leaveRequestFrom(decided, bridge())])
    await refresh()
  }
  async function decideClaimRequest(id: string, status: 'approved' | 'rejected', note: string | null, key?: string) {
    const apiId = claimApiId(id)
    const cache = guardedCache()
    const decided = await orRefresh(api.decideClaim(apiId, { decision: status, note }, key))
    cache()?.ingestClaims([claimFrom(decided, bridge())])
    await refresh()
  }

  return {
    async addLeaveRequest({ type, from, to, reason, halfDay, key }) {
      const cache = guardedCache()
      const created = await api.applyLeave({ typeCode: type, from, to: halfDay ? from : to, ...(halfDay ? { halfDay: true } : {}), reason }, key)
      const request = leaveRequestFrom(created, bridge())
      cache()?.ingestRequests([request])
      await refresh()
      return request
    },

    async cancelLeaveRequest(id, key) {
      const apiId = requestApiId(id)
      const cache = guardedCache()
      const cancelled = await orRefresh(api.cancelLeave(apiId, {}, key))
      cache()?.ingestRequests([leaveRequestFrom(cancelled, bridge())])
      await refresh()
    },

    setLeaveStatus: (id, status, key) => decideLeaveRequest(id, status, null, key),
    decideLeave: (id, status, note, _by, key) => decideLeaveRequest(id, status, note.trim() || null, key),

    async submitClaim({ type, amount, date, description, file, key }) {
      const postKey = key ?? newIdempotencyKey()
      let receipt: ClaimReceiptInput | undefined
      if (file) {
        const problem = claimFileProblem(file)
        if (problem) throw new Error(problem === 'type' ? 'Attach a PDF, JPEG or PNG.' : 'The receipt must be 10 MB or smaller.')
        const uploaded = uploadsByClaim.get(postKey)
        if (uploaded?.file === file) receipt = uploaded.receipt
        else {
          const described = { fileName: file.name, contentType: claimFileType(file)!, sizeBytes: file.size }
          const ticket = await api.requestReceiptUpload(described)
          await putFile(ticket, file)
          receipt = { ...described, uploadId: ticket.uploadId }
          uploadsByClaim.set(postKey, { file, receipt })
        }
      }
      const cache = guardedCache()
      const created = await api.submitClaim(
        {
          type: CLAIM_TYPE_KEY[type],
          // Rupees as typed (paise allowed) → integer paise.
          amountPaise: Math.round(amount * 100),
          expenseDate: date,
          description,
          ...(receipt ? { receipt } : {}),
        },
        postKey,
      )
      uploadsByClaim.delete(postKey)
      const claim = claimFrom(created, bridge())
      cache()?.ingestClaims([claim])
      await refresh()
      return claim
    },

    setClaimStatus: (id, status, key) => decideClaimRequest(id, status, null, key),
    decideClaim: (id, status, options = {}) => decideClaimRequest(id, status, options.note?.trim() || null, options.key),

    async payClaimInPayroll(id, payrollMonth, key) {
      const apiId = claimApiId(id)
      const cache = guardedCache()
      const paid = await orRefresh(api.payClaim(apiId, { method: 'payroll', payrollMonth }, key))
      cache()?.ingestClaims([claimFrom(paid, bridge())])
      await refresh()
    },

    async payClaimSeparately(id, key) {
      const apiId = claimApiId(id)
      const cache = guardedCache()
      const paid = await orRefresh(api.payClaim(apiId, { method: 'separate' }, key))
      cache()?.ingestClaims([claimFrom(paid, bridge())])
      await refresh()
    },

    async claimReceiptLink(id) {
      const claim = useHrCache.getState().claims[id]
      if (!claim?.hasReceipt) return null
      return (await api.receiptLink(claim.apiId)).url
    },

    async saveHoliday({ id, date, endDate, name, kind, key }) {
      const body: HolidayBody = { date, endDate: endDate && endDate !== date ? endDate : null, name, kind: HOLIDAY_KIND_KEY[kind] }
      const cache = guardedCache()
      const result = id ? await api.saveHoliday(id, body, key) : await api.addHoliday(body, key)
      const holiday = holidayFrom(result.holiday)
      const state = cache()
      if (state) state.ingestHolidays([...(state.holidays ?? []).filter((h) => h.id !== holiday.id), holiday])
      await Promise.all([refresh(), refreshCalendar()])
      return { holiday, recounted: result.recounted, overdrawn: result.overdrawn ?? 0 }
    },

    async removeHoliday(id, key) {
      const cache = guardedCache()
      const result = await api.removeHoliday(id, key)
      const state = cache()
      if (state) state.ingestHolidays((state.holidays ?? []).filter((h) => h.id !== id))
      await Promise.all([refresh(), refreshCalendar()])
      return { recounted: result.recounted, overdrawn: result.overdrawn ?? 0 }
    },
  }
}

export function hrActions(source: DataSource): HrActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** Prompt 28's writes for the current session (API or mock). */
export function useHrActions(): HrActions {
  const source = useDataSource()
  return useMemo(() => hrActions(source), [source])
}
