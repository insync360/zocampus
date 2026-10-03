import { describe, expect, it } from 'vitest'
import {
  allowedTransitions,
  checkTransition,
  isReadOnly,
  LIFECYCLE_STATES,
  signInAllowed,
  transitionRule,
  type LifecycleFacts,
  type LifecycleState,
} from '../lifecycle'

// Every fact satisfied: a transition that is still refused with these is refused by the state machine itself.
const READY: LifecycleFacts = {
  planRecorded: true,
  adminUsers: 1,
  activeStudents: 10,
  handoverSignedAt: '2026-10-01',
  isDemo: false,
  isTraining: false,
}

// The whole matrix, written out once: from → the states it may move to. Anything else is refused.
const EXPECTED: Record<LifecycleState, LifecycleState[]> = {
  draft: ['setup', 'offboarded'],
  setup: ['uat', 'offboarded'],
  uat: ['setup', 'handover', 'offboarded'],
  handover: ['uat', 'live', 'offboarded'],
  live: ['suspended', 'offboarded'],
  suspended: ['live', 'offboarded'],
  offboarded: [],
}

describe('the lifecycle state machine', () => {
  it('has the seven states, in order', () => {
    expect(LIFECYCLE_STATES).toEqual(['draft', 'setup', 'uat', 'handover', 'live', 'suspended', 'offboarded'])
  })

  describe.each(LIFECYCLE_STATES)('from %s', (from) => {
    it.each(LIFECYCLE_STATES)(`to %s follows the matrix`, (to) => {
      const allowed = EXPECTED[from].includes(to)
      expect(transitionRule(from, to) !== undefined).toBe(allowed)
      const check = checkTransition(from, to, READY)
      if (allowed) expect(check).toEqual({ ok: true })
      else expect(check).toEqual({ ok: false, code: 'not_allowed', reasons: [expect.any(String)] })
    })

    it('lists exactly its allowed transitions', () => {
      expect(allowedTransitions(from).map((t) => t.to)).toEqual(EXPECTED[from])
    })
  })

  it('never allows staying in the same state', () => {
    for (const s of LIFECYCLE_STATES) expect(transitionRule(s, s)).toBeUndefined()
  })

  it('offboarded is final', () => {
    expect(allowedTransitions('offboarded')).toEqual([])
  })

  it('suspending and offboarding need a reason and a confirmation; offboarding confirms with the subdomain', () => {
    expect(transitionRule('live', 'suspended')).toMatchObject({ requiresReason: true, confirm: 'reason' })
    for (const from of ['draft', 'setup', 'uat', 'handover', 'live', 'suspended'] as const) {
      expect(transitionRule(from, 'offboarded')).toMatchObject({ requiresReason: true, confirm: 'subdomain' })
    }
    expect(transitionRule('draft', 'setup')).toMatchObject({ requiresReason: false, confirm: 'none' })
    expect(transitionRule('suspended', 'live')).toMatchObject({ requiresReason: false })
  })

  it('every rule has a button label', () => {
    for (const from of LIFECYCLE_STATES) for (const t of allowedTransitions(from)) expect(t.label).toMatch(/\S/)
  })
})

describe('the checks on each transition', () => {
  it('draft → setup needs the plan and price recorded', () => {
    expect(checkTransition('draft', 'setup', { ...READY, planRecorded: false })).toEqual({
      ok: false,
      code: 'blocked',
      reasons: ['Record the plan and monthly price first.'],
    })
  })

  it('setup → uat needs a school admin and students, and says which are missing', () => {
    expect(checkTransition('setup', 'uat', { ...READY, adminUsers: 0 })).toEqual({
      ok: false,
      code: 'blocked',
      reasons: ['UAT needs at least one school admin who can sign in.'],
    })
    expect(checkTransition('setup', 'uat', { ...READY, activeStudents: 0 })).toEqual({
      ok: false,
      code: 'blocked',
      reasons: ['UAT needs imported students.'],
    })
    const both = checkTransition('setup', 'uat', { ...READY, adminUsers: 0, activeStudents: 0 })
    expect(both.ok === false && both.reasons).toHaveLength(2)
  })

  it('uat → handover keeps the same needs (the school is still tested on real data)', () => {
    expect(checkTransition('uat', 'handover', { ...READY, adminUsers: 0 })).toMatchObject({
      ok: false,
      code: 'blocked',
    })
    expect(checkTransition('uat', 'handover', READY)).toEqual({ ok: true })
  })

  it('handover → live waits for the school admin’s handover sign-off', () => {
    expect(checkTransition('handover', 'live', { ...READY, handoverSignedAt: null })).toEqual({
      ok: false,
      code: 'blocked',
      reasons: ['Waiting for the school admin to sign the handover.'],
    })
    expect(checkTransition('handover', 'live', READY)).toEqual({ ok: true })
  })

  it('back-steps, suspend, resume and offboard have no data checks', () => {
    const none: LifecycleFacts = {
      planRecorded: false,
      adminUsers: 0,
      activeStudents: 0,
      handoverSignedAt: null,
      isDemo: false,
      isTraining: false,
    }
    for (const [from, to] of [
      ['uat', 'setup'],
      ['handover', 'uat'],
      ['live', 'suspended'],
      ['suspended', 'live'],
      ['draft', 'offboarded'],
      ['live', 'offboarded'],
    ] as const) {
      expect(checkTransition(from, to, none), `${from} → ${to}`).toEqual({ ok: true })
    }
  })
})

describe('the demo school (PLAT-8: a permanent tenant)', () => {
  it('can never be offboarded (suspending it is reversible, so allowed)', () => {
    const demo = { ...READY, isDemo: true }
    const reason = "The demo school is permanent: it can't be offboarded."
    expect(checkTransition('live', 'suspended', demo)).toEqual({ ok: true })
    for (const from of ['draft', 'setup', 'uat', 'handover', 'live', 'suspended'] as const) {
      expect(checkTransition(from, 'offboarded', demo)).toEqual({ ok: false, code: 'blocked', reasons: [reason] })
    }
    expect(checkTransition('suspended', 'live', demo)).toEqual({ ok: true })
  })
})

describe('a training sandbox (PLAT-7: never live, never billed)', () => {
  const training = { ...READY, isTraining: true, planRecorded: false }

  it('starts setup without a plan (it is never billed)', () => {
    expect(checkTransition('draft', 'setup', training)).toEqual({ ok: true })
  })

  it('can never move towards go-live: no handover, no live', () => {
    const reason = 'A training sandbox never goes live.'
    expect(checkTransition('uat', 'handover', training)).toEqual({ ok: false, code: 'blocked', reasons: [reason] })
    expect(checkTransition('handover', 'live', training)).toEqual({ ok: false, code: 'blocked', reasons: [reason] })
  })

  it('may still be tested and offboarded like any school', () => {
    expect(checkTransition('setup', 'uat', training)).toEqual({ ok: true })
    expect(checkTransition('uat', 'setup', training)).toEqual({ ok: true })
    expect(checkTransition('setup', 'offboarded', training)).toEqual({ ok: true })
  })
})

describe('what each state allows', () => {
  it('only suspended and offboarded schools are read-only', () => {
    expect(LIFECYCLE_STATES.filter(isReadOnly)).toEqual(['suspended', 'offboarded'])
  })

  it('people sign in from setup to suspended (read-only), never in draft or once offboarded', () => {
    expect(LIFECYCLE_STATES.filter(signInAllowed)).toEqual(['setup', 'uat', 'handover', 'live', 'suspended'])
  })
})
