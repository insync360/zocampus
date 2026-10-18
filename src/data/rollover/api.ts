// Calls for the year rollover API (Prompt 34). The contract is shared/rollover.ts; the server is
// server/src/routes/rollover.ts. Writes carry an Idempotency-Key and the CSRF header (src/lib/api.ts).
//
// The rollover is about the school's current year and the next one, whatever year the top bar is looking at, so none
// of these calls carries X-Academic-Year (`currentYear`).
import type {
  ApiRolloverCommit,
  ApiRolloverPlan,
  ApiRolloverStatus,
  CommitRolloverBody,
  PrepareRolloverBody,
  RolloverDecisionsBody,
} from '@shared/rollover'
import { api, type ApiClient } from '@/lib/api'

const BASE = '/v1/rollover'
const currentYear = true as const

/** POST /rollover/prepare: what was added to the next year (nothing the second time), and where the school stands. */
export interface PrepareResult {
  fromYear: string
  toYear: string
  yearCreated: boolean
  sectionsAdded: number
  timetableLessonsAdded: number
  subjectTeachersAdded: number
  routeFeesAdded: number
  oneTimeHeadsAdded: number
  concessionRulesAdded: number
  lateFeeRuleAdded: boolean
  status: ApiRolloverStatus
}

export function createRolloverApi(client: ApiClient = api) {
  return {
    status: () => client.get<ApiRolloverStatus>(BASE, { currentYear }),
    prepare: (body: PrepareRolloverBody, idempotencyKey?: string) => client.post<PrepareResult>(`${BASE}/prepare`, body, { idempotencyKey, currentYear }),
    /** The class names whose fee structure was copied into the next year. */
    copyFeeStructures: (idempotencyKey?: string) => client.post<{ copied: string[] }>(`${BASE}/fee-structures/copy`, undefined, { idempotencyKey, currentYear }),
    /** The dry run. 409 `conflict` with `details.reason === 'not_prepared'` until the next year has been made ready. */
    plan: () => client.get<ApiRolloverPlan>(`${BASE}/plan`, { currentYear }),
    /** Up to 500 decisions a call. */
    saveDecisions: (body: RolloverDecisionsBody, idempotencyKey?: string) => client.put<{ changed: number }>(`${BASE}/decisions`, body, { idempotencyKey, currentYear }),
    commit: (body: CommitRolloverBody, idempotencyKey?: string) => client.post<ApiRolloverCommit>(`${BASE}/commit`, body, { idempotencyKey, currentYear }),
  }
}

export type RolloverApi = ReturnType<typeof createRolloverApi>

export const rolloverApi: RolloverApi = createRolloverApi()
