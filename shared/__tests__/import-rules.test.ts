// The import rules (Prompt 10; PRD CORE-4): header matching, Indian date and phone normalisation, class/section
// matching, row validation and duplicate detection, for students and staff. Pure: the server runs the same functions
// in the dry run and again inside the commit's transaction.
import { describe, expect, it } from 'vitest'
import {
  checkMapping,
  csvCell,
  matchColumns,
  matchSection,
  normalizeHeader,
  parseGender,
  parseIndianDate,
  parseMobile,
  parseRupeesToPaise,
  reportCsv,
  validateStaffRows,
  validateStudentRows,
  type RawImportRow,
  type StaffImportContext,
  type StudentImportContext,
} from '../import-rules'
import { importTemplateCsv } from '../imports'

const TODAY = '2026-10-02'

describe('header matching', () => {
  it('normalises headers: case, punctuation, hints in brackets and required stars', () => {
    expect(normalizeHeader('Date of Birth (DD/MM/YYYY)*')).toBe('dateofbirth')
    expect(normalizeHeader("  Father's  Name ")).toBe('fathersname')
    expect(normalizeHeader('D.O.B')).toBe('dob')
    expect(normalizeHeader('Adm. No.')).toBe('admno')
  })

  it('matches common headers to fields, each column at most once, and lists the rest as ignored', () => {
    const headers = [
      'Student First Name',
      'Surname',
      'Std',
      'Div',
      'DOB',
      'Sex',
      'Parent Name',
      'Parent Mobile',
      'Adm No',
      'Caste',
    ]
    const { mapping, ignored } = matchColumns('students', headers)
    expect(mapping).toMatchObject({
      firstName: 0,
      lastName: 1,
      className: 2,
      sectionName: 3,
      dob: 4,
      gender: 5,
      guardianName: 6,
      guardianPhone: 7,
      admissionNo: 8,
    })
    expect(mapping.fatherName).toBeNull()
    expect(ignored).toEqual(['Caste'])
  })

  it('matches staff headers', () => {
    const { mapping } = matchColumns('staff', [
      'Emp Code',
      'Name',
      'Teaching / Non-teaching',
      'DOJ',
      'Basic Pay (₹)',
      'Mobile No',
    ])
    expect(mapping).toMatchObject({ employeeId: 0, name: 1, staffType: 2, joiningDate: 3, basicPay: 4, phone: 5 })
  })

  it('says which required fields are not matched, and refuses a column used twice', () => {
    const { mapping } = matchColumns('students', ['Name', 'DOB'])
    expect(checkMapping('students', mapping, 2)).toEqual([
      'Match a column to Class and section.',
      'Match a column to Gender.',
      'Match a column to A parent or guardian (name and mobile).',
    ])
    expect(checkMapping('students', { ...mapping, gender: 1 }, 2)).toContain(
      'Each column can be matched to one field only.',
    )
    expect(checkMapping('students', { ...mapping, gender: 7 }, 2)).toContain(
      'Gender is matched to a column the file does not have.',
    )
  })
})

describe('Indian dates', () => {
  it('reads day-first dates with any separator, ISO dates, month names and Excel serial numbers', () => {
    for (const raw of [
      '05/06/2012',
      '5/6/2012',
      '05-06-2012',
      '05.06.2012',
      '2012-06-05',
      '5 Jun 2012',
      '05-Jun-2012',
      '5 June, 2012',
      'June 5, 2012',
      '41065',
    ]) {
      expect(parseIndianDate(raw, TODAY), raw).toEqual({ ok: true, value: '2012-06-05' })
    }
  })

  it('reads two-digit years around today', () => {
    expect(parseIndianDate('05/06/12', TODAY)).toEqual({ ok: true, value: '2012-06-05' })
    expect(parseIndianDate('05/06/85', TODAY)).toEqual({ ok: true, value: '1985-06-05' })
  })

  it('refuses dates that do not exist, and explains month-first dates', () => {
    expect(parseIndianDate('31/02/2012', TODAY)).toEqual({ ok: false, message: '31/02/2012 is not a real date.' })
    expect(parseIndianDate('12/25/2012', TODAY)).toEqual({
      ok: false,
      message: '12/25/2012 looks month-first. Write dates day first: DD/MM/YYYY.',
    })
    expect(parseIndianDate('next week', TODAY).ok).toBe(false)
    expect(parseIndianDate('', TODAY).ok).toBe(false)
  })
})

