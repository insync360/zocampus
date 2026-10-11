// The statutory files' layouts (Prompt 30; shared/statutory.ts, src/payroll/tally.ts): each file built from fixed rows
// and compared, byte for byte, with its golden file (fixtures/statutory). The ECR is also checked against the file
// structure and the rule it was made under (validateEcr), and each way of breaking it is shown to be caught.
//
// The golden files were written once from these rows and read line by line before they were committed. To write them
// again after a deliberate layout change: UPDATE_GOLDEN=1 npx vitest run server/src/__tests__/statutory-files.test.ts
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  addRegisterRow,
  ecrArrearLine,
  ecrLine,
  ecrName,
  esiFooter,
  esiHeader,
  esiRow,
  financialYearMonths,
  financialYearOf,
  form16Footer,
  form16Header,
  form16Row,
  isFinancialYear,
  payrollJournalEntries,
  ptFooter,
  ptHeader,
  ptRow,
  quarterOf,
  registerFooter,
  registerHeader,
  registerRow,
  statutoryFileName,
  tdsFooter,
  tdsHeader,
  tdsRow,
  validateEcr,
  validateEcrArrear,
  wholeRupees,
  zeroRegisterTotals,
  type EcrRow,
  type PayrollJournal,
  type RegisterRow,
} from '@shared/statutory'
import type { EpfRule } from '@shared/statutory-rules'
import { payrollTallyXml } from '../payroll/tally'

const rs = (rupees: number) => Math.round(rupees * 100)

function golden(name: string, actual: string): void {
  const path = fileURLToPath(new URL(`./fixtures/statutory/${name}`, import.meta.url))
  if (process.env.UPDATE_GOLDEN === '1') writeFileSync(path, actual, 'utf8')
  expect(actual).toBe(readFileSync(path, 'utf8'))
}

const EPF: EpfRule = {
  enabled: true,
  employeeBp: 1200,
  employerBp: 1200,
  epsBp: 833,
  wageCeilingPaise: rs(15_000),
  wageCodes: ['basic'],
  rounding: 'nearest_rupee',
  dueDay: 15,
}

const member = (over: Partial<EcrRow> = {}): EcrRow => ({
  uan: '100123456789',
  name: 'Priya Sharma',
  grossWagesPaise: rs(79_600),
  epfWagesPaise: rs(15_000),
  epsWagesPaise: rs(15_000),
  edliWagesPaise: rs(15_000),
  epfContributionPaise: rs(1_800),
  epsContributionPaise: rs(1_250),
  differencePaise: rs(550),
  ncpDays: 0,
  ...over,
})

const ECR_ROWS: EcrRow[] = [
  member(),
  // A part month below the ceiling: ₹8,000 of PF wages, two days of loss of pay.
  member({
    uan: '100123456790',
    name: "Kiran  Kumar-D'Souza Jr.",
    grossWagesPaise: rs(12_853.4),
    epfWagesPaise: rs(8_000),
    epsWagesPaise: rs(8_000),
    edliWagesPaise: rs(8_000),
    epfContributionPaise: rs(960),
    epsContributionPaise: rs(666),
    differencePaise: rs(294),
    ncpDays: 2,
  }),
  // A member with no pay in the month is still listed, with nothing.
  member({
    uan: '100123456791',
    name: 'Mary Thomas',
    grossWagesPaise: 0,
    epfWagesPaise: 0,
    epsWagesPaise: 0,
    edliWagesPaise: 0,
    epfContributionPaise: 0,
    epsContributionPaise: 0,
    differencePaise: 0,
    ncpDays: 30,
  }),
]

