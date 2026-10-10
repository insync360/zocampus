// Fees → Concessions on the API (Prompt 18): the loader, how the '@/mock' selectors read the answer, and the tab's
// actions. The selectors keep their names (getConcessionRequests, getConcessionRegister; new getConcessionRules) and the
// store actions theirs (decideConcession, toggleConcessionRule), async. In a mock session nothing is fetched and the
// actions run the store's, as before.
import { useMemo } from 'react'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import type { ApiConcessionRequest, ApiConcessionRule, ApiConcessions } from '@shared/fee-concessions'
import type { ConcessionRequest, ConcessionRule, Student } from '@/mock/types'
import type { ConcessionRegisterRow } from '@/mock'
import { newIdempotencyKey } from '@/lib/api'
import { useDataStore } from '@/store/data'
import { useFeesCache } from '@/store/feesCache'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { combineLoaders, fromQuery, READY, type Loader } from '@/data/loader'
import { loadStudents, peopleKeys } from '@/data/people/loaders'
import { cachedStudent } from '@/data/people/read'
import { feesApi, type FeesApi } from './api'
import { studentAppId } from './counter-read'
import { feesKeys, loadCache } from './loaders'
import { toRupees } from './normalize'

export const concessionKeys = { all: [...feesKeys.all, 'concessions'] as const }

/** The Concessions tab's data: rules, requests and the register. */
export async function loadConcessions(api: FeesApi = feesApi): Promise<number> {
  const cache = loadCache()
  const answer = await api.concessions()
  cache().putConcessions(answer)
  return answer.requests.length
}

/** Fees → Concessions: the students (names and classes on the queue and the register) and the tab's data. */
export function useConcessionsLoader(): Loader {
  const source = useDataSource()
  const students = useQuery({ queryKey: peopleKeys.students, queryFn: () => loadStudents(), enabled: source === 'api' })
  const tab = useQuery({ queryKey: concessionKeys.all, queryFn: () => loadConcessions(), enabled: source === 'api' })
  return source === 'api' ? combineLoaders(fromQuery(students), fromQuery(tab)) : READY
}

/** The fees page's tab count of pending requests, without holding the page for it. */
export function useConcessionsStatus(): void {
  const source = useDataSource()
  useQuery({ queryKey: concessionKeys.all, queryFn: () => loadConcessions(), enabled: source === 'api' })
}

// ── Reads the selectors make ─────────────────────────────────────────────────────────────────────────────────────

const cache = () => useFeesCache.getState()
export const concessionsLoaded = () => Boolean(cache().concessions)

const APPROVER: Record<ApiConcessionRule['approverRole'], ConcessionRule['approver']> = {
  accountant: 'Accountant',
  principal: 'Principal',
  admin: 'Admin',
}

/** An API rule as the app's rule: its key is its id (stable across versions). */
export function concessionRuleOf(r: ApiConcessionRule): ConcessionRule {
  return {
    id: r.key,
    name: r.name,
    kind: r.kind,
    value: r.kind === 'percent' ? (r.percentBp ?? 0) / 100 : r.kind === 'fixed' ? toRupees(r.amountPaise ?? 0) : 0,
    appliesTo: r.appliesTo === 'tuition' ? 'Tuition' : 'All heads',
    ...(r.capPaise ? { cap: toRupees(r.capPaise) } : {}),
    eligibility: r.eligibility,
    approver: APPROVER[r.approverRole],
    active: r.active,
  }
}

/** An API request as the app's: the student by the app's id, the rule by its key, people by name. */
export function concessionRequestOf(r: ApiConcessionRequest): ConcessionRequest {
  return {
    id: r.id,
    studentId: studentAppId(r.student.id, r.student.admissionNo),
    ruleId: r.ruleKey,
    // What came off (an approval never takes more than was unpaid), else what was asked for.
    amount: toRupees(r.decision?.appliedPaise ?? r.amountPaise),
    reason: r.reason,
    requestedBy: r.requestedByName,
    requestedOn: r.requestedOn,
    status: r.status,
    ...(r.decision ? { decidedBy: r.decision.byName, decidedOn: r.decision.on } : {}),
  }
}

let memo: { api: ApiConcessions; rules: ConcessionRule[]; requests: ConcessionRequest[] } | null = null
function views() {
  const api = cache().concessions
  if (!api) return null
  if (memo?.api !== api) {
    memo = { api, rules: api.rules.map(concessionRuleOf), requests: api.requests.map(concessionRequestOf) }
  }
  return memo
}

export const cachedConcessionRules = (): ConcessionRule[] | undefined => views()?.rules
export const cachedConcessionRequests = (): ConcessionRequest[] | undefined => views()?.requests

/** The register, with each student as the people cache has them (a student it doesn't know is left out). */
export function cachedConcessionRegister(): ConcessionRegisterRow[] | undefined {
  const api = cache().concessions
  if (!api) return undefined
  return api.register.flatMap((r) => {
    const student: Student | undefined = cachedStudent(studentAppId(r.student.id, r.student.admissionNo))
    if (!student) return []
    return [
      {
        id: r.id,
        student,
        name: r.name,
        amount: toRupees(r.amountPaise),
        approvedBy: r.approvedByName,
        approvedOn: r.approvedOn,
      },
    ]
  })
}

// ── Actions ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ConcessionActions {
  /** Approves or rejects a request. Approving takes the amount off the unpaid instalments, latest first. */
  decideConcession: (id: string, status: 'approved' | 'rejected', by: string, idempotencyKey?: string) => Promise<void>
  /** Pauses or resumes a rule (by its id: the rule's key in an API session). */
  toggleConcessionRule: (id: string, idempotencyKey?: string) => Promise<void>
}

function mockActions(): ConcessionActions {
  const store = () => useDataStore.getState()
  return {
    decideConcession: async (id, status, by) => store().decideConcession(id, status, by),
    toggleConcessionRule: async (id) => store().toggleConcessionRule(id),
  }
}

export function apiConcessionActions(api: FeesApi = feesApi, client: QueryClient = appQueryClient): ConcessionActions {
  return {
    decideConcession: async (id, status, _by, idempotencyKey = newIdempotencyKey()) => {
      const live = loadCache()
      const request = await api.decideConcession(id, { decision: status }, idempotencyKey)
      live().putConcessionRequest(request)
      // The register, the student's account and anything else on fees follow from the server.
      await client.invalidateQueries({ queryKey: feesKeys.all })
    },
    toggleConcessionRule: async (id, idempotencyKey = newIdempotencyKey()) => {
      const live = loadCache()
      const rule = live().concessions?.rules.find((r) => r.key === id)
      if (!rule) throw new Error('This rule isn’t loaded. Reload the page and try again.')
      const next = await api.setConcessionRuleActive(id, !rule.active, idempotencyKey)
      live().putConcessionRule(next)
      await client.invalidateQueries({ queryKey: concessionKeys.all })
    },
  }
}

export function concessionActions(source: DataSource): ConcessionActions {
  return source === 'api' ? apiConcessionActions() : mockActions()
}

/** The Concessions tab's actions for the current session's data source. */
export function useConcessionActions(): ConcessionActions {
  const source = useDataSource()
  return useMemo(() => concessionActions(source), [source])
}
