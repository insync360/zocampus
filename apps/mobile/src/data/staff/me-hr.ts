// The staff Me tab's data, for every staff role: the person's own leave (balances, requests, the calendar days are
// counted on), payslips, reimbursement claims and, for teachers, this week's timetable. Reads and writes go through the
// shared endpoint factories (hrApi, payrollApi, timetableApi); the rules are the web's (shared/hr.ts, shared/payroll.ts).
//
// A 403 (someone with no staff record, or a role that may not read HR) loads as `null`, so the screen says "no staff
// record" instead of an error. Every write needs the network: it is never queued (only the attendance writes are).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useRef } from 'react'
import { ApiError, newIdempotencyKey } from '@shared/api/client'
import { putUpload, type UploadFetch } from '@shared/api/upload'
import {
  CLAIM_MAX_PAISE,
  CLAIM_RECEIPT_TYPES,
  cancelLeaveProblem,
  claimExpenseDateProblem,
  claimReceiptProblem,
  halfDaysToDays,
  leaveHalfDays,
  leaveRequestProblem,
  requestableHalfDays,
  type ApiClaim,
  type ApiMyClaims,
  type ApiMyLeave,
  type ApiStaffLeaveRequest,
  type ClaimReceiptInput,
  type ClaimReceiptType,
  type ClaimTypeKey,
  type LeaveRequestProblem,
} from '@shared/hr'
import type { ApiMyPayslips } from '@shared/payroll'
import { weekRange } from '@shared/timetable'
import { hrApi, payrollApi, timetableApi } from '../client'

const root = ['staff', 'me'] as const
export const myLeaveKey = [...root, 'leave'] as const
export const myClaimsKey = [...root, 'claims'] as const
export const myPayslipsKey = [...root, 'payslips'] as const
export const myTimetableKey = (from: string) => [...root, 'timetable', from] as const

/** A refusal for a person without a staff record (or a role HR is closed to) is an empty answer, not a failure. */
async function orNone<T>(load: () => Promise<T>): Promise<T | null> {
  try {
    return await load()
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) return null
    throw error
  }
}

/** GET /v1/hr/leave/me. */
export function useMyLeave() {
  return useQuery({ queryKey: myLeaveKey, queryFn: () => orNone(() => hrApi.myLeave()) })
}

/** GET /v1/hr/claims/me. */
export function useMyClaims() {
  return useQuery({ queryKey: myClaimsKey, queryFn: () => orNone(() => hrApi.myClaims()) })
}

/** GET /v1/payroll/payslips/me: the person's published payslips, newest first. */
export function useMyPayslips() {
  return useQuery({ queryKey: myPayslipsKey, queryFn: () => orNone(() => payrollApi.myPayslips()) })
}

/** GET /v1/timetable/me for this week and the next. Only a teacher has one. */
export function useMyTimetable(today: string | undefined, enabled: boolean) {
  const range = today ? weekRange(today) : null
  return useQuery({
    queryKey: myTimetableKey(range?.from ?? ''),
    queryFn: () => orNone(() => timetableApi.mine(range!)),
    enabled: enabled && range !== null,
  })
}

// ── Failures ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const isOffline = (error: unknown) =>
  error instanceof ApiError && (error.code === 'network_error' || error.code === 'timeout')

/** The server's refusal reasons the `me` locale says in the reader's language (its `refusal.*` keys). */
const REFUSALS = [
  'overlapping_request',
  'insufficient_balance',
  'no_working_days',
  'too_early',
  'spans_years',
  'outside_year',
  'half_day_range',
  'started',
  'already_closed',
  'already_decided',
  'not_on_staff',
  'expense_too_old',
  'receipt_reused',
] as const

/** What went wrong with a write: no network, a refusal the server names by its reason, or something else. */
export type WriteFailure =
  { kind: 'offline' } | { kind: 'refused'; reason: (typeof REFUSALS)[number] } | { kind: 'upload' } | { kind: 'other' }

