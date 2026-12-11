import { describe, expect, it } from 'vitest'
import {
  CLASS_TEMPLATES,
  GRADING_SCHEMES,
  INDIAN_STATES,
  gradeFor,
  holidaysFor,
  subjectsFor,
} from '../onboarding-catalog'
import { DEFAULT_MESSAGE_TEMPLATES } from '../message-templates'
import {
  DEFAULT_NUMBER_FORMATS,
  RESERVED_SUBDOMAINS,
  buildOnboardingSeed,
  formatSeriesNumber,
  gstinProblem,
  numberFormatProblem,
  rupeesToPaise,
  subdomainProblem,
  suggestSubdomain,
} from '../onboarding'
import { cbseGrade } from '../grades'

describe('subdomains', () => {
  it('accepts lowercase letters, digits and inner hyphens, 3 to 40 characters', () => {
    expect(subdomainProblem('pilot-one')).toBeNull()
    expect(subdomainProblem('abc')).toBeNull()
    expect(subdomainProblem('school42')).toBeNull()
  })

  it.each([
    ['', 'Enter a subdomain.'],
    ['ab', 'Use at least 3 characters.'],
    ['a'.repeat(41), 'Use at most 40 characters.'],
    ['Pilot', 'Use lowercase letters, digits and hyphens only.'],
    ['pilot_one', 'Use lowercase letters, digits and hyphens only.'],
    ['-pilot', 'Start and end with a letter or digit.'],
    ['pilot-', 'Start and end with a letter or digit.'],
    ['pilot--one', 'Don’t use two hyphens in a row.'],
  ])('refuses %j: %s', (value, message) => {
    expect(subdomainProblem(value)).toBe(message)
  })

  it('refuses reserved words, including every word the database refuses', () => {
    for (const word of ['www', 'api', 'app', 'admin', 'platform', 'static', 'assets', 'mail', 'staging']) {
      expect(RESERVED_SUBDOMAINS).toContain(word)
      expect(subdomainProblem(word)).toBe('That name is reserved. Choose another.')
    }
    expect(subdomainProblem('support')).toBe('That name is reserved. Choose another.')
  })

  it('suggests a subdomain from the school name', () => {
    expect(suggestSubdomain('Pilot School One')).toBe('pilot-school-one')
    expect(suggestSubdomain('  St. Mary’s Convent (ICSE), Mysuru ')).toBe('st-marys-convent-icse-mysuru')
    expect(suggestSubdomain('A')).toBe('')
    expect(subdomainProblem(suggestSubdomain('Sri Vidya Mandir High School, Bengaluru'))).toBeNull()
  })
})

describe('GSTIN', () => {
  it('accepts a valid GSTIN (format and check digit)', () => {
    expect(gstinProblem('29AAGCB7383J1Z4')).toBeNull()
    expect(gstinProblem('27AAPFU0939F1ZV')).toBeNull()
  })

  it('refuses a wrong format, a wrong check digit and an unknown state code', () => {
    expect(gstinProblem('29AAGCB7383J1Z')).toBe('A GSTIN has 15 characters, like 29ABCDE1234F1Z5.')
    expect(gstinProblem('29aagcb7383j1z4')).toBeNull() // case doesn't matter
    expect(gstinProblem('29AAGCB7383J1Z5')).toBe('That GSTIN’s check digit is wrong. Check it for a typo.')
    expect(gstinProblem('99AAGCB7383J1Z4')).toBe('That GSTIN doesn’t start with an Indian state code.')
  })

  it('must be registered in the school’s state when one is given', () => {
    expect(gstinProblem('29AAGCB7383J1Z4', 'Karnataka')).toBeNull()
    expect(gstinProblem('27AAPFU0939F1ZV', 'Karnataka')).toBe(
      'That GSTIN is registered in Maharashtra (27), not Karnataka (29).',
    )
  })
})

