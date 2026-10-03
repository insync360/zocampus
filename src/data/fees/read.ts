// How the '@/mock' fee-setup selectors read the fees cache in an API session (Prompt 16). The cache holds the API's
// answer as it came; this turns it into the app's shapes (rupees, the demo's route ids), memoized on the cache's state.
import type { ApiClassFees, ApiFeeSetup, ApiRouteFee } from '@shared/fee-setup'
import type { BusRoute, ClassFeeSetup, LineItem, OneTimeFee } from '@/mock/types'
import { routes as mockRoutes } from '@/mock/data/school'
import { useSession } from '@/store/session'
import { useFeesCache } from '@/store/feesCache'
import { DEMO_SCHOOL } from '@/data/people/bridge'
import { headSetting, routeOf, toRupees } from './normalize'

export interface RouteFeeRow {
  route: BusRoute
  amount: number
  students: number
}

export interface FeeSetupView {
  classes: ClassFeeSetup[]
  /** Term name and due date per class (the class's current plan). */
  plans: Record<string, { name: string; dueDate: string }[]>
  previous: Record<string, LineItem[]>
  previousYear: string | null
  routeFees: RouteFeeRow[]
  oneTimeFees: OneTimeFee[]
}

const isDemo = () => useSession.getState().school?.subdomain === DEMO_SCHOOL

/** Whether the setup has loaded (the cache is then the answer, not the mock). */
export const feeSetupLoaded = () => useFeesCache.getState().setup !== null

/** The app's id for a route fee row: the demo's mock route id (its key), otherwise the API's id. */
export const routeAppId = (row: ApiRouteFee, demo = isDemo()) => (demo ? row.key : row.id)

export function viewOf(setup: ApiFeeSetup, demo: boolean): FeeSetupView {
  const plans: FeeSetupView['plans'] = {}
  for (const c of setup.classes) plans[c.className] = (c.structure?.instalments ?? []).map((i) => ({ name: i.name, dueDate: i.dueDate }))
  return {
    classes: setup.classes.map((c) => ({ className: c.className, heads: (c.structure?.heads ?? []).map(headSetting) })),
    plans,
    previous: Object.fromEntries(setup.previous.map((p) => [p.className, p.heads.map((h) => ({ name: h.name, amount: toRupees(h.amountPaise) }))])),
    previousYear: setup.previousYear?.label ?? null,
    routeFees: setup.routeFees.map((r) => ({
      route: routeOf(r, mockRoutes.find((m) => m.id === r.key), demo),
      amount: toRupees(r.amountPaise),
      students: r.students,
    })),
    oneTimeFees: setup.oneTimeHeads.map((h) => ({ name: h.name, amount: toRupees(h.amountPaise), refundable: h.refundable, note: h.note })),
  }
}

let key: { setup: ApiFeeSetup | null; demo: boolean } | null = null
let view: FeeSetupView | null = null

/** The cache as the selectors' view (null until the setup has loaded). */
export function cachedFeeSetupView(): FeeSetupView | null {
  const setup = useFeesCache.getState().setup
  const demo = isDemo()
  if (!key || key.setup !== setup || key.demo !== demo) {
    view = setup ? viewOf(setup, demo) : null
    key = { setup, demo }
  }
  return view
}

/** A real school before anything loaded: nothing at all (never the demo's fees). */
export const EMPTY_FEE_SETUP: FeeSetupView = { classes: [], plans: {}, previous: {}, previousYear: null, routeFees: [], oneTimeFees: [] }

/** The plan set on the tab for a class with no structure yet (saved with its first head). */
export function cachedDraftPlan(className: string): { name: string; dueDate: string }[] {
  const cls = cachedClassFees(className)
  const plan = cls ? useFeesCache.getState().draftPlans[cls.classId] : undefined
  return (plan ?? []).map((p) => ({ name: p.name, dueDate: p.dueDate }))
}

/** Accounts generated this year (the opening-balance import needs them). */
export const cachedAccountsGenerated = (): number => useFeesCache.getState().setup?.accounts.generated ?? 0

/** A class's record in the cache, by its name ("10"). */
export const cachedClassFees = (className: string): ApiClassFees | undefined =>
  useFeesCache.getState().setup?.classes.find((c) => c.className === className)
