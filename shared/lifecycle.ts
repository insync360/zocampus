// The school lifecycle (Prompt 7; PRD PLAT-3, spec §5): Draft → Setup → UAT → Handover → Live, then Suspended and
// back, and Offboarded at the end. Pure: the API loads the facts, checks here, and then moves the school through
// transition_school() (migration 0006), which re-checks the same pairs (a test compares the two) under a row lock and
// writes platform_audit in the same transaction. The console uses the same rules to show each button and its reason.
//
// Back-steps: UAT → Setup and Handover → UAT are allowed. Before go-live nothing irreversible has happened (messages go
// only to the test whitelist and payments run in test mode), so a school that finds a problem in UAT can go back to
// fix its data. Once Live, a school never goes back: it can only be suspended (read-only) or offboarded.

export const LIFECYCLE_STATES = ['draft', 'setup', 'uat', 'handover', 'live', 'suspended', 'offboarded'] as const
export type LifecycleState = (typeof LIFECYCLE_STATES)[number]

export function isLifecycleState(value: string): value is LifecycleState {
  return (LIFECYCLE_STATES as readonly string[]).includes(value)
}

export const LIFECYCLE_LABEL: Record<LifecycleState, string> = {
  draft: 'Draft',
  setup: 'Setup',
  uat: 'UAT',
  handover: 'Handover',
  live: 'Live',
  suspended: 'Suspended',
  offboarded: 'Offboarded',
}

/** What the platform team must confirm: nothing, a reason in a dialog, or the reason plus the school's subdomain. */
export type TransitionConfirm = 'none' | 'reason' | 'subdomain'

export interface TransitionRule {
  from: LifecycleState
  to: LifecycleState
  /** The console's button. */
  label: string
  requiresReason: boolean
  confirm: TransitionConfirm
}

const rule = (from: LifecycleState, to: LifecycleState, label: string, confirm: TransitionConfirm = 'none') => ({
  from,
  to,
  label,
  requiresReason: confirm !== 'none',
  confirm,
})

const BEFORE_OFFBOARDED = ['draft', 'setup', 'uat', 'handover', 'live', 'suspended'] as const

/** Every allowed transition, in the order the console shows them. migration 0006 mirrors the pairs. */
export const TRANSITIONS: readonly TransitionRule[] = [
  rule('draft', 'setup', 'Start setup'),
  rule('setup', 'uat', 'Move to UAT'),
  rule('uat', 'setup', 'Back to setup'),
  rule('uat', 'handover', 'Start handover'),
  rule('handover', 'uat', 'Back to UAT'),
  rule('handover', 'live', 'Go live'),
  rule('live', 'suspended', 'Suspend', 'reason'),
  rule('suspended', 'live', 'Resume'),
  ...BEFORE_OFFBOARDED.map((from) => rule(from, 'offboarded', 'Offboard', 'subdomain')),
]

export function transitionRule(from: LifecycleState, to: LifecycleState): TransitionRule | undefined {
  return TRANSITIONS.find((t) => t.from === from && t.to === to)
}

export function allowedTransitions(from: LifecycleState): TransitionRule[] {
  return TRANSITIONS.filter((t) => t.from === from)
}

/** What the checks need to know about a school, loaded by the API in the transition's transaction. */
export interface LifecycleFacts {
  /** A plan and a monthly price are recorded (the contract). */
  planRecorded: boolean
  /** Enabled people holding the admin role at the school. */
  adminUsers: number
  /** Students with an active enrolment. */
  activeStudents: number
  /** When the school admin signed the handover (Prompt 11); null until then. */
  handoverSignedAt: string | null
  /** The demo school (Aarambh) is a permanent tenant (PLAT-8): never offboarded. */
  isDemo: boolean
  /** A training sandbox (Prompt 11, PLAT-7): never billed (no plan needed), never goes live. */
  isTraining: boolean
}

export type TransitionCheck = { ok: true } | { ok: false; code: 'not_allowed' | 'blocked'; reasons: string[] }

const testedOnRealData = (facts: LifecycleFacts) => [
  ...(facts.adminUsers < 1 ? ['UAT needs at least one school admin who can sign in.'] : []),
  ...(facts.activeStudents < 1 ? ['UAT needs imported students.'] : []),
]

/** The checks per transition; a transition not listed has none. */
const CHECKS: Partial<Record<`${LifecycleState}>${LifecycleState}`, (facts: LifecycleFacts) => string[]>> = {
  'draft>setup': (f) => (f.planRecorded || f.isTraining ? [] : ['Record the plan and monthly price first.']),
  'setup>uat': testedOnRealData,
  'uat>handover': testedOnRealData,
  'handover>live': (f) => (f.handoverSignedAt ? [] : ['Waiting for the school admin to sign the handover.']),
}

/** Whether a school may move from one state to another, and if not, why (sentences for the console). */
export function checkTransition(from: LifecycleState, to: LifecycleState, facts: LifecycleFacts): TransitionCheck {
  if (!transitionRule(from, to)) {
    return {
      ok: false,
      code: 'not_allowed',
      reasons: [`A school can't move from ${LIFECYCLE_LABEL[from]} to ${LIFECYCLE_LABEL[to]}.`],
    }
  }
  // Suspending the demo school is reversible (and how a demo shows read-only mode); offboarding never is.
  if (facts.isDemo && to === 'offboarded') {
    return { ok: false, code: 'blocked', reasons: ["The demo school is permanent: it can't be offboarded."] }
  }
  // A training sandbox is never billed and never goes live (migration 0010 refuses it too: LC005).
  if (facts.isTraining && (to === 'handover' || to === 'live')) {
    return { ok: false, code: 'blocked', reasons: ['A training sandbox never goes live.'] }
  }
  const reasons = CHECKS[`${from}>${to}`]?.(facts) ?? []
  return reasons.length ? { ok: false, code: 'blocked', reasons } : { ok: true }
}

/** Suspended and offboarded schools are read-only for every school user (the API answers writes with 423). */
export function isReadOnly(state: LifecycleState): boolean {
  return state === 'suspended' || state === 'offboarded'
}

/** People sign in from Setup on; a suspended school still lets them in, read-only. Never in Draft or Offboarded. */
export function signInAllowed(state: LifecycleState): boolean {
  return state !== 'draft' && state !== 'offboarded'
}