describe('money', () => {
  it('turns rupees typed by a person into integer paise', () => {
    expect(rupeesToPaise(10_000)).toBe(1_000_000)
    expect(rupeesToPaise(9_999.5)).toBe(999_950)
    expect(rupeesToPaise(0.1 + 0.2)).toBe(30)
  })
})

describe('number series', () => {
  it('formats a number from its pattern', () => {
    expect(formatSeriesNumber(DEFAULT_NUMBER_FORMATS.receipt, '2026-27', 1)).toBe('AY26-0001')
    expect(formatSeriesNumber(DEFAULT_NUMBER_FORMATS.tc, '2026-27', 12)).toBe('TC/2026-27/012')
    expect(formatSeriesNumber(DEFAULT_NUMBER_FORMATS.invoice, '2026-27', 7)).toBe('INV/2026-27/0007')
    expect(formatSeriesNumber('R{YYYY}{SEQ2}', '2026-27', 123)).toBe('R2026123')
  })

  it('needs exactly one sequence token, known tokens only and safe characters', () => {
    expect(numberFormatProblem('AY{YY}-{SEQ4}')).toBeNull()
    expect(numberFormatProblem('AY{YY}')).toBe('Include the running number: {SEQ4} (or {SEQ1} to {SEQ8}).')
    expect(numberFormatProblem('{SEQ4}-{SEQ4}')).toBe('Use the running number only once.')
    expect(numberFormatProblem('AY{MONTH}-{SEQ4}')).toBe('Unknown part {MONTH}. Use {YY}, {YYYY}, {FY} or {SEQ4}.')
    expect(numberFormatProblem('AY {SEQ4}')).toBe('Use capital letters, digits, / - and the parts in braces only.')
    expect(numberFormatProblem(`${'A'.repeat(30)}{SEQ4}`)).toBe('Keep it to 30 characters or fewer.')
  })
})

