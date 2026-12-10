// The pure rules of shared/privacy.ts (Prompt 35): which purposes a school asks about, when a use about a child may
// go ahead, how an answer is recorded, when a request is due, and the retention cutoff.
import { describe, expect, it } from 'vitest'
import { FIXED_ACTIONS } from '../permissions'
import {
  AUTO_RETENTION_CATEGORIES,
  CONSENT_PURPOSES,
  ERASURE_KEPT,
  NO_CONSENT,
  OFFBOARDING_KEPT,
  RETENTION_CATEGORIES,
  applicablePurposes,
  childConsentAllows,
  childConsentEffect,
  consentPending,
  decisionFor,
  isAutoCategory,
  isChildPurpose,
  isPhotographDocument,
  requestClosed,
  requestDueOn,
  requestMoveAllowed,
  retentionCutoff,
} from '../privacy'
import {
  CURRENT_NOTICE_VERSION,
  PRIVACY_NOTICES,
  currentNotice,
  noticeByVersion,
  noticeLanguage,
} from '../privacy-notice'

describe('consent', () => {
  it('asks only about what the school can do: photographs always, a channel it has, location with transport', () => {
    expect(applicablePurposes({ messagingChannels: [], operationsOn: false })).toEqual(['photographs'])
    expect(applicablePurposes({ messagingChannels: ['whatsapp'], operationsOn: false })).toEqual([
      'photographs',
      'whatsapp',
    ])
    expect(applicablePurposes({ messagingChannels: ['sms', 'whatsapp'], operationsOn: true })).toEqual([
      ...CONSENT_PURPOSES,
    ])
  })

  it('a use about a child needs one guardian’s yes and nobody’s no', () => {
    expect(childConsentAllows([])).toBe(false)
    expect(childConsentAllows([null, null])).toBe(false)
    expect(childConsentAllows(['granted'])).toBe(true)
    expect(childConsentAllows(['granted', null])).toBe(true)
    expect(childConsentAllows(['granted', 'declined'])).toBe(false)
    expect(childConsentAllows(['granted', 'withdrawn'])).toBe(false)
    expect(childConsentAllows(['declined'])).toBe(false)
    // One parent agreed, the other has not answered: on, and the other is named as not answered.
    expect(
      childConsentEffect([
        { name: 'Suresh Sharma', decision: 'granted' },
        { name: 'Kavita Sharma', decision: null },
      ]),
    ).toEqual({ allowed: true, agreedBy: ['Suresh Sharma'], refusedBy: [], notAnswered: ['Kavita Sharma'] })
    expect(
      childConsentEffect([
        { name: 'A', decision: 'granted' },
        { name: 'B', decision: 'withdrawn' },
      ]),
    ).toMatchObject({
      allowed: false,
      refusedBy: ['B'],
    })
    expect(childConsentEffect([{ name: 'A', decision: null }]).allowed).toBe(false)
    expect(isChildPurpose('photographs')).toBe(true)
    expect(isChildPurpose('location')).toBe(true)
    expect(isChildPurpose('sms')).toBe(false)
  })

  it('a no after a yes is a withdrawal; a first no is a decline', () => {
    expect(decisionFor(true, null)).toBe('granted')
    expect(decisionFor(true, 'withdrawn')).toBe('granted')
    expect(decisionFor(false, null)).toBe('declined')
    expect(decisionFor(false, 'declined')).toBe('declined')
    expect(decisionFor(false, 'granted')).toBe('withdrawn')
    expect(decisionFor(false, 'withdrawn')).toBe('declined')
  })

  it('asks again when there is no answer, or the answer was given under an older notice', () => {
    expect(consentPending(NO_CONSENT, 'draft-1')).toBe(true)
    const answered = { decision: 'declined' as const, decidedAt: '2026-10-02T04:30:00.000Z', method: 'app' as const }
    expect(consentPending({ ...answered, noticeVersion: 'draft-1' }, 'draft-1')).toBe(false)
    expect(consentPending({ ...answered, noticeVersion: 'draft-1' }, 'v1')).toBe(true)
  })

  it('knows the office’s photograph document, and nothing else, as a photograph', () => {
    for (const name of [
      'Photo',
      'photo',
      ' Photograph ',
      'Photos',
      'Passport size photo',
      'passport-size photograph',
    ]) {
      expect(isPhotographDocument(name), name).toBe(true)
    }
    for (const name of [
      'Student photo',
      'Passport photo',
      'ID photo',
      'Photo 2026',
      'Class picture',
      'student-photograph',
    ]) {
      expect(isPhotographDocument(name), name).toBe(true)
    }
    for (const name of [
      'Aadhaar',
      'Birth certificate',
      'Photo ID proof',
      'TC from previous school',
      'Photocopy of TC',
    ]) {
      expect(isPhotographDocument(name), name).toBe(false)
    }
  })
})