describe('mobile numbers', () => {
  it('turns Indian formats into E.164', () => {
    for (const raw of [
      '9845022187',
      '98450 22187',
      '098450-22187',
      '+91 98450 22187',
      '91 9845022187',
      '(+91) 98450.22187',
    ]) {
      expect(parseMobile(raw), raw).toEqual({ ok: true, value: '+919845022187' })
    }
    expect(parseMobile('+44 7911 123456')).toEqual({ ok: true, value: '+447911123456' })
  })

  it('explains numbers Excel shortened and numbers that are too short', () => {
    expect(parseMobile('9.84502E+09')).toEqual({
      ok: false,
      message: 'Excel shortened this number (9.84502E+09). Format the column as text and type it again.',
    })
    expect(parseMobile('98450')).toEqual({ ok: false, message: '98450 is not a 10-digit mobile number.' })
    expect(parseMobile('5845022187').ok).toBe(false) // Indian mobiles start 6–9
  })
})

describe('gender, money', () => {
  it('reads gender words', () => {
    expect(parseGender('Boy')).toEqual({ ok: true, value: 'M' })
    expect(parseGender('female')).toEqual({ ok: true, value: 'F' })
    expect(parseGender('G')).toEqual({ ok: true, value: 'F' })
    expect(parseGender('Other')).toEqual({ ok: true, value: 'O' })
    expect(parseGender('x').ok).toBe(false)
  })

  it('reads rupees with symbols and Indian grouping into paise', () => {
    expect(parseRupeesToPaise('₹52,000')).toEqual({ ok: true, value: 5_200_000 })
    expect(parseRupeesToPaise('1,20,000.50')).toEqual({ ok: true, value: 12_000_050 })
    expect(parseRupeesToPaise('Rs. 30000')).toEqual({ ok: true, value: 3_000_000 })
    expect(parseRupeesToPaise('-5').ok).toBe(false)
    expect(parseRupeesToPaise('lots').ok).toBe(false)
  })
})

describe('class and section matching', () => {
  const sections = [
    { id: 's10a', className: '10', sectionName: 'A' },
    { id: 's10b', className: '10', sectionName: 'B' },
    { id: 'slkg', className: 'LKG', sectionName: 'A' },
  ]
  it('matches separate and combined forms, Roman numerals and "th"', () => {
    for (const [cls, sec] of [
      ['10', 'A'],
      ['X', 'a'],
      ['10th', 'A'],
      ['Class 10', 'Sec A'],
      ['Std 10', 'A'],
    ]) {
      expect(matchSection({ className: cls, sectionName: sec }, sections), `${cls} ${sec}`).toEqual({
        ok: true,
        value: sections[0],
      })
    }
    for (const combined of ['10-A', '10 A', '10A', 'X-A', 'Class 10 - A', '10th A', '10/A']) {
      expect(matchSection({ classSection: combined }, sections), combined).toEqual({ ok: true, value: sections[0] })
    }
    expect(matchSection({ classSection: 'lkg a' }, sections)).toEqual({ ok: true, value: sections[2] })
  })

  it("explains a section the school hasn't set up", () => {
    expect(matchSection({ className: '10', sectionName: 'D' }, sections)).toEqual({
      ok: false,
      message: 'Class 10-D is not set up for this year. Add the section, or correct the class.',
    })
    expect(matchSection({ classSection: 'Ten' }, sections).ok).toBe(false)
  })
})

