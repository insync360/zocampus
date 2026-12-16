// Admissions field visits (Phase 4): the shared rules, the new role's permissions and the module switch.
import { describe, expect, it } from 'vitest'
import { appLandingRole, appRolesOf } from '../app-auth'
import { DEFAULT_SCOPE, ROLE_PRIORITY, SCHOOL_ROLES, type SchoolRole } from '../auth'
import {
  CLOCK_AHEAD_MS,
  DUP_PLACE_MS,
  LATE_UPLOAD_MS,
  MAX_FIX_AGE_MS,
  defaultAdmissionYear,
  distanceM,
  ENQUIRY_STAGES,
  fieldMayMove,
  fixProblem,
  isAdmissionYear,
  leadCreateBody,
  leadPatchBody,
  normaliseIndianMobile,
  stageAfterVisit,
  visitBody,
  visitFlags,
} from '../admissions-field'
import { effectiveModules, moduleAvailable, refusedModules, V1_1_MODULES } from '../modules'
import { hasMenu, menuGrantable } from '../menus'
import { MODULE_KEYS } from '../modules'
import {
  can,
  DEFAULT_FIELD_PERMISSIONS,
  DEFAULT_PERMISSIONS,
  FIXED_ACTIONS,
  holdsFixedAction,
  principalFor,
  type FixedAction,
  type Principal,
} from '../permissions'

const ist = (s: string) => new Date(`${s}+05:30`)

describe('admission year (Review Focus 4, IST)', () => {
  it('turns to the next academic year on 1 October and stays there through March', () => {
    expect(defaultAdmissionYear(ist('2026-09-30T23:59:00'))).toBe('2026-27')
    expect(defaultAdmissionYear(ist('2026-10-01T00:00:00'))).toBe('2027-28')
    expect(defaultAdmissionYear(ist('2027-03-31T12:00:00'))).toBe('2027-28')
    expect(defaultAdmissionYear(ist('2027-04-01T00:00:00'))).toBe('2027-28')
  })

  it('reads the instant in IST, not UTC (18:30 UTC on 30 Sep is already 1 Oct in India)', () => {
    expect(defaultAdmissionYear(new Date('2026-09-30T18:30:00Z'))).toBe('2027-28')
    expect(defaultAdmissionYear(new Date('2026-09-30T18:29:00Z'))).toBe('2026-27')
  })

  it('knows a real year label', () => {
    expect(isAdmissionYear('2027-28')).toBe(true)
    expect(isAdmissionYear('2099-00')).toBe(true)
    expect(isAdmissionYear('2027-29')).toBe(false)
    expect(isAdmissionYear('27-28')).toBe(false)
  })
})

describe('Indian mobile numbers (Review Focus 5)', () => {
  it('reads every usual spelling of one number as the same family', () => {
    for (const raw of ['+91 98765 43210', '098765 43210', '9876543210', '91-9876543210']) {
      expect(normaliseIndianMobile(raw), raw).toBe('+919876543210')
    }
    expect(normaliseIndianMobile('(+91) 98765-43210')).toBe('+919876543210')
  })

  it('refuses landlines, short numbers and anything else', () => {
    for (const raw of [
      '0802345678',
      '080-2345678',
      '+91 80 2345 678',
      '2345 6789',
      '98765 4321',
      '12345',
      '',
      'abc9876543210',
      '+1 9876543210',
      '+91 12345 67890',
    ]) {
      expect(normaliseIndianMobile(raw), raw).toBeNull()
    }
  })

  it('a refused number is a field error on the phone', () => {
    const r = leadCreateBody.safeParse({ childName: 'A', classApplying: '1', parentName: 'B', phone: '080-2345678' })
    expect(r.success).toBe(false)
    expect(r.error?.issues.map((i) => i.path.join('.'))).toEqual(['phone'])
    const ok = leadCreateBody.parse({ childName: 'A', classApplying: '1', parentName: 'B', phone: '098765 43210' })
    expect(ok.phone).toBe('+919876543210')
  })
})

describe('stages', () => {
  it('a visit moves New to Contacted and never anything else', () => {
    expect(stageAfterVisit('new')).toBe('contacted')
    expect(stageAfterVisit('offered')).toBe('offered')
    expect(stageAfterVisit('lost')).toBe('lost')
  })

  it('the field may only set Contacted (from New) or Lost', () => {
    expect(fieldMayMove('new', 'contacted')).toBe(true)
    expect(fieldMayMove('contacted', 'lost')).toBe(true)
    expect(fieldMayMove('contacted', 'admitted')).toBe(false)
    expect(fieldMayMove('lost', 'new')).toBe(false)
    expect(fieldMayMove('admitted', 'lost')).toBe(false)
    expect(fieldMayMove('visit', 'contacted')).toBe(false)
    for (const to of ENQUIRY_STAGES.filter((s) => s !== 'contacted' && s !== 'lost')) {
      expect(fieldMayMove('new', to), to).toBe(false)
    }
  })
})

