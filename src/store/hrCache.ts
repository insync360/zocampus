// The client cache for Prompt 28's HR data from the API (docs/backend/ui-migration-pattern.md): staff leave requests
// and balances, the leave types and the school's calendar they are counted on, HR's holiday list, who is away, and
// reimbursement claims. Loaders (src/data/hr/loaders.ts) write here; the '@/mock' selectors (getStaffLeaveRequests,
// getLeaveBalance, getClaims, getHolidays …) read it in a real (API) session, where the mock's leave, claims and
// holiday list are never read (the demo school's are seeded on the server). A dev-switcher session never touches it.
// Staff ids are the app's (the mock's keys for the demo school, src/data/people/bridge.ts; the API's UUIDs otherwise),
// with a map back to the API's ids for calls.
import { create } from 'zustand'
import type { ApiAcademicYear, ApiLeaveType } from '@shared/hr'
import type { Holiday, LeaveRequest, ReimbursementClaim } from '@/mock/types'

/** A leave request in the app's shape, plus what the API adds. `id` is the API's id. */
export interface CachedLeaveRequest extends LeaveRequest {
  /** Always set from the API: the working days it takes. */
  days: number
  paid: boolean
  decidedByName?: string
  cancelReason?: string
}

/** A claim in the app's shape (`id` is its number, "CLM-0037"), plus what the API adds. */
export interface CachedClaim extends ReimbursementClaim {
  apiId: string
  amountPaise: number
  /** Whether a bill is stored (a download link can be asked for). */
  hasReceipt: boolean
  decidedByName?: string
}

/** One type's balance, in days (half days ÷ 2). */
export interface CachedBalance {
  type: string
  entitled: number
  left: number
  pending: number
}

export interface HrStaffRef {
  id: string
  employeeId: string
  name: string
  designation: string
  department: string
}

/** Someone on approved leave on one day. */
export interface CachedAway {
  staffId: string
  requestId: string
  type: string
  date: string
  halfDay: boolean
}

export interface HrContext {
  year: ApiAcademicYear | null
  /** The school's day as the server sees it. */
  today: string
  types: ApiLeaveType[]
  workingDays: number[]
}

type Loaded = { all: boolean; staff: Record<string, true> }

export interface HrCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  context: HrContext | null
  /** HR's holiday list (ids are the API's); null until a load answers. */
  holidays: Holiday[] | null
  /** The signed-in person's own staff id (app id), once GET /hr/leave/me or /hr/claims/me answered. */
  myStaffId: string | null
  /** Leave request id → request. */
  requests: Record<string, CachedLeaveRequest>
  requestsLoaded: Loaded
  /** Staff app id → balances. */
  balances: Record<string, CachedBalance[]>
  balancesLoaded: Loaded
  /** Staff the HR responses named, by app id. */
  staff: Record<string, HrStaffRef>
  /** The current staff HR's balances list, in the API's order (app ids). */
  staffOrder: string[]
  /** Claim number → claim. */
  claims: Record<string, CachedClaim>
  claimsLoaded: Loaded
  away: CachedAway[]
  awayRanges: { from: string; to: string }[]
  ids: { staff: Record<string, string> }
  ingestContext: (context: HrContext, holidays: Holiday[]) => void
  ingestHolidays: (holidays: Holiday[], context?: Pick<HrContext, 'year' | 'workingDays'>) => void
  setMyStaff: (staffId: string) => void
  ingestStaff: (refs: HrStaffRef[], apiIds: Record<string, string>, order?: string[]) => void
  /** `loaded`: a staff id whose requests are all here, or '*' for the whole school's (requests no longer listed drop out). */
  ingestRequests: (list: CachedLeaveRequest[], loaded?: string) => void
  ingestBalances: (balances: Record<string, CachedBalance[]>, loaded?: string) => void
  ingestClaims: (list: CachedClaim[], loaded?: string) => void
  ingestAway: (range: { from: string; to: string }, list: CachedAway[]) => void
  reset: () => void
}

const empty = () => ({
  context: null as HrContext | null,
  holidays: null as Holiday[] | null,
  myStaffId: null as string | null,
  requests: {} as Record<string, CachedLeaveRequest>,
  requestsLoaded: { all: false, staff: {} } as Loaded,
  balances: {} as Record<string, CachedBalance[]>,
  balancesLoaded: { all: false, staff: {} } as Loaded,
  staff: {} as Record<string, HrStaffRef>,
  staffOrder: [] as string[],
  claims: {} as Record<string, CachedClaim>,
  claimsLoaded: { all: false, staff: {} } as Loaded,
  away: [] as CachedAway[],
  awayRanges: [] as { from: string; to: string }[],
  ids: { staff: {} as Record<string, string> },
})

const mark = (loaded: Loaded, which?: string): Loaded =>
  !which ? loaded : which === '*' ? { ...loaded, all: true } : { ...loaded, staff: { ...loaded.staff, [which]: true } }

/** Drops what a whole load replaces: everything ('*') or one person's records. */
function without<T extends { staffId: string }>(records: Record<string, T>, loaded?: string): Record<string, T> {
  if (!loaded) return { ...records }
  if (loaded === '*') return {}
  return Object.fromEntries(Object.entries(records).filter(([, r]) => r.staffId !== loaded))
}

export const useHrCache = create<HrCacheState>()((set) => ({
  generation: 0,
  ...empty(),
  ingestContext: (context, holidays) => set({ context, holidays }),
  ingestHolidays: (holidays, context) =>
    set((s) => ({
      holidays,
      context: context ? { today: s.context?.today ?? '', types: s.context?.types ?? [], ...s.context, ...context } : s.context,
    })),
  setMyStaff: (staffId) => set({ myStaffId: staffId }),
  ingestStaff: (refs, apiIds, order) =>
    set((s) => ({
      staff: { ...s.staff, ...Object.fromEntries(refs.map((r) => [r.id, r])) },
      staffOrder: order ?? s.staffOrder,
      ids: { staff: { ...s.ids.staff, ...apiIds } },
    })),
  ingestRequests: (list, loaded) =>
    set((s) => {
      const requests = without(s.requests, loaded)
      for (const r of list) requests[r.id] = r
      return { requests, requestsLoaded: mark(s.requestsLoaded, loaded) }
    }),
  ingestBalances: (balances, loaded) =>
    set((s) => ({
      balances: loaded === '*' ? balances : { ...s.balances, ...balances },
      balancesLoaded: mark(s.balancesLoaded, loaded),
    })),
  ingestClaims: (list, loaded) =>
    set((s) => {
      const claims = without(s.claims, loaded)
      for (const c of list) claims[c.id] = c
      return { claims, claimsLoaded: mark(s.claimsLoaded, loaded) }
    }),
  ingestAway: (range, list) =>
    set((s) => ({
      away: [...s.away.filter((a) => a.date < range.from || a.date > range.to), ...list],
      awayRanges: [...s.awayRanges, range],
    })),
  reset: () => set((s) => ({ generation: s.generation + 1, ...empty() })),
}))