export function writeFailure(error: unknown): WriteFailure {
  if (isOffline(error)) return { kind: 'offline' }
  if (error instanceof UploadFailed) return { kind: 'upload' }
  if (error instanceof ApiError) {
    const reason = (error.details as { reason?: unknown } | null | undefined)?.reason
    if (typeof reason === 'string' && (REFUSALS as readonly string[]).includes(reason)) {
      return { kind: 'refused', reason: reason as (typeof REFUSALS)[number] }
    }
  }
  return { kind: 'other' }
}

/** The bill could not be sent to its upload link. */
export class UploadFailed extends Error {
  override name = 'UploadFailed'
}

// ── Leave ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface LeaveOption {
  code: string
  name: string
  /** Days this person may still ask for: the balance less what is already waiting. Null: no limit (leave without pay). */
  left: number | null
}

/** The leave types the person can ask for, in the school's order, with what is left of each. */
export function leaveOptions(my: ApiMyLeave): LeaveOption[] {
  return [...my.types]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((type) => {
      const balance = my.balances.find((b) => b.typeCode === type.code)
      const left = type.quotaHalfDays === null || !balance ? null : halfDaysToDays(requestableHalfDays(balance))
      return { code: type.code, name: type.name, left }
    })
}

/** Days of a type already asked for and not decided: they are held, so a new request can't take them too. */
export function pendingDays(my: ApiMyLeave, typeCode: string): number {
  return halfDaysToDays(my.balances.find((b) => b.typeCode === typeCode)?.pendingHalfDays ?? 0)
}

export interface LeaveDraft {
  typeCode: string
  from: string
  to: string
  halfDay: boolean
}

export type LeaveApplyProblem = LeaveRequestProblem | { balance: number }

/** The working days a draft takes (a half day is 0.5), counted on the school's calendar. */
export function draftDays(my: ApiMyLeave, draft: LeaveDraft): number {
  const request = { from: draft.from, to: draft.halfDay ? draft.from : draft.to, halfDay: draft.halfDay }
  return leaveHalfDays(request, my.calendar) / 2
}

/**
 * Why the draft can't be sent, or null: the shared leaveRequestProblem (dates, half day, year, working days), then the
 * balance the person may still ask for. The server checks all of it again.
 */
export function leaveApplyProblem(my: ApiMyLeave, draft: LeaveDraft): LeaveApplyProblem | null {
  const request = { from: draft.from, to: draft.halfDay ? draft.from : draft.to, halfDay: draft.halfDay }
  const problem = leaveRequestProblem(request, { today: my.today, year: my.year, calendar: my.calendar })
  if (problem) return problem
  const left = leaveOptions(my).find((o) => o.code === draft.typeCode)?.left ?? null
  const days = draftDays(my, draft)
  return left !== null && days > left ? { balance: Math.max(0, left) } : null
}

/** Whether the person may cancel this request now (their own: pending any time, approved until the day before). */
export function canCancelLeave(my: ApiMyLeave, request: ApiStaffLeaveRequest): boolean {
  return (
    cancelLeaveProblem(
      { status: request.status, from: request.from, staffId: request.staff.id },
      { staffId: my.staff.id, mayDecide: false },
      my.today,
    ) === null
  )
}

/**
 * POST /v1/hr/leave/requests. One Idempotency-Key belongs to one opening of the sheet (`renew()` makes the next), so a
 * second tap while the request is out is ignored and a retry after a failure records one request.
 */