const studentCtx = (): StudentImportContext => ({
  today: TODAY,
  sections: [
    { id: 's10a', className: '10', sectionName: 'A' },
    { id: 's9b', className: '9', sectionName: 'B' },
  ],
  students: [
    {
      id: 'stu-1',
      admissionNo: 'APS-2019-0001',
      firstName: 'Rahul',
      lastName: 'Sharma',
      dob: '2011-03-14',
      apaarId: '123412341234',
    },
  ],
  rolls: [{ sectionId: 's10a', rollNo: 12 }],
  guardians: [{ id: 'gdn-1', name: 'Suresh Sharma', phone: '+919845022187' }],
})

const row = (rowNo: number, cells: Record<string, string>): RawImportRow => ({ rowNo, cells })
const good = (rowNo: number, extra: Record<string, string> = {}) =>
  row(rowNo, {
    admissionNo: `NEW-${rowNo}`,
    firstName: 'Asha',
    lastName: 'Rao',
    dob: '05/06/2012',
    gender: 'F',
    className: '10',
    sectionName: 'A',
    guardianName: 'Kiran Rao',
    guardianPhone: `98450 ${String(10000 + rowNo)}`,
    ...extra,
  })

describe('student rows', () => {
  it('normalises a good row into a new student with a primary guardian', () => {
    const [r] = validateStudentRows(
      [good(2, { fatherName: 'Mohan Rao', fatherPhone: '9845011111', language: 'Kannada' })],
      studentCtx(),
    )
    expect(r!.status).toBe('new')
    expect(r!.errors).toEqual([])
    expect(r!.record).toMatchObject({
      admissionNo: 'NEW-2',
      firstName: 'Asha',
      lastName: 'Rao',
      dob: '2012-06-05',
      gender: 'F',
      sectionId: 's10a',
      sectionLabel: '10-A',
      rollNo: null,
      guardians: [
        { name: 'Kiran Rao', phone: '+919845010002', relation: 'guardian', isPrimary: true, existingId: null },
        { name: 'Mohan Rao', phone: '+919845011111', relation: 'father', isPrimary: false, existingId: null },
      ],
    })
    expect(r!.record!.guardians[0]!.language).toBe('kn')
  })

  it('reads Telugu as a parent language', () => {
    for (const language of ['Telugu', 'te', 'TELUGU']) {
      const [r] = validateStudentRows([good(2, { language })], studentCtx())
      expect(r!.errors).toEqual([])
      expect(r!.record!.guardians[0]!.language).toBe('te')
    }
  })

  it('splits a full name, keeping the last word as the surname', () => {
    const [r] = validateStudentRows(
      [good(2, { firstName: '', lastName: '', fullName: 'Anil Kumar Reddy' })],
      studentCtx(),
    )
    expect(r!.record).toMatchObject({ firstName: 'Anil Kumar', lastName: 'Reddy' })
  })

  it('reports every problem in a row with its field, and keeps what was typed', () => {
    const [r] = validateStudentRows(
      [
        good(7, {
          dob: '31/02/2012',
          gender: 'X',
          className: '11',
          guardianPhone: '12345',
          apaarId: '12ab',
          rollNo: '0',
        }),
      ],
      studentCtx(),
    )
    expect(r!.status).toBe('error')
    expect(r!.errors.map((e) => e.field)).toEqual(['dob', 'gender', 'className', 'rollNo', 'apaarId', 'guardianPhone'])
    expect(r!.errors.find((e) => e.field === 'dob')).toMatchObject({
      value: '31/02/2012',
      message: '31/02/2012 is not a real date.',
    })
  })

  it('needs a name, and a guardian with both name and mobile', () => {
    const results = validateStudentRows(
      [
        good(2, { firstName: '', lastName: '' }),
        good(3, { guardianName: '', guardianPhone: '' }),
        good(4, { guardianPhone: '' }),
      ],
      studentCtx(),
    )
    expect(results[0]!.errors).toEqual([
      expect.objectContaining({ field: 'firstName', message: 'The student’s name is missing.' }),
    ])
    expect(results[1]!.errors).toEqual([
      expect.objectContaining({
        field: 'guardianName',
        message: 'Add at least one parent or guardian with a mobile number.',
      }),
    ])
    expect(results[2]!.errors).toEqual([
      expect.objectContaining({ field: 'guardianPhone', message: 'Add Parent / guardian’s mobile number.' }),
    ])
  })

  it('checks the age against today', () => {
    const [young, old] = validateStudentRows(
      [good(2, { dob: '01/01/2025' }), good(3, { dob: '01/01/1990' })],
      studentCtx(),
    )
    expect(young!.errors[0]!.message).toBe('Date of birth 2025-01-01 makes the student 1. Check the year.')
    expect(old!.errors[0]!.message).toBe('Date of birth 1990-01-01 makes the student 36. Check the year.')
  })

  it('flags duplicates inside the file on every row involved', () => {
    const results = validateStudentRows(
      [
        good(2, { admissionNo: 'X-1', rollNo: '5' }),
        good(3, { admissionNo: 'x-1 ', firstName: 'Bina' }),
        good(4, { admissionNo: 'X-3', rollNo: '5', firstName: 'Chetan' }),
        good(5, { admissionNo: 'X-4', apaarId: '1111 2222 3333', firstName: 'Deepa' }),
        good(6, { admissionNo: 'X-5', apaarId: '111122223333', firstName: 'Esha' }),
      ],
      studentCtx(),
    )
    expect(results.map((r) => r.status)).toEqual(['error', 'error', 'error', 'error', 'error'])
    expect(results[0]!.errors.map((e) => e.message)).toEqual([
      'Admission no X-1 is also on row 3.',
      'Roll no 5 in 10-A is also on row 4.',
    ])
    expect(results[1]!.errors[0]!.message).toBe('Admission no x-1 is also on row 2.')
    expect(results[3]!.errors[0]!.message).toBe('APAAR ID 111122223333 is also on row 6.')
  })

  it('flags the same student twice under different admission numbers', () => {
    const results = validateStudentRows([good(2), good(3)], studentCtx())
    expect(results[1]!.errors[0]!.message).toBe('Asha Rao, born 2012-06-05, is also on row 2.')
  })

  it('matches records already on file: the same student is skipped, a clash is an error', () => {
    const results = validateStudentRows(
      [
        good(2, { admissionNo: 'APS-2019-0001', firstName: 'Rahul', lastName: 'Sharma', dob: '14/03/2011' }),
        good(4, { apaarId: '123412341234' }),
        good(5, { rollNo: '12', firstName: 'Ravi' }),
      ],
      studentCtx(),
    )
    expect(results[0]).toMatchObject({ status: 'existing', matchId: 'stu-1', errors: [] })
    expect(results[1]!.errors[0]!.message).toBe('APAAR ID 123412341234 already belongs to another student.')
    expect(results[2]!.errors[0]!.message).toBe('Roll no 12 in 10-A is already taken.')
    // The same admission number for someone else (any case) is a clash.
    const [clash] = validateStudentRows(
      [good(3, { admissionNo: 'aps-2019-0001', firstName: 'Someone', dob: '14/03/2011' })],
      studentCtx(),
    )
    expect(clash!.status).toBe('error')
    expect(clash!.errors.map((e) => e.message)).toEqual(['Admission no aps-2019-0001 already belongs to Rahul Sharma.'])
  })

  it('links guardians already on file (same name and number) and siblings in the file to one guardian', () => {
    const results = validateStudentRows(
      [
        good(2, { guardianName: 'suresh  sharma', guardianPhone: '98450 22187' }),
        good(3, { firstName: 'Meena', guardianName: 'Kala Devi', guardianPhone: '9845099999' }),
        good(4, { firstName: 'Mohan', guardianName: 'Kala Devi', guardianPhone: '+91 98450 99999' }),
      ],
      studentCtx(),
    )
    expect(results[0]!.record!.guardians[0]).toMatchObject({ existingId: 'gdn-1', key: '+919845022187|suresh sharma' })
    expect(results[0]!.notes).toEqual(['Suresh Sharma is already on file; the student will be linked to them.'])
    expect(results[1]!.record!.guardians[0]!.key).toBe(results[2]!.record!.guardians[0]!.key)
    expect(results[1]!.status).toBe('new')
    expect(results[2]!.status).toBe('new')
  })
})