describe('the fix at the shutter', () => {
  const shutter = Date.parse('2026-12-08T10:00:00Z')
  it('accuracy up to 100 m is enough', () => {
    expect(fixProblem({ accuracyM: 100, locationAt: shutter }, shutter)).toBeNull()
    expect(fixProblem({ accuracyM: 101, locationAt: shutter }, shutter)).toBe('inaccurate')
  })
  it('a fix up to two minutes old is fresh', () => {
    expect(fixProblem({ accuracyM: 10, locationAt: shutter - 120_000 }, shutter)).toBeNull()
    expect(fixProblem({ accuracyM: 10, locationAt: shutter - 120_001 }, shutter)).toBe('stale')
    expect(MAX_FIX_AGE_MS).toBe(120_000)
  })
  it('no fix at all', () => {
    expect(fixProblem(null, shutter)).toBe('no_fix')
    expect(fixProblem({ accuracyM: Number.NaN, locationAt: shutter }, shutter)).toBe('no_fix')
  })
})

describe('visit flags', () => {
  const captured = Date.parse('2026-12-08T10:00:00Z')
  const base = {
    capturedAt: captured,
    receivedAt: captured + 1000,
    mockLocation: false,
    lat: 12.9716,
    lng: 77.5946,
    leadId: 'L1',
  }

  it('late upload: received more than 24 h after capture', () => {
    expect(visitFlags({ ...base, receivedAt: captured + LATE_UPLOAD_MS + 1 }, [])).toEqual(['late_upload'])
    expect(visitFlags({ ...base, receivedAt: captured + LATE_UPLOAD_MS }, [])).toEqual([])
  })

  it("clock ahead: captured more than 10 minutes after the server's receipt", () => {
    expect(visitFlags({ ...base, receivedAt: captured - CLOCK_AHEAD_MS - 1 }, [])).toEqual(['clock_ahead'])
    expect(visitFlags({ ...base, receivedAt: captured - CLOCK_AHEAD_MS }, [])).toEqual([])
  })

  it('mock location', () => {
    expect(visitFlags({ ...base, mockLocation: true }, [])).toEqual(['mock_location'])
  })

  it('after switch-off: a visit accepted from someone whose switch went off is flagged, with late upload as usual', () => {
    expect(visitFlags({ ...base, afterSwitchOff: true }, [])).toEqual(['after_switch_off'])
    expect(visitFlags({ ...base, afterSwitchOff: false }, [])).toEqual([])
    const eightDays = 8 * 24 * 3600_000
    expect(visitFlags({ ...base, receivedAt: captured + eightDays, afterSwitchOff: true }, [])).toEqual([
      'late_upload',
      'after_switch_off',
    ])
  })

  it('duplicate place: another family 29 m away and 4 minutes apart; never the same family', () => {
    // 29 m north: 29 / 111,195 m per degree of latitude.
    const near = { lat: base.lat + 29 / 111_195, lng: base.lng, capturedAt: captured - 4 * 60_000 }
    expect(distanceM(base, near)).toBeGreaterThan(28.5)
    expect(distanceM(base, near)).toBeLessThan(29.5)
    expect(visitFlags(base, [{ ...near, leadId: 'L2' }])).toEqual(['duplicate_place'])
    expect(visitFlags(base, [{ ...near, leadId: 'L1' }])).toEqual([])
    const far = { lat: base.lat + 31 / 111_195, lng: base.lng, capturedAt: captured, leadId: 'L2' }
    expect(visitFlags(base, [far])).toEqual([])
    expect(visitFlags(base, [{ ...near, leadId: 'L2', capturedAt: captured - DUP_PLACE_MS - 1 }])).toEqual([])
  })

  it('a consent refused carries no photo', () => {
    const visit = {
      clientId: '01890000-0000-7000-8000-000000000001',
      photoUploadId: '01890000-0000-7000-8000-000000000002',
      consent: { given: false, parentName: null, version: 'v1', lang: 'en' },
      lat: 12.97,
      lng: 77.59,
      accuracyM: 12,
      locationAt: '2026-12-08T10:00:00+05:30',
      capturedAt: '2026-12-08T10:00:01+05:30',
      mockLocation: false,
      outcome: 'interested',
    }
    const lead = { childName: 'A', classApplying: '1', parentName: 'B', phone: '9876543210' }
    expect(visitBody.safeParse({ lead, visit }).success).toBe(false)
    expect(visitBody.safeParse({ lead, visit: { ...visit, photoUploadId: null } }).success).toBe(true)
    const given = { ...visit, consent: { given: true, parentName: null, version: 'v1', lang: 'en' } }
    expect(visitBody.safeParse({ lead, visit: given }).success).toBe(false)
  })
})