export function useApplyStaffLeave() {
  const client = useQueryClient()
  const key = useRef(newIdempotencyKey())
  const inFlight = useRef(false)
  const mutation = useMutation({
    mutationFn: (form: LeaveDraft & { reason: string }) =>
      hrApi.applyLeave(
        {
          typeCode: form.typeCode,
          from: form.from,
          to: form.halfDay ? form.from : form.to,
          ...(form.halfDay ? { halfDay: true } : {}),
          reason: form.reason,
        },
        key.current,
      ),
    onSuccess: () => client.invalidateQueries({ queryKey: myLeaveKey }),
  })
  const { mutateAsync, reset } = mutation
  const renew = useCallback(() => {
    key.current = newIdempotencyKey()
    inFlight.current = false
    reset()
  }, [reset])
  return {
    isPending: mutation.isPending,
    renew,
    /** The recorded request, or the failure; null when a send was already under way. */
    async submit(
      form: LeaveDraft & { reason: string },
    ): Promise<{ ok: true; request: ApiStaffLeaveRequest } | { ok: false; failure: WriteFailure } | null> {
      if (inFlight.current) return null
      inFlight.current = true
      try {
        return { ok: true, request: await mutateAsync(form) }
      } catch (error) {
        return { ok: false, failure: writeFailure(error) }
      } finally {
        inFlight.current = false
      }
    },
  }
}

/** POST /v1/hr/leave/requests/:id/cancel. A refusal reads the list again, so what is no longer cancellable drops out. */
export function useCancelStaffLeave() {
  const client = useQueryClient()
  // A retry of the same cancel keeps its key until it is accepted.
  const keys = useRef(new Map<string, string>())
  const mutation = useMutation({
    mutationFn: (id: string) => {
      const key = keys.current.get(id) ?? newIdempotencyKey()
      keys.current.set(id, key)
      return hrApi.cancelLeave(id, {}, key)
    },
    onSuccess: (_done, id) => keys.current.delete(id),
    onSettled: () => client.invalidateQueries({ queryKey: myLeaveKey }),
  })
  const { mutateAsync } = mutation
  return {
    isPending: mutation.isPending,
    async cancel(id: string): Promise<{ ok: true } | { ok: false; failure: WriteFailure }> {
      try {
        await mutateAsync(id)
        return { ok: true }
      } catch (error) {
        return { ok: false, failure: writeFailure(error) }
      }
    },
  }
}

// ── Claims ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A picked bill: what the document picker and the image picker both give. */
export interface ClaimFile {
  uri: string
  name: string
  /** The type the picker reports; the file's extension stands in when it has none. */
  mimeType?: string | null
  size?: number | null
}

/** The upload's content type, from the file's type or its extension; null when it isn't a PDF, JPEG or PNG. */
export function claimFileType(file: Pick<ClaimFile, 'mimeType' | 'name'>): ClaimReceiptType | null {
  if (file.mimeType && (CLAIM_RECEIPT_TYPES as readonly string[]).includes(file.mimeType))
    return file.mimeType as ClaimReceiptType
  const ext = /\.(\w+)$/.exec(file.name)?.[1]?.toLowerCase()
  return ext === 'pdf'
    ? 'application/pdf'
    : ext === 'png'
      ? 'image/png'
      : ext === 'jpg' || ext === 'jpeg'
        ? 'image/jpeg'
        : null
}

/** What is wrong with a file as a claim's bill ('type': not a PDF, JPEG or PNG; 'size': empty or over 10 MB), or null. */
export function claimFileProblem(file: Pick<ClaimFile, 'mimeType' | 'name' | 'size'>): 'type' | 'size' | null {
  const contentType = claimFileType(file)
  if (!contentType) return 'type'
  // A picker that doesn't know the size is asked again once the file is read (useSubmitClaim).
  if (file.size === undefined || file.size === null) return null
  return claimReceiptProblem({ contentType, sizeBytes: file.size }) ? 'size' : null
}

export type ClaimAmountProblem = 'amount' | 'too_big'

/** The amount typed in rupees as integer paise, or why it can't be one. */
export function claimAmountPaise(text: string): { paise: number } | { problem: ClaimAmountProblem } {
  // Rupees and paise are read as digits, never through float maths; more than two decimals is refused.
  const match = /^(\d*)(?:\.(\d{0,2}))?$/.exec(text.trim())
  if (!match || (!match[1] && !match[2])) return { problem: 'amount' }
  const paise = Number(match[1] || '0') * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  if (paise < 1) return { problem: 'amount' }
  return paise > CLAIM_MAX_PAISE ? { problem: 'too_big' } : { paise }
}

