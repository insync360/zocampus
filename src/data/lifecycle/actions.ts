// The student lifecycle's writes (Prompt 34): withdraw, reinstate, issue the transfer certificate. API sessions only:
// the mock has no lifecycle (a dev-switcher session keeps its own certificates dialog, and these refuse there).
//
// Each write puts the student the API answers with into the people cache (so the profile's header follows at once),
// and marks stale everything that names the student's class: the students list and the list of former students, the
// student's file and history, and the figures that count enrolled students (fees, the dashboards, attendance).
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { ApiCertificate, IssueCertificateBody, ReinstateBody, WithdrawBody } from '@shared/student-lifecycle'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { useSession } from '@/store/session'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { attendanceKeys } from '@/data/attendance/loaders'
import { dashboardKeys } from '@/data/dashboards/loaders'
import { feesKeys } from '@/data/fees/loaders'
import { NotOnSchoolOsError, type WriteOptions } from '@/data/people/actions'
import { bridgeFor } from '@/data/people/bridge'
import { loadCache, peopleKeys } from '@/data/people/loaders'
import { studentBundle } from '@/data/people/normalize'
import { apiIdOf } from '@/data/people/read'
import { lifecycleApi, type LifecycleApi } from './api'
import { lifecycleKeys } from './loaders'

export type CertificateInput = Omit<IssueCertificateBody, 'kind'>

export interface WithdrawInput extends Omit<WithdrawBody, 'certificate'> {
  /** Issue the transfer certificate in the same write (all or nothing: fees due without `allowDues` refuse both). */
  certificate?: CertificateInput
}

export interface ReinstateInput {
  /** The app's id of a section of the year being worked in. */
  sectionId: string
  rollNo?: number
  note: string
}

export interface LifecycleActions {
  withdrawStudent: (studentId: string, input: WithdrawInput, options?: WriteOptions) => Promise<{ certificate: ApiCertificate | null }>
  reinstateStudent: (studentId: string, input: ReinstateInput, options?: WriteOptions) => Promise<void>
  /** The new certificate, or the one already issued for this leaving (the same number). */
  issueTransferCertificate: (studentId: string, input: CertificateInput, options?: WriteOptions) => Promise<ApiCertificate>
}

/**
 * Fees still owed stopped a transfer certificate (409 `conflict`, `details.reason === 'dues'`): the amount in paise.
 * Null for any other failure. Nothing was written (a withdrawal asked for in the same call neither).
 */
export function duesRefusal(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null
  const details = error.details as { reason?: unknown; duesPaise?: unknown } | null | undefined
  if (details?.reason !== 'dues') return null
  return typeof details.duesPaise === 'number' ? details.duesPaise : 0
}

/** The student's status moved under the form (409 transition_refused, or "still active" for a certificate). */
export function isStatusMoved(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status !== 409) return false
  return error.code === 'transition_refused' || (error.details as { reason?: unknown } | null | undefined)?.reason === 'still_active'
}

function need(id: string | undefined, what: string): string {
  if (!id) throw new NotOnSchoolOsError(`This ${what} isn't on School OS. Reload the page and try again.`)
  return id
}

const certificateBody = (input: CertificateInput): IssueCertificateBody => ({
  kind: 'transfer',
  ...(input.conduct?.trim() ? { conduct: input.conduct.trim() } : {}),
  ...(input.remarks?.trim() ? { remarks: input.remarks.trim() } : {}),
  ...(input.allowDues ? { allowDues: true } : {}),
})

export function apiActions(api: LifecycleApi = lifecycleApi, client: QueryClient = appQueryClient): LifecycleActions {
  const bridge = () => bridgeFor(useSession.getState().school?.subdomain)

  const refresh = (apiId: string) =>
    Promise.all([
      client.invalidateQueries({ queryKey: peopleKeys.students }),
      client.invalidateQueries({ queryKey: peopleKeys.student(apiId) }),
      client.invalidateQueries({ queryKey: lifecycleKeys.student(apiId) }),
      client.invalidateQueries({ queryKey: feesKeys.all }),
      client.invalidateQueries({ queryKey: dashboardKeys.all }),
      client.invalidateQueries({ queryKey: attendanceKeys.all }),
    ])

  /** A refusal because the record moved on (someone else withdrew or reinstated them): show it as it is now. */
  async function guarded<T>(apiId: string, write: () => Promise<T>): Promise<T> {
    try {
      return await write()
    } catch (error) {
      if (isStatusMoved(error)) await refresh(apiId)
      throw error
    }
  }

  return {
    async withdrawStudent(studentId, input, options = {}) {
      // A write that finishes after a sign-out or role switch must not touch the next session's cache.
      const cache = loadCache()
      const apiId = need(apiIdOf(studentId), 'student')
      const { certificate: wanted, ...rest } = input
      const body: WithdrawBody = {
        reasonCode: rest.reasonCode,
        ...(rest.effectiveOn ? { effectiveOn: rest.effectiveOn } : {}),
        ...(rest.note?.trim() ? { note: rest.note.trim() } : {}),
        ...(wanted ? { certificate: certificateBody(wanted) } : {}),
      }
      const result = await guarded(apiId, () => api.withdraw(apiId, body, options.idempotencyKey ?? newIdempotencyKey()))
      cache().ingestStudents(studentBundle([result.student], bridge()))
      if (result.certificate) client.setQueryData(lifecycleKeys.certificate(result.certificate.id), result.certificate)
      await refresh(apiId)
      return { certificate: result.certificate }
    },

    async reinstateStudent(studentId, input, options = {}) {
      const cache = loadCache()
      const apiId = need(apiIdOf(studentId), 'student')
      const body: ReinstateBody = {
        sectionId: need(apiIdOf(input.sectionId), 'section'),
        ...(input.rollNo ? { rollNo: input.rollNo } : {}),
        note: input.note.trim(),
      }
      const result = await guarded(apiId, () => api.reinstate(apiId, body, options.idempotencyKey ?? newIdempotencyKey()))
      cache().ingestStudents(studentBundle([result.student], bridge()))
      await refresh(apiId)
    },

    async issueTransferCertificate(studentId, input, options = {}) {
      const apiId = need(apiIdOf(studentId), 'student')
      const certificate = await guarded(apiId, () => api.issueCertificate(apiId, certificateBody(input), options.idempotencyKey ?? newIdempotencyKey()))
      client.setQueryData(lifecycleKeys.certificate(certificate.id), certificate)
      await client.invalidateQueries({ queryKey: lifecycleKeys.student(apiId) })
      return certificate
    },
  }
}

function mockActions(): LifecycleActions {
  const refuse = async (): Promise<never> => {
    throw new Error('Withdrawals, reinstatements and transfer certificates need a signed-in school.')
  }
  return { withdrawStudent: refuse, reinstateStudent: refuse, issueTransferCertificate: refuse }
}

export function lifecycleActions(source: DataSource): LifecycleActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** The lifecycle actions for the current session's data source. */
export function useLifecycleActions(): LifecycleActions {
  const source = useDataSource()
  return useMemo(() => lifecycleActions(source), [source])
}