describe('a visit to a family named by id (lane M re-review: id-only lead)', () => {
  const visit = {
    clientId: '01890000-0000-7000-8000-000000000001',
    photoUploadId: null,
    consent: { given: false, parentName: null, version: 'v1', lang: 'en' },
    lat: 12.97,
    lng: 77.59,
    accuracyM: 12,
    locationAt: '2026-12-08T10:00:00+05:30',
    capturedAt: '2026-12-08T10:00:01+05:30',
    mockLocation: false,
    outcome: 'interested',
  }
  const id = '01890000-0000-7000-8000-0000000000aa'

  it('an id alone is a lead; with an id the family fields are optional but still checked when sent', () => {
    expect(visitBody.parse({ lead: { id }, visit }).lead).toEqual({ id })
    expect(visitBody.safeParse({ lead: { id, phone: '9876543210' }, visit }).success).toBe(true)
    expect(visitBody.safeParse({ lead: { id, phone: '12345' }, visit }).success).toBe(false)
    expect(
      visitBody.safeParse({
        lead: { id, childName: 'A', classApplying: '1', parentName: 'B', phone: '9876543210' },
        visit,
      }).success,
    ).toBe(true)
  })

  it('without an id the family is still required in full', () => {
    expect(visitBody.safeParse({ lead: {}, visit }).success).toBe(false)
    expect(visitBody.safeParse({ lead: { childName: 'A', classApplying: '1', parentName: 'B' }, visit }).success).toBe(
      false,
    )
    expect(
      visitBody.safeParse({ lead: { childName: 'A', classApplying: '1', parentName: 'B', phone: '9876543210' }, visit })
        .success,
    ).toBe(true)
    expect(visitBody.safeParse({ lead: { id: 'not-a-uuid' }, visit }).success).toBe(false)
  })
})

describe('blank optional text (review I1)', () => {
  const family = { childName: 'A', classApplying: '1', parentName: 'B', phone: '9876543210' }

  it('a blank or whitespace-only optional field is absent on create and in a visit', () => {
    const blank = { area: '', address: '   ', currentSchool: ' ', pinCode: '', note: '  ' }
    const r = leadCreateBody.parse({ ...family, ...blank })
    for (const k of Object.keys(blank)) expect(r[k as keyof typeof r], k).toBeUndefined()
    expect(leadCreateBody.parse({ ...family, area: ' Jayanagar ' }).area).toBe('Jayanagar')
    expect(leadCreateBody.safeParse({ ...family, pinCode: '56001' }).success).toBe(false)

    const visit = {
      clientId: '01890000-0000-7000-8000-000000000001',
      photoUploadId: null,
      consent: { given: false, parentName: null, version: 'v1', lang: 'en' },
      lat: 12.97,
      lng: 77.59,
      accuracyM: 12,
      locationAt: '2026-12-08T10:00:00+05:30',
      capturedAt: '2026-12-08T10:00:01+05:30',
      mockLocation: false,
      outcome: 'interested',
      note: ' ',
    }
    const v = visitBody.parse({ lead: { ...family, area: '', address: ' ', currentSchool: '', pinCode: '' }, visit })
    expect(v.lead).toEqual({ ...family, phone: '+919876543210' })
    expect(v.visit.note).toBeUndefined()
  })

  it('a blank optional field in a PATCH clears it (null)', () => {
    const r = leadPatchBody.parse({ area: '', address: '  ', currentSchool: ' ', pinCode: '' })
    expect(r).toEqual({ area: null, address: null, currentSchool: null, pinCode: null })
    expect(leadPatchBody.parse({ area: ' HSR ' }).area).toBe('HSR')
  })
})

const principal = (role: SchoolRole, extra: Partial<Principal> = {}): Principal => ({
  ...principalFor(role, DEFAULT_SCOPE[role], DEFAULT_PERMISSIONS, DEFAULT_FIELD_PERMISSIONS, {
    userId: 'u1',
    staffId: 's1',
    sectionIds: [],
    childIds: [],
  }),
  ...extra,
})

const fixedOf = (p: Principal) => (Object.keys(FIXED_ACTIONS) as FixedAction[]).filter((a) => can(p, a))

