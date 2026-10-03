// Makes a sample student import sheet with deliberate errors (Prompt 10), for trying the Import dialog by hand.
//
//   npx tsx scripts/imports/make-sample.ts                       # 1,200 rows for Aarambh's sections, CSV, to stdout
//   npx tsx scripts/imports/make-sample.ts --rows 1200 --sections 1-A,1-B,2-A --format xlsx --out pilot.xlsx
//
// Every row is valid except the ones in ERRORS (row numbers as Excel shows them: the header is row 1), so the dry
// run's report must list exactly those rows. Admission numbers are PLT-2026-NNNN and mobiles 96xxxxxxxx, so they don't
// clash with the demo's records; roll numbers are left blank (the commit numbers them after the section's last).
import { writeFileSync } from 'node:fs'
import { xlsx } from './xlsx-writer'

export const HEADER = [
  'Admission no',
  'First name',
  'Last name',
  'Date of birth (DD/MM/YYYY)',
  'Gender (M/F/O)',
  'Class',
  'Section',
  'Roll no',
  'Father name',
  'Father mobile',
  'Mother name',
  'Mother mobile',
  'APAAR ID',
]

const FIRST = [
  'Aarav',
  'Diya',
  'Ishaan',
  'Kavya',
  'Rohan',
  'Saanvi',
  'Arjun',
  'Meera',
  'Vihaan',
  'Anika',
  'Kabir',
  'Tara',
]
const LAST = [
  'Sharma',
  'Rao',
  'Iyer',
  'Nair',
  'Reddy',
  'Patil',
  'Gowda',
  'Hegde',
  'Menon',
  'Joshi',
  'Kulkarni',
  'Shetty',
]
const FATHER = ['Suresh', 'Mahesh', 'Ramesh', 'Prakash', 'Anil', 'Vinay', 'Kiran', 'Sunil']
const MOTHER = ['Kavita', 'Lakshmi', 'Anitha', 'Deepa', 'Shobha', 'Rekha', 'Pooja', 'Sunita']

/** Row number (as Excel shows it) → what is wrong there, and how the row is changed to make it so. */
export const ERRORS: Record<number, { problem: string; change: (row: string[], all: string[][]) => void }> = {
  15: { problem: 'date of birth 31/02/2014 is not a real date', change: (r) => (r[3] = '31/02/2014') },
  120: { problem: 'class 11-A is not set up', change: (r) => ((r[5] = '11'), (r[6] = 'A')) },
  245: { problem: 'father’s mobile 98450 is too short', change: (r) => (r[9] = '98450') },
  380: { problem: 'gender X is not M, F or O', change: (r) => (r[4] = 'X') },
  511: { problem: 'admission number repeated on row 512', change: () => {} },
  512: { problem: 'admission number repeats row 511', change: (r, all) => (r[0] = all[511 - 2]![0]!) },
  700: { problem: 'the student’s name is missing', change: (r) => ((r[1] = ''), (r[2] = '')) },
  899: { problem: 'Excel shortened the father’s mobile (9.84502E+09)', change: (r) => (r[9] = '9.84502E+09') },
  1024: { problem: 'date 12/25/2013 is month-first', change: (r) => (r[3] = '12/25/2013') },
  1150: { problem: 'APAAR ID 12345 is not 12 digits', change: (r) => (r[12] = '12345') },
}

export function sampleRows(count: number, sections: readonly string[]): string[][] {
  const rows: string[][] = []
  for (let i = 0; i < count; i++) {
    const [cls, sec] = sections[i % sections.length]!.split('-') as [string, string]
    const last = LAST[Math.floor(i / FIRST.length) % LAST.length]!
    // A distinct name and birth date per row (the dry run flags the same student twice).
    const day = (i % 28) + 1
    const month = (Math.floor(i / 28) % 12) + 1
    // About the right age for the class (class 10: born 2011), LKG and the like 4.
    const year = 2026 - (Number(cls) ? Number(cls) + 5 : 4) - (Math.floor(i / 336) % 2)
    rows.push([
      `PLT-2026-${String(i + 1).padStart(4, '0')}`,
      FIRST[i % FIRST.length]!,
      `${last}${i >= FIRST.length * LAST.length ? ` ${String.fromCharCode(65 + (Math.floor(i / (FIRST.length * LAST.length)) % 26))}` : ''}`,
      `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`,
      i % 2 ? 'F' : 'M',
      cls,
      sec,
      '',
      `${FATHER[i % FATHER.length]} ${last}`,
      `96${String(10_000_000 + i * 2).padStart(8, '0')}`,
      `${MOTHER[i % MOTHER.length]} ${last}`,
      `96${String(10_000_001 + i * 2).padStart(8, '0')}`,
      String(500_000_000_000 + i),
    ])
  }
  for (const [rowNo, error] of Object.entries(ERRORS)) {
    const index = Number(rowNo) - 2 // the header is row 1
    if (rows[index]) error.change(rows[index], rows)
  }
  return rows
}

export function toCsv(rows: readonly (readonly string[])[]): string {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'
}

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`)
  return at > 0 && process.argv[at + 1] ? process.argv[at + 1]! : fallback
}

if (process.argv[1]?.includes('make-sample')) {
  const count = Number(arg('rows', '1200'))
  const sections = arg('sections', '10-A,9-B,8-A,6-B').split(',')
  const format = arg('format', 'csv')
  const out = arg('out', '')
  const rows = [HEADER, ...sampleRows(count, sections)]
  const data = format === 'xlsx' ? xlsx(rows, { sheetName: 'Students' }) : toCsv(rows)
  if (out) writeFileSync(out, data)
  else process.stdout.write(data)
  const listed = Object.entries(ERRORS).filter(([rowNo]) => Number(rowNo) <= count + 1)
  process.stderr.write(`${count} rows; deliberate errors on rows ${listed.map(([r]) => r).join(', ')}:\n`)
  for (const [rowNo, e] of listed) process.stderr.write(`  row ${rowNo}: ${e.problem}\n`)
}
