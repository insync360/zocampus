// Admissions field visits (native app Phase 4): the website's reads and writes of real leads, visits and the
// scoreboard. Each read is one TanStack Query of src/data/admissions/api.ts, enabled only for a real school (the demo
// school and the dev switcher stay on the mock, src/mock). Nothing here falls back to the mock: what hasn't loaded, or
// what the role may not see (front office: visits), is honestly empty.
//
// Writes carry an Idempotency-Key and refresh only the queries they change: never the visits or the photo links (a
// photo link refetched is a new presigned URL, and every image would load again).
import { useMemo } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  LEADS_PAGE_MAX,
  type ApiLead,
  type AssignResult,
  type LeadCreateInput,
  type LeadPatchInput,
  type ScoreboardQuery,
  type StaffFieldResult,
  type VisitListQuery,
} from '@shared/admissions-field'
import { newIdempotencyKey } from '@/lib/api'
import { admissionsApi, type AdmissionsApi } from './api'

export const admissionsKeys = {
  all: ['admissions'] as const,
  leads: ['admissions', 'leads'] as const,
  assignees: ['admissions', 'assignees'] as const,
  leadVisits: (leadId: string) => ['admissions', 'visits', 'lead', leadId] as const,
  visits: (q: VisitListQuery) => ['admissions', 'visits', 'list', q.personId ?? '', q.date ?? ''] as const,
  photo: (visitId: string) => ['admissions', 'photo', visitId] as const,
  scoreboardAll: ['admissions', 'scoreboard'] as const,
  scoreboard: (q: ScoreboardQuery) => ['admissions', 'scoreboard', q.from, q.to] as const,
}

/** Every lead the person may see, page by page (the board and the table filter on the client). */
export async function fetchAllLeads(api: AdmissionsApi = admissionsApi): Promise<ApiLead[]> {
  const out: ApiLead[] = []
  let cursor: string | undefined
  for (;;) {
    const page = await api.leads({ limit: LEADS_PAGE_MAX, cursor })
    out.push(...page.items)
    if (!page.nextCursor) return out
    cursor = page.nextCursor
  }
}

export const useLeadsQuery = (enabled: boolean) => useQuery({ queryKey: admissionsKeys.leads, queryFn: () => fetchAllLeads(), enabled })

/** Who can own leads. Only for those who may assign (the API refuses the rest). */
export const useAssigneesQuery = (enabled: boolean) =>
  useQuery({ queryKey: admissionsKeys.assignees, queryFn: () => admissionsApi.assignees(), enabled, staleTime: 5 * 60_000 })

export const useLeadVisitsQuery = (leadId: string, enabled: boolean) =>
  useQuery({ queryKey: admissionsKeys.leadVisits(leadId), queryFn: () => admissionsApi.leadVisits(leadId), enabled })

export const useVisitsQuery = (q: VisitListQuery, enabled: boolean) =>
  useQuery({ queryKey: admissionsKeys.visits(q), queryFn: () => admissionsApi.visits(q), enabled })

/**
 * A visit photo's short-lived link. Kept for 4 minutes and never retried on a refusal; a link that has expired by the
 * time the image loads is fetched again on the next open.
 */
export const useVisitPhotoQuery = (visitId: string, enabled: boolean) =>
  useQuery({ queryKey: admissionsKeys.photo(visitId), queryFn: () => admissionsApi.visitPhoto(visitId), enabled, staleTime: 4 * 60_000, gcTime: 4 * 60_000 })

export const useScoreboardQuery = (q: ScoreboardQuery, enabled: boolean) =>
  useQuery({ queryKey: admissionsKeys.scoreboard(q), queryFn: () => admissionsApi.scoreboard(q), enabled })

export interface AdmissionsActions {
  createLead: (body: LeadCreateInput, idempotencyKey?: string) => Promise<ApiLead>
  updateLead: (id: string, body: LeadPatchInput) => Promise<ApiLead>
  addNote: (id: string, text: string) => Promise<ApiLead>
  /** ownerId null: back to Unassigned. */
  assign: (leadIds: string[], ownerId: string | null) => Promise<AssignResult>
  /** The staff profile's "Admissions visits" switch. */
  setStaffField: (staffId: string, on: boolean) => Promise<StaffFieldResult>
}

export function admissionsActions(api: AdmissionsApi, client: Pick<QueryClient, 'invalidateQueries'>): AdmissionsActions {
  const then =
    (...keys: (readonly string[])[]) =>
    async <T>(p: Promise<T>): Promise<T> => {
      const out = await p
      for (const queryKey of keys) await client.invalidateQueries({ queryKey })
      return out
    }
  // The scoreboard counts leads created, assigned and admitted; notes change none of those.
  const leadsAndScores = then(admissionsKeys.leads, admissionsKeys.scoreboardAll)
  return {
    createLead: (body, key = newIdempotencyKey()) => leadsAndScores(api.createLead(body, key)),
    updateLead: (id, body) => leadsAndScores(api.updateLead(id, body, newIdempotencyKey())),
    addNote: (id, text) => then(admissionsKeys.leads)(api.addNote(id, { text }, newIdempotencyKey())),
    assign: (leadIds, ownerId) => leadsAndScores(api.assign({ leadIds, ownerId }, newIdempotencyKey())),
    // Off sends their open leads back to Unassigned (the scoreboard's counts move: review N2); on or off changes who
    // is marked for field visits.
    setStaffField: (staffId, on) =>
      then(admissionsKeys.leads, admissionsKeys.assignees, admissionsKeys.scoreboardAll)(api.setStaffField(staffId, { on }, newIdempotencyKey())),
  }
}

export function useAdmissionsActions(): AdmissionsActions {
  const client = useQueryClient()
  return useMemo(() => admissionsActions(admissionsApi, client), [client])
}
