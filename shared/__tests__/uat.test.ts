import { describe, expect, it } from 'vitest'
import { LIFECYCLE_STATES } from '../lifecycle'
import {
  capAllows,
  routeMessage,
  effectivePaymentMode,
  outboundDecision,
  recipientWhitelisted,
  testModeOf,
  type Whitelist,
} from '../uat'
import { checklistComplete, HANDOVER_ITEMS, signOffProblems } from '../handover'

const WHITELIST: Whitelist = { phones: ['+919845022187'], emails: ['tester@school.in'] }

describe('test mode (PLAT-3, COM-5): UAT, handover and training sandboxes', () => {
  it('is on in UAT and Handover, off in every other state of a real school', () => {
    expect(LIFECYCLE_STATES.filter((s) => testModeOf(s, false) !== null)).toEqual(['uat', 'handover'])
    expect(testModeOf('uat', false)).toBe('uat')
    expect(testModeOf('handover', false)).toBe('handover')
  })

  it('is always on in a training sandbox, whatever its state', () => {
    for (const s of LIFECYCLE_STATES) expect(testModeOf(s, true)).toBe('training')
  })
})

describe('the whitelist', () => {
  it('matches SMS and WhatsApp by phone, email by address (any case), push by either', () => {
    expect(recipientWhitelisted(WHITELIST, 'sms', { phone: '+919845022187' })).toBe(true)
    expect(recipientWhitelisted(WHITELIST, 'whatsapp', { phone: '+919845022187' })).toBe(true)
    expect(recipientWhitelisted(WHITELIST, 'sms', { phone: '+919845022188' })).toBe(false)
    expect(recipientWhitelisted(WHITELIST, 'email', { email: 'Tester@School.in' })).toBe(true)
    expect(recipientWhitelisted(WHITELIST, 'email', { email: 'other@school.in' })).toBe(false)
    expect(recipientWhitelisted(WHITELIST, 'push', { email: 'tester@school.in' })).toBe(true)
    expect(recipientWhitelisted(WHITELIST, 'push', { phone: '+919845022187' })).toBe(true)
    expect(recipientWhitelisted(WHITELIST, 'push', {})).toBe(false)
  })

  it('never matches an SMS on an email address or an email on a phone', () => {
    expect(recipientWhitelisted(WHITELIST, 'sms', { email: 'tester@school.in' })).toBe(false)
    expect(recipientWhitelisted(WHITELIST, 'email', { phone: '+919845022187' })).toBe(false)
  })
})

describe('the outbound decision', () => {
  it('delivers everything when the school is not in test mode', () => {
    expect(outboundDecision(null, WHITELIST, 'sms', { phone: '+919000000001' })).toBe('deliver')
    expect(outboundDecision(null, { phones: [], emails: [] }, 'email', { email: 'a@b.in' })).toBe('deliver')
  })

  it('in test mode delivers only to the whitelist and suppresses the rest', () => {
    for (const mode of ['uat', 'handover', 'training'] as const) {
      expect(outboundDecision(mode, WHITELIST, 'sms', { phone: '+919845022187' })).toBe('deliver')
      expect(outboundDecision(mode, WHITELIST, 'sms', { phone: '+919000000001' })).toBe('suppress')
      expect(outboundDecision(mode, WHITELIST, 'email', { email: 'parent@gmail.com' })).toBe('suppress')
    }
  })

  it('an empty whitelist in test mode suppresses everything', () => {
    expect(outboundDecision('uat', { phones: [], emails: [] }, 'sms', { phone: '+919845022187' })).toBe('suppress')
  })
})

describe('the payment gateway mode', () => {
  it('is live only for a live (or suspended) real school configured live', () => {
    expect(effectivePaymentMode('live', false, 'live', true)).toBe('live')
    expect(effectivePaymentMode('suspended', false, 'live', true)).toBe('live')
    expect(effectivePaymentMode('live', false, 'test', true)).toBe('test')
  })

  it('UAT, handover and every earlier state force test mode', () => {
    for (const s of ['draft', 'setup', 'uat', 'handover', 'offboarded'] as const) {
      expect(effectivePaymentMode(s, false, 'live', true)).toBe('test')
    }
  })

  it('a school that never went live through the handover sign-off stays in test mode', () => {
    expect(effectivePaymentMode('live', false, 'live', false)).toBe('test')
  })

  it('a training sandbox is always in test mode', () => {
    for (const s of LIFECYCLE_STATES) expect(effectivePaymentMode(s, true, 'live', true)).toBe('test')
  })
})