const staffCtx = (): StaffImportContext => ({
  today: TODAY,
  staff: [
    { id: 'stf-1', employeeId: 'APS-T-001', name: 'Priya Sharma', phone: '+919845000001', email: 'priya@aps.example' },
  ],
})
const staffRow = (rowNo: number, extra: Record<string, string> = {}) =>
  row(rowNo, {
    employeeId: `T-${100 + rowNo}`,
    name: 'Kavya Iyer',
    staffType: 'Teaching',
    joiningDate: '01/06/2024',
    phone: `98451${String(10000 + rowNo)}`,
    email: `kavya${rowNo}@aps.example`,
    ...extra,
  })

describe('staff rows', () => {
  it('normalises a good row', () => {
    const [r] = validateStaffRows(
      [staffRow(2, { employmentType: 'Contractual', basicPay: '₹45,000', staffType: 'Non-teaching' })],
      staffCtx(),
      {
        canSetPay: true,
      },
    )
    expect(r).toMatchObject({
      status: 'new',
      record: {
        employeeId: 'T-102',
        staffType: 'non_teaching',
        joiningDate: '2024-06-01',
        employmentType: 'contract',
        basicPayPaise: 4_500_000,
      },
    })
  })

  it('refuses pay from a role that may not set it, and bad values', () => {
    const [noPay, bad] = validateStaffRows(
      [
        staffRow(2, { basicPay: '45000' }),
        staffRow(3, { staffType: 'Driver?', joiningDate: '2024/31/01', email: 'not-an-email' }),
      ],
      staffCtx(),
      { canSetPay: false },
    )
    expect(noPay!.errors[0]).toMatchObject({
      field: 'basicPay',
      message: 'Your role can’t set pay. Leave this column out.',
      value: '',
    })
    expect(bad!.errors.map((e) => e.field)).toEqual(['staffType', 'joiningDate', 'email'])
  })

  it('detects duplicates in the file and against staff on file', () => {
    const results = validateStaffRows(
      [
        staffRow(2, { employeeId: 'APS-T-001', name: 'Priya Sharma' }),
        staffRow(4, { phone: '98450 00001' }),
        staffRow(5, { email: 'PRIYA@aps.example' }),
        staffRow(6, { employeeId: 'T-9' }),
        staffRow(7, { employeeId: 'T-9' }),
      ],
      staffCtx(),
      { canSetPay: true },
    )
    expect(results[0]).toMatchObject({ status: 'existing', matchId: 'stf-1' })
    expect(results[1]!.errors[0]!.message).toBe('Mobile +919845000001 is already used by Priya Sharma.')
    expect(results[2]!.errors[0]!.message).toBe('Email priya@aps.example is already used by Priya Sharma.')
    expect(results[3]!.errors[0]!.message).toBe('Employee id T-9 is also on row 7.')
    expect(results[4]!.errors[0]).toMatchObject({
      field: 'employeeId',
      message: 'Employee id T-9 is also on row 6.',
      value: 'T-9',
    })
    const [clash] = validateStaffRows([staffRow(3, { employeeId: 'aps-t-001', name: 'Other Person' })], staffCtx(), {
      canSetPay: true,
    })
    expect(clash!.errors.map((e) => e.message)).toEqual(['Employee id aps-t-001 already belongs to Priya Sharma.'])
  })
})