describe('EPF ECR text file', () => {
  const text = ECR_ROWS.map(ecrLine).join('')

  it('is the golden file, and passes the format check', () => {
    golden('epf-ecr.txt', text)
    expect(validateEcr(text, EPF)).toEqual([])
    // Eleven fields a line, "#~#" between them, whole rupees, CRLF, no header.
    expect(text.split('\r\n')[0]).toBe(
      '100123456789#~#Priya Sharma#~#79600#~#15000#~#15000#~#15000#~#1800#~#1250#~#550#~#0#~#0',
    )
  })

  it('a name is carried as letters, spaces and full stops', () => {
    expect(ecrName("Kiran  Kumar-D'Souza Jr.")).toBe('Kiran Kumar D Souza Jr.')
    expect(ecrName('  ')).toBe('')
    expect(ecrName('१२३')).toBe('')
    expect(ecrName('A'.repeat(100))).toHaveLength(85)
  })

  it('an amount that is not whole rupees is refused, never rounded on the way out', () => {
    expect(() => ecrLine(member({ epfContributionPaise: rs(1_800) + 50 }))).toThrow(RangeError)
    expect(() => wholeRupees(-100)).toThrow(RangeError)
    expect(wholeRupees(0)).toBe('0')
  })

  it('the check catches each way a file can be wrong', () => {
    const line = (over: Partial<EcrRow>) => ecrLine(member(over))
    const problems = (t: string) => validateEcr(t, EPF)
    expect(problems('')).toEqual(['The file is empty.'])
    expect(problems(line({}).trimEnd())).toContain('The last line does not end with a line break.')
    expect(problems(`UAN#~#NAME\r\n${line({})}`)[0]).toMatch(/Line 1: 2 fields, not 11/)
    expect(problems(`${line({})}\r\n`)).toContain('Line 2: blank.')
    expect(problems(line({ uan: '12345' }))).toContain('Line 1: the UAN is not twelve digits.')
    expect(problems(line({}) + line({}))).toContain('Line 2: the UAN appears more than once.')
    expect(problems(line({}).replace('Priya Sharma', 'Priya_Sharma'))).toContain(
      'Line 1: the member name is not usable.',
    )
    expect(problems(line({}).replace('#~#1800#~#', '#~#1800.50#~#'))).toContain(
      'Line 1: an amount is not a whole number.',
    )
    expect(
      problems(line({ epsWagesPaise: rs(15_001), epfWagesPaise: rs(15_001), epfContributionPaise: rs(1_800) })),
    ).toContain('Line 1: EPS wages are above the wage ceiling.')
    expect(problems(line({ epfWagesPaise: rs(14_000) }))).toContain(
      'Line 1: EPS or EDLI wages are above the EPF wages.',
    )
    expect(problems(line({ epfContributionPaise: rs(1_799) }))).toContain(
      'Line 1: the EPF contribution is not the rate of the EPF wages.',
    )
    expect(problems(line({ epsContributionPaise: rs(1_249) }))).toContain(
      'Line 1: the EPS contribution is not the rate of the EPS wages.',
    )
    expect(problems(line({ differencePaise: rs(551) }))).toContain(
      "Line 1: the difference is not the employer's share less the EPS contribution.",
    )
    expect(problems(line({ ncpDays: 32 }))).toContain('Line 1: NCP days are above 31.')
    expect(problems(line({ grossWagesPaise: rs(10_000) }))).toContain('Line 1: EPF wages are above the gross wages.')
    // A rule with no pension share can't vouch for a file.
    expect(validateEcr(line({}), { ...EPF, epsBp: null })[0]).toMatch(/pension/)
    // Under another rule the same file is wrong: the check reads the rule, it holds no rate of its own.
    expect(validateEcr(line({}), { ...EPF, employeeBp: 1000 })).toContain(
      'Line 1: the EPF contribution is not the rate of the EPF wages.',
    )
  })

  it('arrears are their own file: eight fields (wages added, EE share, ER share, pension share), never the monthly layout', () => {
    const arrear = ecrArrearLine(
      member({
        epfWagesPaise: rs(500),
        epsWagesPaise: rs(500),
        edliWagesPaise: rs(500),
        epfContributionPaise: rs(60),
        epsContributionPaise: rs(42),
        differencePaise: rs(18),
      }),
    )
    golden('epf-arrear-ecr.txt', arrear)
    // UAN, name, arrear EPF / EPS / EDLI wages, EE share, ER share (provident fund), pension share.
    expect(arrear).toBe('100123456789#~#Priya Sharma#~#500#~#500#~#500#~#60#~#18#~#42\r\n')
    expect(validateEcrArrear(arrear, EPF)).toEqual([])
    // Each share is at most the rate of the wages added; a monthly line is not an arrear line, and the other way round.
    expect(validateEcrArrear(arrear.replace('#~#60#~#', '#~#62#~#'), EPF)).toContain(
      'Line 1: the EE share is more than the rate of the wages.',
    )
    // The pension share may carry one rupee an earlier return of the month left behind; two is wrong.
    expect(validateEcrArrear(arrear.replace('#~#18#~#42', '#~#17#~#43'), EPF)).toEqual([])
    expect(validateEcrArrear(arrear.replace('#~#18#~#42', '#~#16#~#44'), EPF)).toContain(
      'Line 1: the EPS share is more than the rate of the wages.',
    )
    expect(validateEcrArrear(arrear.replace('#~#18#~#42', '#~#20#~#42'), EPF)).toContain(
      "Line 1: the employer's shares are more than the rate of the wages.",
    )
    expect(
      validateEcrArrear(arrear.replace('#~#500#~#500#~#500#~#60#~#18#~#42', '#~#0#~#0#~#0#~#0#~#0#~#0'), EPF),
    ).toContain('Line 1: the line adds nothing.')
    expect(validateEcrArrear(ecrLine(member()), EPF)[0]).toMatch(/Line 1: 11 fields, not 8/)
    expect(validateEcr(arrear, EPF)[0]).toMatch(/Line 1: 8 fields, not 11/)
  })

  it('a name keeps its letters when an accent is dropped', () => {
    expect(ecrName('Renée D’Souza')).toBe('Renee D Souza')
  })
})