describe('the go-live checklist (PLAT-6)', () => {
  const all = HANDOVER_ITEMS.map((item) => ({ item, ticked: true }))

  it('has the six items, in order', () => {
    expect(HANDOVER_ITEMS).toEqual([
      'data_verified',
      'fees_reconciled',
      'staff_invited',
      'gateway_live',
      'templates_approved',
      'support_contact',
    ])
  })

  it('is complete only when every item is ticked', () => {
    expect(checklistComplete(all)).toBe(true)
    expect(checklistComplete(all.map((x, i) => (i === 3 ? { ...x, ticked: false } : x)))).toBe(false)
    expect(checklistComplete(all.slice(1))).toBe(false)
    expect(checklistComplete([])).toBe(false)
  })

  it('sign-off needs the Handover state, the whole checklist and the school admin', () => {
    expect(signOffProblems({ state: 'handover', items: all, role: 'admin', signed: false })).toEqual([])
    expect(signOffProblems({ state: 'uat', items: all, role: 'admin', signed: false })).toEqual([
      'The school is not in Handover.',
    ])
    expect(signOffProblems({ state: 'handover', items: all.slice(2), role: 'admin', signed: false })).toEqual([
      'The platform team hasn’t ticked every item on the go-live checklist yet.',
    ])
    expect(signOffProblems({ state: 'handover', items: all, role: 'principal', signed: false })).toEqual([
      'Only the school’s admin can sign the handover.',
    ])
    expect(signOffProblems({ state: 'handover', items: all, role: 'admin', signed: true })).toEqual([
      'The handover is already signed.',
    ])
  })
})

describe('channels and the monthly cap', () => {
  const sms = (purpose: 'test_message' | 'sign_in_code' | 'invite' | 'reset_code', email: string | null = null) => ({
    purpose,
    channel: 'sms' as const,
    to: '+919845022187',
    recipient: { phone: '+919845022187', email },
  })

  it('a school message uses a paid channel only when the school has it on', () => {
    expect(routeMessage(sms('test_message'), ['sms'])).toEqual({ channel: 'sms', to: '+919845022187' })
    expect(routeMessage({ ...sms('test_message'), channel: 'whatsapp' }, ['sms'])).toBeNull()
  })

  it('a paid channel that is off falls back to email when the person has one, else nothing', () => {
    expect(routeMessage(sms('test_message', 'a@b.in'), [])).toEqual({ channel: 'email', to: 'a@b.in' })
    expect(routeMessage(sms('test_message'), [])).toBeNull()
  })

  it('email and push are always allowed for a school message', () => {
    expect(routeMessage({ ...sms('test_message'), channel: 'email', to: 'a@b.in' }, [])).toEqual({
      channel: 'email',
      to: 'a@b.in',
    })
    expect(routeMessage({ ...sms('test_message'), channel: 'push', to: 'device' }, [])).toEqual({
      channel: 'push',
      to: 'device',
    })
  })

  it('system messages (codes, resets, invites) keep their channel whatever the school has on', () => {
    for (const purpose of ['sign_in_code', 'reset_code', 'invite'] as const) {
      expect(routeMessage(sms(purpose), [])).toEqual({ channel: 'sms', to: '+919845022187' })
    }
  })

  it('the cap: zero allows no paid message; otherwise paid sends stop once the month reaches it', () => {
    expect(capAllows(0, 0)).toBe(false)
    expect(capAllows(10_000, 0)).toBe(true)
    expect(capAllows(10_000, 9_999)).toBe(true)
    expect(capAllows(10_000, 10_000)).toBe(false)
  })
})
