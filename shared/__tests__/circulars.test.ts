import { describe, expect, it } from 'vitest'
import {
  audienceLabel,
  CALENDAR_EVENT_TONE,
  CALENDAR_EVENT_TYPES,
  fillCircularTranslation,
  eventNoticeAudience,
  indianMobile,
  isCalendarAudience,
  paidChannelFor,
  recipientStatus,
  templateProblem,
  unitOf,
} from '../circulars'

describe('audience labels (what the inbox and the Sent list read)', () => {
  it('matches the wording the app has always used', () => {
    expect(audienceLabel({ kind: 'all_parents' })).toBe('All parents')
    expect(audienceLabel({ kind: 'all_staff' })).toBe('All staff')
    expect(audienceLabel({ kind: 'class', className: '10' })).toBe('Class 10 parents')
    expect(audienceLabel({ kind: 'section', className: '10', sectionName: 'A' })).toBe('Class 10-A parents')
    expect(audienceLabel({ kind: 'class_range', from: '6', to: '10' })).toBe('Classes 6–10 parents')
    expect(audienceLabel({ kind: 'route', routeId: 'rt-3' }, 'Route 3')).toBe('Route 3 parents')
    expect(audienceLabel({ kind: 'custom', phones: ['+919845012345'] })).toBe('Custom list · 1 number')
    expect(audienceLabel({ kind: 'custom', phones: ['+919845012345', '+919845012346'] })).toBe(
      'Custom list · 2 numbers',
    )
  })

  it('counts parents, staff or numbers', () => {
    expect(unitOf('all_staff')).toBe('staff')
    expect(unitOf('custom')).toBe('numbers')
    expect(unitOf('section')).toBe('parents')
  })
})

describe('indianMobile', () => {
  it('normalises the ways people type a mobile number to E.164', () => {
    expect(indianMobile('98450 12345')).toBe('+919845012345')
    expect(indianMobile('+91 98450-12345')).toBe('+919845012345')
    expect(indianMobile('09845012345')).toBe('+919845012345')
    expect(indianMobile('919845012345')).toBe('+919845012345')
  })

  it('refuses what isn’t an Indian mobile', () => {
    expect(indianMobile('12345')).toBeNull()
    expect(indianMobile('5845012345')).toBeNull() // mobiles start 6–9
    expect(indianMobile('+44 7700 900123')).toBeNull()
  })
})

describe('paidChannelFor: WhatsApp for those on it, SMS as the fallback', () => {
  it('follows the channels chosen and the person’s WhatsApp', () => {
    expect(paidChannelFor(['push', 'whatsapp', 'sms'], true)).toBe('whatsapp')
    expect(paidChannelFor(['push', 'whatsapp', 'sms'], false)).toBe('sms')
    expect(paidChannelFor(['push', 'whatsapp'], false)).toBeNull()
    expect(paidChannelFor(['push', 'sms'], true)).toBe('sms')
    expect(paidChannelFor(['push'], true)).toBeNull()
  })
})

describe('recipientStatus', () => {
  const base = { read: false, inApp: false, paidDelivered: false, resent: false, paidChannel: true }
  it('read beats everything; in the app or a delivered message is delivered; otherwise failed', () => {
    expect(recipientStatus({ ...base, read: true })).toBe('read')
    expect(recipientStatus({ ...base, inApp: true })).toBe('delivered')
    expect(recipientStatus({ ...base, paidDelivered: true })).toBe('delivered')
    expect(recipientStatus(base)).toBe('failed')
  })

  it('a resend that reached them shows as resent; one that didn’t is still failed', () => {
    expect(recipientStatus({ ...base, paidDelivered: true, resent: true })).toBe('resent')
    expect(recipientStatus({ ...base, resent: true })).toBe('failed')
  })

  it('with no app and no paid channel for them, nothing could reach them: unreachable, not failed', () => {
    expect(recipientStatus({ ...base, paidChannel: false })).toBe('unreachable')
    expect(recipientStatus({ ...base, paidChannel: false, inApp: true })).toBe('delivered')
  })
})