describe('ESI contribution file', () => {
  it('is the golden file: ESIC’s six columns, then the two contributions; who is left out is listed after the total', () => {
    const rows = [
      {
        ipNumber: '5112345678',
        name: 'Lakshmi Devi',
        daysPaid: 30,
        wagesPaise: rs(19_600),
        employeePaise: rs(147),
        employerPaise: rs(637),
        lastWorkingDay: null,
      },
      {
        ipNumber: '5112345679',
        name: '=cmd|Raju',
        daysPaid: 15,
        wagesPaise: rs(9_800),
        employeePaise: rs(74),
        employerPaise: rs(319),
        lastWorkingDay: '2026-09-18',
      },
      {
        ipNumber: '5112345680',
        name: 'Anil Rao',
        daysPaid: 0,
        wagesPaise: 0,
        employeePaise: 0,
        employerPaise: 0,
        lastWorkingDay: null,
      },
    ]
    const text =
      esiHeader() +
      rows.map(esiRow).join('') +
      esiFooter({ rows: 3, wagesPaise: rs(29_400), employeePaise: rs(221), employerPaise: rs(956) }, [
        {
          employeeId: 'APS-E-041',
          name: 'Sunita Bai',
          reason: 'No ESI IP number on file',
          wagesPaise: rs(18_000),
          employeePaise: rs(135),
          employerPaise: rs(585),
        },
        {
          employeeId: 'APS-E-012',
          name: 'Lakshmi Devi',
          reason: 'Arrears for August 2026',
          wagesPaise: rs(653),
          employeePaise: rs(5),
          employerPaise: rs(22),
        },
      ])
    golden('esi-contributions.csv', text)
    // A name a spreadsheet would run as a formula is kept as text; a month with no paid day leaves the reason empty.
    expect(text).toContain("5112345679,'=cmd|Raju,15,9800,0,18/09/2026,74.00,319.00\r\n")
    expect(text).toContain('5112345680,Anil Rao,0,0,,,0.00,0.00\r\n')
  })
})