describe('the report and the template', () => {
  it('neutralises spreadsheet formulas in cells (CSV injection) and quotes as needed', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`)
    expect(csvCell('+91 98450')).toBe("'+91 98450")
    expect(csvCell('-5')).toBe("'-5")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('plain')).toBe('plain')
  })

  it('lists one line per problem with the row and the file’s own column name', () => {
    const csv = reportCsv(
      [
        { rowNo: 7, errors: [{ field: 'dob', message: '31/02/2012 is not a real date.', value: '31/02/2012' }] },
        { rowNo: 9, errors: [{ field: 'gender', message: 'Use M, F or O.', value: 'X' }] },
      ],
      (field) => ({ dob: 'DOB', gender: 'Sex' })[field] ?? field,
    )
    expect(csv.split('\r\n')).toEqual([
      'Row,Column,Value,Problem',
      '7,DOB,31/02/2012,31/02/2012 is not a real date.',
      '9,Sex,X,"Use M, F or O."',
      '',
    ])
  })

  it('has a template per kind with every field’s header and an example row', () => {
    const lines = importTemplateCsv('students').split('\r\n')
    expect(lines[0]).toContain('Admission no')
    expect(lines[0]).toContain('Date of birth (DD/MM/YYYY)')
    expect(matchColumns('students', lines[0]!.split(',')).ignored).toEqual([])
    expect(matchColumns('staff', importTemplateCsv('staff').split('\r\n')[0]!.split(',')).ignored).toEqual([])
  })
})

describe('review fixes', () => {
  it('a row matching a student on file by name and birth date, under another admission number or none, is an error', () => {
    for (const admissionNo of ['', 'NEW-77']) {
      const [r] = validateStudentRows(
        [good(2, { admissionNo, firstName: 'Rahul', lastName: 'Sharma', dob: '14/03/2011' })],
        studentCtx(),
      )
      expect(r!.status).toBe('error')
      expect(r!.errors[0]!.message).toBe(
        'Rahul Sharma, born 2011-03-14, is already on ZoCampus as APS-2019-0001. Use that admission number to leave the row as it is, or check the row.',
      )
    }
  })

  it('a staff row without an employee id that matches someone on file (name and joining date) is existing', () => {
    const ctx = { ...staffCtx(), staff: [{ ...staffCtx().staff[0]!, joiningDate: '2024-06-01' }] }
    const [r] = validateStaffRows([staffRow(2, { employeeId: '', name: 'Priya Sharma', phone: '', email: '' })], ctx, {
      canSetPay: true,
    })
    expect(r).toMatchObject({ status: 'existing', matchId: 'stf-1' })
  })

  it('pay messages never repeat the amount', () => {
    expect(parseRupeesToPaise('₹12,50,000')).toEqual({
      ok: false,
      message: 'The pay is more than ₹10,00,000 a month. Check the amount.',
    })
    expect(parseRupeesToPaise('lots')).toEqual({ ok: false, message: 'The pay is not an amount in rupees.' })
  })

  it('refuses numbers whose digits would overflow a series (more than 9 in a row)', () => {
    const [r] = validateStudentRows([good(2, { admissionNo: 'APS-2026-1234567890123456' })], studentCtx())
    expect(r!.errors[0]).toMatchObject({ field: 'admissionNo' })
    const [s] = validateStaffRows([staffRow(2, { employeeId: 'T-1234567890123456' })], staffCtx(), { canSetPay: true })
    expect(s!.errors[0]).toMatchObject({ field: 'employeeId' })
    expect(s!.errors[0]!.message).toContain('at most 30 characters and 15 digits in a row')
    // 12-digit numeric admission numbers (some schools use them) are fine.
    expect(validateStudentRows([good(2, { admissionNo: '202600001234' })], studentCtx())[0]!.status).toBe('new')
  })

  it('a row with its own admission number and another problem gets only that problem', () => {
    const [r] = validateStudentRows(
      [
        good(2, {
          admissionNo: 'APS-2019-0001',
          firstName: 'Rahul',
          lastName: 'Sharma',
          dob: '14/03/2011',
          gender: 'X',
        }),
      ],
      studentCtx(),
    )
    expect(r!.errors.map((e) => e.field)).toEqual(['gender'])
    const [d] = validateStudentRows(
      [good(2, { admissionNo: 'APS-2019-0001', firstName: 'Rahul', lastName: 'Sharma', dob: '31/02/2011' })],
      studentCtx(),
    )
    expect(d!.errors.map((e) => e.field)).toEqual(['dob'])
  })

  it('neutralises formulas behind spaces and full-width signs', () => {
    expect(csvCell(' =1+1')).toBe("' =1+1")
    expect(csvCell('＝1+1')).toBe("'＝1+1")
  })
})
