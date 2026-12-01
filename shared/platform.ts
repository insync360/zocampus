// The platform console's API contract (Prompt 7; PRD PLAT-2, PLAT-3, PLAT-9): /api/platform/* (server/src/routes/
// platform.ts) and the app's /platform screens (src/pages/platform/). Plus the school's own status (GET /api/v1/school),
// which the school app reads for the read-only banner and the modules.
import type { SchoolRole } from './auth'
import { formatRupeesFromPaise } from './format'
import type { LifecycleFacts, LifecycleState, TransitionConfirm } from './lifecycle'
import type { MenuSwitches } from './menus'
import type { ModuleKey } from './modules'
import type { HandoverView } from './handover'
import type { PaymentMode, TestMode } from './uat'

export type SchoolPlan = 'monthly' | 'annual'

/** One row of the schools list. */
export interface PlatformSchoolRow {
  id: string
  name: string
  subdomain: string
  lifecycleState: LifecycleState
  isDemo: boolean
  /** A training sandbox (Prompt 11): never billed, never live. */
  isTraining: boolean
  plan: SchoolPlan | null
  monthlyPricePaise: number | null
  /** Students with status active. */
  students: number
  /** People with a session seen in the last 7 days. */
  activeUsers7d: number
  /** The latest time any session at the school was seen. */
  lastActivityAt: string | null
  /** YYYY-MM-DD, IST: the first time the school went live. */
  goLiveOn: string | null
  lifecycleChangedAt: string | null
}

export interface PlatformSchoolList {
  schools: PlatformSchoolRow[]
  /** Rows matching the filters (all pages). */
  total: number
  page: number
  pageSize: number
  /** Schools per state, ignoring the state filter (the filter's counts). */
  stateCounts: Record<LifecycleState, number>
}

/** A transition the console can offer, with why it is blocked if it is. */
export interface TransitionOption {
  to: LifecycleState
  label: string
  confirm: TransitionConfirm
  requiresReason: boolean
  allowed: boolean
  reasons: string[]
}

export interface LifecycleEvent {
  id: string
  at: string
  from: LifecycleState | null
  to: LifecycleState | null
  reason: string | null
  actor: { id: string | null; name: string | null }
}

export interface PlatformSchoolUser {
  id: string
  name: string
  roles: SchoolRole[]
  disabled: boolean
}

export interface PlatformSchoolDetail {
  school: PlatformSchoolRow & {
    board: string | null
    city: string | null
    region: string | null
    createdAt: string
  }
  facts: LifecycleFacts
  transitions: TransitionOption[]
  /** Newest first. */
  timeline: LifecycleEvent[]
  settings: {
    modules: Record<ModuleKey, boolean>
    requireTotpForAdminAndAccountant: boolean
  }
  /** Staff accounts (every role but parent), up to 200. */
  users: PlatformSchoolUser[]
  /** Parent accounts, counted. */
  parentUsers: number
  /** Prompt 11: why the school is in test mode (UAT, Handover, a sandbox), or null. */
  testMode: TestMode | null
  /** The payment gateway mode configured, and the one it runs in (test until the school is live). */
  payment: { configured: PaymentMode; effective: PaymentMode }
  /** YYYY-MM-DD (IST), set by the handover sign-off. */
  billingStartsOn: string | null
  /** The go-live checklist and the sign-off. */
  handover: HandoverView
  /** For a real school: its training sandbox, if any. For a sandbox: the school it trains for. */
  training: {
    parent: { id: string; name: string; subdomain: string } | null
    sandbox: { id: string; name: string; subdomain: string; lifecycleState: LifecycleState } | null
  }
}

export interface TransitionRequest {
  to: LifecycleState
  reason?: string
  /** Offboarding: the school's subdomain, typed again. */
  confirm?: string
}

export interface TransitionResponse {
  school: PlatformSchoolRow
  /** False when the school was already in that state (a repeated request). */
  changed: boolean
}

export interface PlatformAuditEntry {
  id: string
  occurredAt: string
  realm: 'school' | 'platform'
  actor: { type: 'user' | 'platform' | 'system'; id: string | null; name: string | null }
  action: string
  school: { id: string; name: string } | null
  entityType: string
  entityId: string | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  reason: string | null
  detail: Record<string, unknown> | null
}

export interface PlatformAuditPage {
  entries: PlatformAuditEntry[]
  nextCursor: string | null
}

/** GET /api/v1/school: the signed-in person's school, for the shell (banner, menus) and Settings → Modules. */
export interface SchoolStatus {
  name: string
  subdomain: string
  lifecycleState: LifecycleState
  /** Suspended or offboarded: every write is refused with 423 school_suspended. */
  readOnly: boolean
  isDemo: boolean
  /** Prompt 11: UAT, Handover or a training sandbox: messages go only to the whitelist, payments run in test mode. */
  testMode: TestMode | null
  /** The payment gateway mode the school runs in (shared/uat.ts effectivePaymentMode). */
  paymentMode: PaymentMode
  /** What is on, after the v1.1 rule. */
  modules: Record<ModuleKey, boolean>
  /** Whether the school may switch each module on at all ("Coming in v1.1" when not). */
  available: Record<ModuleKey, boolean>
  /** Which roles get each module's menus, where the school changed it (shared/menus.ts). */
  menus: MenuSwitches
}

type PlanFields = Pick<PlatformSchoolRow, 'plan' | 'monthlyPricePaise' | 'isDemo'>

/** The monthly price in whole rupees ("₹10,000"), or "—" when none is recorded. Prices are paise in the API. */
export function planPrice(school: PlanFields): string {
  return school.monthlyPricePaise === null ? '—' : formatRupeesFromPaise(school.monthlyPricePaise)
}

/** The console's Plan column: "₹10,000 / month · Monthly", "Demo" or "Not recorded". */
export function planLabel(school: PlanFields): string {
  if (!school.plan || school.monthlyPricePaise === null) return school.isDemo ? 'Demo' : 'Not recorded'
  return `${planPrice(school)} / month · ${school.plan === 'annual' ? 'Annual' : 'Monthly'}`
}