describe('professional tax statement', () => {
  it('is the golden file: each person, then the count and tax by slab', () => {
    const text =
      ptHeader({ name: 'Aarambh Public School', month: '2026-09', state: 'Karnataka', registration: 'PTR-DEMO-0001' }) +
      [
        { employeeId: 'APS-E-001', name: 'Priya Sharma', grossPaise: rs(79_600), ptPaise: rs(200), forMonth: null },
        { employeeId: 'APS-E-002', name: 'Kiran Kumar', grossPaise: rs(800), ptPaise: rs(200), forMonth: '2026-08' },
      ]
        .map((r, i) => ptRow(r, i + 1))
        .join('') +
      ptFooter({ rows: 2, ptPaise: rs(400) }, [
        { fromPaise: 0, amountPaise: 0, members: 4, totalPaise: 0 },
        { fromPaise: rs(25_000), amountPaise: rs(200), members: 1, totalPaise: rs(200) },
      ])
    golden('professional-tax.csv', text)
    expect(ptHeader({ name: 'S', month: '2026-09', state: null, registration: null })).toContain(
      'Registration,Not on file',
    )
  })
})

describe('TDS files', () => {
  const rows = [
    {
      pan: 'AAAPZ1234A',
      employeeId: 'APS-E-001',
      name: 'Priya Sharma',
      month: '2026-09',
      paidOn: '2026-09-30',
      grossPaise: rs(79_600),
      tdsPaise: rs(2_000),
    },
    {
      pan: '',
      employeeId: 'APS-E-007',
      name: 'Joseph Mathew',
      month: '2026-09',
      paidOn: '2026-09-30',
      grossPaise: rs(72_100),
      tdsPaise: rs(1_200),
    },
  ]

  it('a month is the golden file; a person without a PAN is still in it, and says so', () => {
    const text =
      tdsHeader({
        name: 'Aarambh Public School',
        month: '2026-09',
        tan: 'BLRA12345B',
        title: 'TDS on salaries (challan data)',
        period: 'September 2026',
      }) +
      rows.map((r, i) => tdsRow(r, i + 1)).join('') +
      tdsFooter({ rows: 2, grossPaise: rs(151_700), tdsPaise: rs(3_200) })
    golden('tds-month.csv', text)
    expect(text).toContain('2,PAN not on file,APS-E-007,Joseph Mathew,September 2026,30/09/2026,72100.00,1200.00\r\n')
  })

  it('Form 16 data is the golden file', () => {
    const text =
      form16Header({
        name: 'Aarambh Public School',
        fy: '2026-27',
        tan: null,
        monthsCovered: ['2026-07', '2026-08', '2026-09'],
      }) +
      form16Row(
        {
          pan: 'AAAPZ1234A',
          employeeId: 'APS-E-001',
          name: 'Priya Sharma',
          from: '2026-07',
          to: '2026-09',
          months: 3,
          grossPaise: rs(238_800),
          pfEmployeePaise: rs(5_400),
          ptPaise: rs(600),
          quarterGrossPaise: [0, rs(238_800), 0, 0],
          quarterTdsPaise: [0, rs(6_000), 0, 0],
          tdsPaise: rs(6_000),
        },
        1,
      ) +
      // Someone with no PAN stays in the file, marked.
      form16Row(
        {
          pan: '',
          employeeId: 'APS-E-007',
          name: 'Joseph Mathew',
          from: '2026-07',
          to: '2026-09',
          months: 3,
          grossPaise: rs(216_300),
          pfEmployeePaise: rs(5_400),
          ptPaise: rs(600),
          quarterGrossPaise: [0, rs(216_300), 0, 0],
          quarterTdsPaise: [0, rs(3_600), 0, 0],
          tdsPaise: rs(3_600),
        },
        2,
      ) +
      // It ends with a totals row, like the TDS and register files.
      form16Footer({
        rows: 2,
        grossPaise: rs(455_100),
        pfEmployeePaise: rs(10_800),
        ptPaise: rs(1_200),
        quarterGrossPaise: [0, rs(455_100), 0, 0],
        quarterTdsPaise: [0, rs(9_600), 0, 0],
        tdsPaise: rs(9_600),
      })
    golden('form-16-data.csv', text)
    expect(text).toContain(
      'Total of 2 people,,,,,,,455100.00,10800.00,1200.00,0.00,455100.00,0.00,0.00,0.00,9600.00,0.00,0.00,9600.00\r\n',
    )
    expect(text).toContain('2,PAN not on file,APS-E-007,Joseph Mathew,')
  })

  it('financial years and quarters run April to March', () => {
    expect(financialYearOf('2026-09')).toBe('2026-27')
    expect(financialYearOf('2027-03')).toBe('2026-27')
    expect(financialYearOf('2027-04')).toBe('2027-28')
    expect(financialYearOf('2099-12')).toBe('2099-00')
    expect(financialYearMonths('2026-27')).toEqual([
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
      '2027-03',
    ])
    expect(isFinancialYear('2026-27')).toBe(true)
    expect(isFinancialYear('2026-28')).toBe(false)
    expect(isFinancialYear('2026')).toBe(false)
    expect(['2026-04', '2026-06', '2026-07', '2026-12', '2027-01', '2027-03'].map(quarterOf)).toEqual([
      1, 1, 2, 3, 4, 4,
    ])
  })
})