describe('templateProblem', () => {
  const bodies = {
    en: 'Dear {student_name}, see you on {date}.',
    hi: '{student_name} {date} हिन्दी',
    kn: '{date} ಕನ್ನಡ: {student_name}',
    te: '{date} తెలుగు: {student_name}',
  }
  it('accepts a template whose translations keep the English variables', () => {
    expect(templateProblem({ title: 'PTM', bodies })).toBeNull()
  })
  it('accepts an edit with no Telugu (an app from before Telugu): that language is left as it is', () => {
    const { te: _te, ...old } = bodies
    expect(templateProblem({ title: 'PTM', bodies: old })).toBeNull()
  })
  it('refuses an empty title, an empty language, or a dropped variable', () => {
    expect(templateProblem({ title: ' ', bodies })).toBe('Add a title.')
    expect(templateProblem({ title: 'PTM', bodies: { ...bodies, kn: ' ' } })).toBe('Write the kn message.')
    expect(templateProblem({ title: 'PTM', bodies: { ...bodies, te: ' ' } })).toBe('Write the te message.')
    expect(templateProblem({ title: 'PTM', bodies: { ...bodies, te: 'ఏదో {date}' } })).toBe(
      'The te message is missing {student_name}.',
    )
    expect(templateProblem({ title: 'PTM', bodies: { ...bodies, hi: 'कोई {date}' } })).toBe(
      'The hi message is missing {student_name}.',
    )
  })
})

describe('the calendar', () => {
  it('tells the parents an event is for; nobody for a staff event', () => {
    expect(eventNoticeAudience('Whole school')).toEqual({ kind: 'all_parents' })
    expect(eventNoticeAudience('All parents')).toEqual({ kind: 'all_parents' })
    expect(eventNoticeAudience('Class 10 parents')).toEqual({ kind: 'class', className: '10' })
    expect(eventNoticeAudience('All staff')).toBeNull()
  })

  it('accepts only the audiences the console offers', () => {
    expect(isCalendarAudience('Whole school')).toBe(true)
    expect(isCalendarAudience('Class 6 parents')).toBe(true)
    expect(isCalendarAudience('Everyone in Bengaluru')).toBe(false)
  })
})

describe('circular translations (Translate / Show original)', () => {
  const family = { studentName: 'Rahul Sharma', classLabel: '10-A', dueAmount: '₹12,000', dueDate: '15 ಅಕ್ಟೋ' }
  const day = (iso: string) => `day(${iso})`

  it("fills the family, the fee due and the circular's own values; dates through formatDay", () => {
    const text = '{student_name} ({class}) {due_amount} {due_date} — {event} on {when}'
    expect(fillCircularTranslation(text, family, { event: 'PTM', when: '2026-09-12' }, day)).toBe(
      'Rahul Sharma (10-A) ₹12,000 15 ಅಕ್ಟೋ — PTM on day(2026-09-12)',
    )
  })

  it("the circular's values win over the family's, and an unknown name stays as written", () => {
    expect(
      fillCircularTranslation('{class} {receipt_no} {nope}', family, { class: '9-B', receipt_no: 'AY26-0001' }, day),
    ).toBe('9-B AY26-0001 {nope}')
  })
})

describe('calendar event colours', () => {
  it("every event type has its tone (the web's EVENT_STYLE and the app read it)", () => {
    expect(Object.keys(CALENDAR_EVENT_TONE).sort()).toEqual([...CALENDAR_EVENT_TYPES].sort())
    expect(CALENDAR_EVENT_TONE).toEqual({
      holiday: 'neutral',
      exam: 'academics',
      ptm: 'communication',
      event: 'operations',
      fee_due: 'finance',
    })
  })
})