/** Why an expense date can't be claimed, by the shared rule ('future', or 'too_old' past 365 days). */
export const claimDateProblem = claimExpenseDateProblem

export interface ClaimForm {
  type: ClaimTypeKey
  amountPaise: number
  expenseDate: string
  description: string
  file: ClaimFile | null
}

/** The body of a picked file for the PUT: React Native's fetch reads a local uri as a Blob. */
async function readBody(uri: string): Promise<Blob> {
  return (await fetch(uri)).blob()
}

/** The upload with React Native's own fetch (its answer carries a status, which is all putUpload reads). */
const sendFetch: UploadFetch<Blob> = (url, init) => fetch(url, init)

/**
 * A claim: the bill goes to its upload link first (the type and size are checked before a link is even asked for),
 * then the claim is posted with the upload's id. One Idempotency-Key belongs to one opening of the sheet, and a retry
 * reuses the upload it already made, so it posts the same body under the same key.
 */
export function useSubmitClaim() {
  const client = useQueryClient()
  const key = useRef(newIdempotencyKey())
  const inFlight = useRef(false)
  const uploaded = useRef<{ uri: string; receipt: ClaimReceiptInput } | null>(null)
  const mutation = useMutation({
    mutationFn: async (form: ClaimForm): Promise<ApiClaim> => {
      let receipt: ClaimReceiptInput | undefined
      if (form.file) {
        if (uploaded.current?.uri === form.file.uri) receipt = uploaded.current.receipt
        else {
          const contentType = claimFileType(form.file)
          if (!contentType) throw new UploadFailed('type')
          const body = await readBody(form.file.uri)
          const described = { fileName: form.file.name, contentType, sizeBytes: form.file.size ?? body.size }
          if (claimReceiptProblem(described)) throw new UploadFailed('size')
          const ticket = await hrApi.requestReceiptUpload(described)
          try {
            await putUpload(sendFetch, ticket, body)
          } catch {
            throw new UploadFailed('upload')
          }
          receipt = { ...described, uploadId: ticket.uploadId }
          uploaded.current = { uri: form.file.uri, receipt }
        }
      }
      let claim: ApiClaim
      try {
        claim = await hrApi.submitClaim(
          {
            type: form.type,
            amountPaise: form.amountPaise,
            expenseDate: form.expenseDate,
            description: form.description,
            ...(receipt ? { receipt } : {}),
          },
          key.current,
        )
      } catch (error) {
        // No network: the same upload and key are retried. Any other refusal ends this attempt: the next one gets a
        // fresh ticket and a fresh key (a refused upload id may not be reused).
        if (!isOffline(error)) {
          uploaded.current = null
          key.current = newIdempotencyKey()
        }
        throw error
      }
      uploaded.current = null
      return claim
    },
    onSuccess: () => client.invalidateQueries({ queryKey: myClaimsKey }),
  })
  const { mutateAsync, reset } = mutation
  const renew = useCallback(() => {
    key.current = newIdempotencyKey()
    uploaded.current = null
    inFlight.current = false
    reset()
  }, [reset])
  return {
    isPending: mutation.isPending,
    renew,
    async submit(
      form: ClaimForm,
    ): Promise<{ ok: true; claim: ApiClaim } | { ok: false; failure: WriteFailure } | null> {
      if (inFlight.current) return null
      inFlight.current = true
      try {
        return { ok: true, claim: await mutateAsync(form) }
      } catch (error) {
        return { ok: false, failure: writeFailure(error) }
      } finally {
        inFlight.current = false
      }
    },
  }
}

/** GET /v1/hr/claims/:id/receipt: a short-lived signed link to the stored bill. */
export async function claimReceiptUrl(claimId: string): Promise<string> {
  const { url } = await hrApi.receiptLink(claimId)
  if (!/^https:\/\//i.test(url)) throw new Error('not a web link')
  return url
}

export type { ApiClaim, ApiMyClaims, ApiMyLeave, ApiMyPayslips, ApiStaffLeaveRequest }