describe('payroll register with statutory columns', () => {
  it('is the golden file, and its totals row is the sum of its rows', () => {
    const row = (over: Partial<RegisterRow>): RegisterRow => ({
      employeeId: 'APS-E-001',
      name: 'Priya Sharma',
      designation: 'Maths teacher',
      daysPaid: 30,
      lopDays: 0,
      basicPaise: rs(52_000),
      allowancesPaise: rs(27_600),
      reimbursementsPaise: 0,
      grossPaise: rs(79_600),
      pfPaise: rs(1_800),
      esiPaise: 0,
      ptPaise: rs(200),
      tdsPaise: rs(2_000),
      otherPaise: 0,
      deductionsPaise: rs(4_000),
      netPaise: rs(75_600),
      pfWagesPaise: rs(15_000),
      employerEpsPaise: rs(1_250),
      employerEpfPaise: rs(550),
      esiWagesPaise: 0,
      employerEsiPaise: 0,
      ...over,
    })
    const rows = [
      row({}),
      row({
        employeeId: 'APS-E-031',
        name: 'Lakshmi Devi',
        designation: null,
        daysPaid: 28.5,
        lopDays: 1.5,
        basicPaise: rs(11_400),
        allowancesPaise: rs(7_220),
        grossPaise: rs(18_620),
        pfPaise: rs(1_368),
        esiPaise: rs(140),
        ptPaise: 0,
        tdsPaise: 0,
        deductionsPaise: rs(1_508),
        netPaise: rs(17_112),
        pfWagesPaise: rs(11_400),
        employerEpsPaise: rs(950),
        employerEpfPaise: rs(418),
        esiWagesPaise: rs(18_620),
        employerEsiPaise: rs(606),
      }),
    ]
    const totals = rows.reduce(addRegisterRow, zeroRegisterTotals())
    expect(totals.netPaise).toBe(rs(92_712))
    golden(
      'payroll-register.csv',
      registerHeader({ name: 'Aarambh Public School', month: '2026-09' }) +
        rows.map((r, i) => registerRow(r, i + 1)).join('') +
        registerFooter(rows.length, totals),
    )
  })
})

