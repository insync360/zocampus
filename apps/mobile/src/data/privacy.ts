// A parent's privacy state (DPDP): the notice and consent answers, the requests, and the grievance contact. The same
// calls the web makes (shared/api/endpoints/privacy.ts); the rules (which questions are open) are the web's too.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { isChildPurpose, type ConsentPurpose, type MyPrivacy, type PrivacyRequest } from '@shared/privacy'
import { privacyApi } from './client'

export const MY_PRIVACY_KEY = ['privacy', 'me'] as const
export const MY_REQUESTS_KEY = ['privacy', 'requests'] as const
export const CONTACT_KEY = ['privacy', 'contact'] as const
/** While an export is being prepared the list is looked at again this often. */
export const EXPORT_POLL_MS = 5_000

export function useMyPrivacy() {
  return useQuery({ queryKey: MY_PRIVACY_KEY, queryFn: privacyApi.me, staleTime: 0 })
}

/** Puts a fresh answer from the API into the cache, so the gate and the Privacy screen agree at once. */
export function useSetMyPrivacy(): (next: MyPrivacy) => void {
  const client = useQueryClient()
  return useCallback((next) => client.setQueryData(MY_PRIVACY_KEY, next), [client])
}

export function exportPending(requests: readonly PrivacyRequest[] | undefined): boolean {
  return (requests ?? []).some((r) => r.export && (r.export.status === 'queued' || r.export.status === 'running'))
}

export function useMyRequests() {
  return useQuery({
    queryKey: MY_REQUESTS_KEY,
    queryFn: async () => (await privacyApi.myRequests()).requests,
    refetchInterval: (query) => (exportPending(query.state.data) ? EXPORT_POLL_MS : false),
  })
}

/** Puts a raised or changed request at the top of the cached list. */
export function useMergeRequest(): (r: PrivacyRequest) => void {
  const client = useQueryClient()
  return useCallback(
    (r) =>
      client.setQueryData<PrivacyRequest[]>(MY_REQUESTS_KEY, (current) => [
        r,
        ...(current ?? []).filter((x) => x.id !== r.id),
      ]),
    [client],
  )
}

export function useGrievanceContact() {
  return useQuery({ queryKey: CONTACT_KEY, queryFn: async () => (await privacyApi.contact()).officer })
}

export interface Question {
  key: string
  purpose: ConsentPurpose
  studentId?: string
  child?: string
}

/** The questions with no answer under the current notice: each child's uses first, then the parent's own channels. */
export function pendingQuestions(me: MyPrivacy): Question[] {
  const version = me.notice.version
  const open = (s: { decision: unknown; noticeVersion: string | null } | undefined) =>
    !s || s.decision === null || s.noticeVersion !== version
  const out: Question[] = []
  for (const child of me.children) {
    for (const purpose of me.purposes.filter(isChildPurpose)) {
      if (open(child.consents[purpose]))
        out.push({ key: `${purpose}:${child.studentId}`, purpose, studentId: child.studentId, child: child.name })
    }
  }
  for (const purpose of me.purposes.filter((p) => !isChildPurpose(p))) {
    if (open(me.mine[purpose])) out.push({ key: purpose, purpose })
  }
  return out
}