describe('the notice', () => {
  it('is a draft until a lawyer’s version replaces it, in every language, and old versions stay', () => {
    const notice = currentNotice()
    expect(notice.version).toBe(CURRENT_NOTICE_VERSION)
    expect(notice.status).toBe('draft')
    expect(noticeByVersion('nope')).toBeUndefined()
    expect(new Set(PRIVACY_NOTICES.map((n) => n.version)).size).toBe(PRIVACY_NOTICES.length)
    for (const lang of ['en', 'hi', 'kn', 'te'] as const) {
      const text = notice.text[lang]
      expect(text.draftLabel.length, lang).toBeGreaterThan(5)
      for (const purpose of CONSENT_PURPOSES) {
        expect(text.purposes[purpose].label.length, `${lang} ${purpose}`).toBeGreaterThan(1)
        expect(text.purposes[purpose].body.length, `${lang} ${purpose}`).toBeGreaterThan(10)
      }
    }
    expect(notice.text.en.draftLabel).toBe('Draft: needs lawyer review')
    expect(noticeLanguage('kn')).toBe('kn')
    expect(noticeLanguage('te')).toBe('te')
    expect(noticeLanguage('ta')).toBe('en')
    expect(noticeLanguage(null)).toBe('en')
  })
})

describe('requests', () => {
  it('are due the school’s own number of days after they were raised', () => {
    expect(requestDueOn('2026-10-02', 30)).toBe('2026-11-01')
    expect(requestDueOn('2026-12-20', 30)).toBe('2027-01-19')
    expect(requestDueOn('2028-02-28', 1)).toBe('2028-02-29')
  })

  it('move forward only, and an erasure is completed by running it, never by hand', () => {
    expect(requestMoveAllowed('correction', 'open', 'in_progress')).toBe(true)
    expect(requestMoveAllowed('correction', 'open', 'completed')).toBe(true)
    expect(requestMoveAllowed('grievance', 'in_progress', 'rejected')).toBe(true)
    expect(requestMoveAllowed('erasure', 'in_progress', 'completed')).toBe(false)
    expect(requestMoveAllowed('erasure', 'open', 'rejected')).toBe(true)
    expect(requestMoveAllowed('access', 'completed', 'in_progress')).toBe(false)
    expect(requestMoveAllowed('access', 'open', 'withdrawn')).toBe(false)
    expect(requestMoveAllowed('access', 'open', 'open')).toBe(false)
    expect(requestClosed('withdrawn')).toBe(true)
    expect(requestClosed('in_progress')).toBe(false)
  })
})

describe('retention', () => {
  it('counts back whole months, to a real day', () => {
    expect(retentionCutoff('2026-10-02', 12)).toBe('2025-10-02')
    expect(retentionCutoff('2026-03-31', 1)).toBe('2026-02-28')
    expect(retentionCutoff('2028-03-31', 1)).toBe('2028-02-29')
    expect(retentionCutoff('2026-01-15', 2)).toBe('2025-11-15')
    expect(retentionCutoff('2026-10-02', 300)).toBe('2001-10-02')
  })

  it('lets a school set a period only where the job can delete; fee, payroll, exam and audit records are kept', () => {
    expect(AUTO_RETENTION_CATEGORIES).toEqual(['former_students', 'notifications', 'import_files'])
    expect(isAutoCategory('fees')).toBe(false)
    expect(isAutoCategory('notifications')).toBe(true)
    for (const key of ['fees', 'payroll', 'results', 'audit']) {
      const category = RETENTION_CATEGORIES.find((c) => c.key === key)!
      expect(category.auto, key).toBe(false)
      expect(category.basis, key).toMatch(/^Kept\./)
      // No legal period is claimed anywhere: the gap is named instead.
      expect(category.basis, key).toMatch(/lawyer/)
    }
    for (const category of RETENTION_CATEGORIES) expect(category.basis).not.toMatch(/\b\d+ years?\b/)
  })

  it('names what an erasure and an offboarding keep, each with its reason', () => {
    expect(ERASURE_KEPT.map((k) => k.key)).toEqual([
      'fees',
      'results',
      'certificates',
      'archived',
      'identity',
      'audit',
      'request',
    ])
    for (const kept of ERASURE_KEPT) expect(kept.why.length).toBeGreaterThan(10)
    expect(OFFBOARDING_KEPT.map((k) => k.table)).toEqual([
      'schools',
      'billing_invoices',
      'usage_daily',
      'platform_audit',
      'audit_log',
      'school_offboardings',
    ])
  })
})

describe('who may do what', () => {
  it('a parent answers and asks for their own; only the school’s leaders manage and erase', () => {
    expect(FIXED_ACTIONS['privacy.own']).toEqual(['parent'])
    expect(FIXED_ACTIONS['privacy.manage']).toEqual(['admin', 'principal'])
    expect(FIXED_ACTIONS['privacy.erase']).toEqual(['admin', 'principal'])
  })
})