describe('payroll journal for Tally', () => {
  const journal: PayrollJournal = {
    salariesPaise: rs(2_150_000),
    reimbursementsPaise: rs(4_500),
    employerPfPaise: rs(64_800),
    employerEsiPaise: rs(637),
    pfEmployeePaise: rs(64_800),
    esiEmployeePaise: rs(147),
    ptPaise: rs(7_200),
    tdsPaise: rs(25_700),
    otherDeductionsPaise: rs(2_000),
    netPaise: rs(2_054_653),
  }

  it('is the golden file: one Journal voucher that balances, employer contributions apart from deductions', () => {
    const xml = payrollTallyXml({
      id: '019d4657-0000-7000-8000-00000000abcd',
      month: '2026-09',
      payDate: '2026-09-30',
      company: 'Aarambh Public School & <Trust>',
      headcount: 36,
      journal,
    })
    golden('tally-payroll.xml', xml)
    const amounts = [...xml.matchAll(/<AMOUNT>(-?\d+\.\d\d)<\/AMOUNT>/g)].map((m) => Math.round(Number(m[1]) * 100))
    expect(amounts.reduce((sum, a) => sum + a, 0)).toBe(0)
    expect(xml).toContain('<SVCURRENTCOMPANY>Aarambh Public School &amp; &lt;Trust&gt;</SVCURRENTCOMPANY>')
    expect(xml).toContain('VCHTYPE="Journal"')
    expect(xml).toContain('<DATE>20260930</DATE>')
    // PF payable carries both shares; the employer's share is its own expense.
    expect(xml).toMatch(
      /<LEDGERNAME>PF Payable<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>129600\.00<\/AMOUNT>/,
    )
    expect(xml).toMatch(
      /<LEDGERNAME>Employer PF Contribution<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>-64800\.00<\/AMOUNT>/,
    )
  })

  it('a journal that does not balance is never written; entries of nothing are left out', () => {
    expect(() => payrollJournalEntries({ ...journal, netPaise: journal.netPaise + 1 })).toThrow(/balance/)
    expect(() => payrollJournalEntries({ ...journal, ptPaise: -1 })).toThrow(RangeError)
    const plain = payrollJournalEntries({
      ...journal,
      reimbursementsPaise: 0,
      employerEsiPaise: 0,
      esiEmployeePaise: 0,
      netPaise: journal.netPaise - rs(4_500) + rs(147),
    })
    expect(plain.map((e) => e.ledger)).not.toContain('Staff Reimbursements')
    expect(plain.map((e) => e.ledger)).not.toContain('ESI Payable')
  })
})

describe('file names', () => {
  it('say what the file is, whose and for when', () => {
    expect(statutoryFileName('aarambh', { kind: 'epf_ecr' }, '2026-09')).toBe('epf-ecr-aarambh-2026-09.txt')
    expect(statutoryFileName('aarambh', { kind: 'epf_ecr', forMonth: '2026-08' }, '2026-09')).toBe(
      'epf-arrear-ecr-aarambh-2026-08-paid-2026-09.txt',
    )
    expect(statutoryFileName('aarambh', { kind: 'form24q', fy: '2026-27', quarter: 2 }, null)).toBe(
      'form-24q-data-aarambh-2026-27-q2.csv',
    )
    expect(statutoryFileName('aarambh', { kind: 'tally' }, '2026-09')).toBe('tally-payroll-aarambh-2026-09.xml')
    // One person's Form 16 data carries their employee id (never a PAN): it isn't named like the all-staff file.
    expect(statutoryFileName('aarambh', { kind: 'form16', fy: '2026-27' }, null)).toBe(
      'form-16-data-aarambh-2026-27.csv',
    )
    expect(statutoryFileName('aarambh', { kind: 'form16', fy: '2026-27' }, null, 'APS/T 014')).toBe(
      'form-16-data-aarambh-2026-27-APS-T-014.csv',
    )
  })
})