describe('the catalogue', () => {
  it('class templates: names in order and sections per class', () => {
    const t = CLASS_TEMPLATES.find((x) => x.id === 'nursery-10-2')!
    expect(t.classes).toEqual(['Nursery', 'LKG', 'UKG', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
    expect(t.sections).toEqual(['A', 'B'])
    const senior = CLASS_TEMPLATES.find((x) => x.id === '1-12-3')!
    expect(senior.classes).toHaveLength(12)
    expect(senior.sections).toEqual(['A', 'B', 'C'])
  })

  it('subjects follow the board, the state and the classes taught', () => {
    const cbseKa = subjectsFor('cbse', 'Karnataka', ['1', '10'])
    expect(cbseKa.map((s) => s.code)).toEqual(['ENG', 'HIN', 'KAN', 'MAT', 'SCI', 'SST', 'EVS', 'CS', 'PE', 'ART'])
    expect(cbseKa.find((s) => s.code === 'MAT')).toMatchObject({ name: 'Mathematics', shortName: 'Maths' })
    // Hindi is already there, so a Hindi-speaking state adds no regional language.
    expect(subjectsFor('cbse', 'Uttar Pradesh', ['5']).map((s) => s.code)).not.toContain('KAN')
    const icse = subjectsFor('icse', 'Karnataka', ['9'])
    expect(icse.map((s) => s.code)).toEqual(expect.arrayContaining(['PHY', 'CHE', 'BIO', 'HCG', 'GEO', 'CA']))
    const state = subjectsFor('state', 'Tamil Nadu', ['6'])
    expect(state[0]).toMatchObject({ code: 'TAM', name: 'Tamil' })
    // Classes 11 and 12 add the senior subjects.
    expect(subjectsFor('cbse', 'Karnataka', ['12']).map((s) => s.code)).toEqual(
      expect.arrayContaining(['PHY', 'CHE', 'BIO', 'ACC', 'BST', 'ECO']),
    )
    for (const board of ['cbse', 'icse', 'state'] as const) {
      for (const st of INDIAN_STATES) {
        const list = subjectsFor(board, st.name, ['1', '12'])
        expect(new Set(list.map((s) => s.code)).size).toBe(list.length)
        for (const s of list) expect(s.code).toMatch(/^[A-Z0-9_-]{1,12}$/)
      }
    }
  })

  it('grading schemes: CBSE matches the app’s cbseGrade; every scheme covers 0–100', () => {
    for (let pct = 0; pct <= 100; pct++) expect(gradeFor('cbse', pct)).toBe(cbseGrade(pct))
    expect(gradeFor('state', 92)).toBe('A+')
    expect(gradeFor('state', 34)).toBe('D')
    expect(gradeFor('icse', 76)).toBe('B')
    for (const scheme of Object.values(GRADING_SCHEMES)) {
      const mins = scheme.bands.map((b) => b.minPct)
      expect(mins).toEqual([...mins].sort((a, b) => b - a))
      expect(mins.at(-1)).toBe(0)
    }
  })

  it('holidays: Karnataka’s full list, other states the national days plus their own', () => {
    const ka = holidaysFor('Karnataka', '2026-27')
    expect(ka).toHaveLength(11)
    expect(ka).toContainEqual({ date: '2026-11-01', name: 'Kannada Rajyotsava', kind: 'state' })
    const mh = holidaysFor('Maharashtra', '2026-27')
    expect(mh.map((h) => h.name)).toEqual([
      'Ambedkar Jayanti',
      'Maharashtra Day',
      'Independence Day',
      'Gandhi Jayanti',
      'Christmas',
      'Republic Day',
    ])
    const goa = holidaysFor('Goa', '2026-27')
    expect(goa).toHaveLength(5)
    for (const h of [...ka, ...goa]) {
      expect(h.date >= '2026-04-01' && h.date <= '2027-03-31').toBe(true)
    }
    expect(holidaysFor('Karnataka', '2027-28')).toEqual([])
  })

  it('message templates: six, each in English, Hindi, Kannada and Telugu, variables used in every language', () => {
    expect(DEFAULT_MESSAGE_TEMPLATES).toHaveLength(6)
    for (const t of DEFAULT_MESSAGE_TEMPLATES) {
      for (const lang of ['en', 'hi', 'kn', 'te'] as const) {
        const body = t.bodies[lang]
        expect(body.length).toBeGreaterThan(10)
        const used = [...body.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1])
        for (const v of used) expect(t.variables).toContain(v)
      }
    }
  })
})

describe('buildOnboardingSeed', () => {
  const seed = buildOnboardingSeed({
    board: 'cbse',
    state: 'Karnataka',
    classTemplate: 'nursery-10-2',
    yearLabel: '2026-27',
    ids: (() => {
      let n = 0
      return () => `00000000-0000-7000-8000-${String(++n).padStart(12, '0')}`
    })(),
  })

  it('the 2026-27 year, April to March', () => {
    expect(seed.academicYear).toMatchObject({ label: '2026-27', startsOn: '2026-04-01', endsOn: '2027-03-31' })
  })

  it('every class of the template with its sections, in the year', () => {
    expect(seed.classes).toHaveLength(13)
    expect(seed.sections).toHaveLength(26)
    expect(seed.classes[0]).toMatchObject({ name: 'Nursery', sortOrder: 1 })
    const ten = seed.classes.find((c) => c.name === '10')!
    expect(seed.sections.filter((s) => s.classId === ten.id).map((s) => s.name)).toEqual(['A', 'B'])
  })

  it('subjects, holidays, templates and number series', () => {
    expect(seed.subjects.map((s) => s.code)).toContain('KAN')
    expect(seed.holidays).toHaveLength(11)
    expect(seed.templates).toHaveLength(6)
    expect(seed.numberSeries.map((n) => n.kind)).toEqual(['receipt', 'tc', 'invoice'])
    expect(seed.numberSeries.every((n) => n.financialYear === '2026-27' && n.nextValue === 1)).toBe(true)
    expect(
      new Set([seed.academicYear.id, ...seed.classes.map((c) => c.id), ...seed.sections.map((s) => s.id)]).size,
    ).toBe(1 + 13 + 26)
  })
})