describe('the sales executive role and the admissions permissions', () => {
  it('is a school role with scope self, ranked just before the warden and parent, and an app role', () => {
    expect(SCHOOL_ROLES).toContain('sales_executive')
    expect(DEFAULT_SCOPE.sales_executive).toBe('self')
    expect(ROLE_PRIORITY.at(-3)).toBe('sales_executive')
    expect(ROLE_PRIORITY.at(-1)).toBe('parent')
    expect(appLandingRole(['sales_executive'])).toBe('sales_executive')
    expect(appLandingRole(['counsellor'])).toBeNull()
    expect(appLandingRole(['front_office', 'admin', 'accountant'])).toBeNull()
    expect(appLandingRole(['sales_executive', 'teacher'])).toBe('teacher')
    expect(appRolesOf(['parent', 'sales_executive'])).toEqual(['sales_executive', 'parent'])
  })

  it('has admissions.field.visit and nothing from the console: no module, only the self-service actions', () => {
    const se = principal('sales_executive')
    expect(se.modules).toEqual({})
    expect(can(se, 'admissions.field.visit')).toBe(true)
    expect(fixedOf(se).sort()).toEqual(
      [
        'admissions.field.visit',
        'attendance.checkin',
        'hr.claims.submit',
        'hr.leave.apply',
        'payroll.payslips.own',
        'support.tickets.raise',
      ].sort(),
    )
    // Its own record only.
    expect(can(se, 'admissions.field.visit', { staffId: 's1' })).toBe(true)
    expect(can(se, 'admissions.field.visit', { staffId: 's2' })).toBe(false)
    for (const m of MODULE_KEYS) expect(menuGrantable(m, 'sales_executive'), m).toBe(false)
    for (const m of MODULE_KEYS)
      expect(hasMenu(m, 'sales_executive', { [m]: { sales_executive: true } }), m).toBe(false)
  })

  it('the "Admissions visits" switch gives any staff member field visits, never a parent', () => {
    expect(can(principal('teacher'), 'admissions.field.visit')).toBe(false)
    const switched = principal('teacher', { admissionsField: true })
    expect(can(switched, 'admissions.field.visit')).toBe(true)
    expect(can(switched, 'admissions.field.visit', { staffId: 's1' })).toBe(true)
    expect(can(switched, 'admissions.field.visit', { staffId: 's2' })).toBe(false)
    expect(can(principal('staff', { admissionsField: true }), 'admissions.field.visit')).toBe(true)
    expect(can(principal('principal', { admissionsField: true }), 'admissions.field.visit')).toBe(true)
    expect(can(principal('parent', { admissionsField: true }), 'admissions.field.visit')).toBe(false)
    expect(can(principal('teacher', { admissionsField: true, staffId: null }), 'admissions.field.visit')).toBe(false)
    expect(holdsFixedAction(switched, 'admissions.leads.work')).toBe(false)
  })

  it('who works, assigns and sees leads; front office never sees visits', () => {
    const roles = (a: FixedAction) => SCHOOL_ROLES.filter((r) => can(principal(r), a)).sort()
    const office = ['admin', 'counsellor', 'front_office', 'principal']
    expect(roles('admissions.leads.work')).toEqual(office)
    expect(roles('admissions.leads.assign')).toEqual(office)
    expect(roles('admissions.leads.view_all')).toEqual(office)
    expect(roles('admissions.visits.view')).toEqual(['admin', 'counsellor', 'principal'])
    expect(roles('admissions.scoreboard.view')).toEqual(['admin', 'counsellor', 'principal'])
    expect(can(principal('front_office'), 'admissions.visits.view')).toBe(false)
    expect(roles('admissions.field.visit')).toEqual(['sales_executive'])
    expect(roles('admissions.field.manage')).toEqual(['admin'])
  })

  it("the office's admissions actions follow the school's Admissions view in the table", () => {
    const off = principal('counsellor', { modules: { stu: ['view'] } })
    expect(can(off, 'admissions.leads.work')).toBe(false)
    expect(can(off, 'admissions.visits.view')).toBe(false)
    // Front office has no column: its fixed grant stands.
    expect(can(principal('front_office', { modules: {} }), 'admissions.leads.work')).toBe(true)
  })
})

describe('the Admissions module (Phase 4)', () => {
  it('is no longer a v1.1 module: a real school may switch it on', () => {
    expect(V1_1_MODULES).not.toContain('adm')
    expect(moduleAvailable('adm', false)).toBe(true)
    expect(refusedModules({ adm: true }, false)).toEqual([])
  })

  it("is off by default in a real school, on once its admin switches it on; the demo school's is on", () => {
    expect(effectiveModules({}, false).adm).toBe(false)
    expect(effectiveModules({ adm: true }, false).adm).toBe(true)
    expect(effectiveModules({}, true).adm).toBe(true)
    expect(effectiveModules({ adm: false }, true).adm).toBe(false)
  })
})
