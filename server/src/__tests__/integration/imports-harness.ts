// Helpers for the import tests (Prompt 10): sheets built in the test, and the app's flow (describe the file, PUT it to
// the signed link, say it's uploaded, check, commit, undo), polling while a step runs in the background.
import { expect } from 'vitest'
import {
  IMPORT_BUSY_STATUSES,
  IMPORT_CONTENT_TYPES,
  type ApiImportBatch,
  type ImportKind,
  type ImportUploadTicket,
} from '@shared/imports'
import type { Browser, Reply } from './auth-harness'
import type { PeopleHarness } from './people-harness'

/** 0 → "a", 25 → "z", 26 → "ba" …: letters only, so generated names pass the name rule. */
export function letters(n: number): string {
  let out = ''
  let k = n
  do {
    out = String.fromCharCode(97 + (k % 26)) + out
    k = Math.floor(k / 26)
  } while (k > 0)
  return out
}
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1)

export const STUDENT_HEADER = [
  'Admission no',
  'First name',
  'Last name',
  'Date of birth (DD/MM/YYYY)',
  'Gender (M/F/O)',
  'Class',
  'Section',
  'Roll no',
  'Parent name',
  'Parent mobile',
  'Parent relation',
]

/** One good student row; `prefix` keeps numbers apart between files. */
export function studentRow(
  i: number,
  prefix = 'IMP',
  overrides: Partial<Record<(typeof STUDENT_HEADER)[number], string>> = {},
): string[] {
  const values: Record<string, string> = {
    'Admission no': `${prefix}-${String(i).padStart(5, '0')}`,
    'First name': ['Asha', 'Bharat', 'Chitra', 'Dev', 'Esha'][i % 5]!,
    // The prefix in the surname: rows of different files never look like the same child (name and birth date).
    'Last name': cap(letters(i + 1000)) + prefix.toLowerCase().replace(/[^a-z]/g, ''),
    'Date of birth (DD/MM/YYYY)': `${String((i % 27) + 1).padStart(2, '0')}/${String((i % 12) + 1).padStart(2, '0')}/2016`,
    'Gender (M/F/O)': i % 2 ? 'F' : 'M',
    Class: i % 2 ? '2' : '1',
    Section: 'A',
    'Roll no': '',
    'Parent name': `Parent ${cap(letters(i + 5000))}`,
    'Parent mobile': `9${String(700_000_000 + i + prefix.length * 1_000_000).padStart(9, '0')}`,
    'Parent relation': 'Father',
    ...overrides,
  }
  return STUDENT_HEADER.map((h) => values[h]!)
}

export const STAFF_HEADER = ['Employee id', 'Name', 'Staff type', 'Joining date', 'Mobile', 'Email', 'Basic pay']

export function staffRow(i: number, overrides: Partial<Record<(typeof STAFF_HEADER)[number], string>> = {}): string[] {
  const values: Record<string, string> = {
    'Employee id': '',
    Name: `Kavya ${cap(letters(i + 300))}`,
    'Staff type': i % 3 ? 'Teaching' : 'Non-teaching',
    'Joining date': '01/06/2024',
    Mobile: `98${String(10_000_000 + i).padStart(8, '0')}`,
    Email: `staff${i}@import.example`,
    'Basic pay': '₹45,000',
    ...overrides,
  }
  return STAFF_HEADER.map((h) => values[h]!)
}

export function csv(rows: readonly (readonly string[])[]): Uint8Array {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  return new TextEncoder().encode(rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n')
}

export class ImportClient {
  constructor(
    private readonly p: PeopleHarness,
    private readonly browser: Browser,
    readonly kind: ImportKind,
  ) {}

  private base = () => `/api/v1/imports/${this.kind}`

  write<T = ApiImportBatch>(path: string, body: unknown = {}): Promise<Reply<T>> {
    return this.browser.request<T>('POST', `${this.base()}${path}`, body, {
      headers: { 'idempotency-key': this.p.key() },
    })
  }

  get<T = ApiImportBatch>(path = ''): Promise<Reply<T>> {
    return this.browser.get<T>(`${this.base()}${path}`)
  }

  /** Describes, uploads and confirms a file; returns the batch once it has been read (polling a background step). */
  async upload(
    fileName: string,
    bytes: Uint8Array,
    contentType: string = IMPORT_CONTENT_TYPES.csv,
  ): Promise<ApiImportBatch> {
    const ticket = await this.write<ImportUploadTicket>('', { fileName, contentType, sizeBytes: bytes.length })
    expect(ticket.status, JSON.stringify(ticket.body)).toBe(201)
    const put = await this.p.h.app.request(ticket.body.upload.url, {
      method: 'PUT',
      headers: ticket.body.upload.headers,
      body: bytes,
    })
    expect(put.status).toBe(200)
    const done = await this.write(`/${ticket.body.batch.id}/uploaded`)
    expect([200, 202], JSON.stringify(done.body)).toContain(done.status)
    return this.settle(done.body)
  }

  async validate(batch: ApiImportBatch, mapping = batch.mapping!): Promise<ApiImportBatch> {
    const r = await this.write(`/${batch.id}/validate`, { mapping })
    expect([200, 202], JSON.stringify(r.body)).toContain(r.status)
    return this.settle(r.body)
  }

  async commit(batch: ApiImportBatch): Promise<ApiImportBatch> {
    const r = await this.write(`/${batch.id}/commit`)
    expect([200, 202], JSON.stringify(r.body)).toContain(r.status)
    return this.settle(r.body)
  }

  /** Polls while a step runs in the background (pg-boss), up to 60 s. */
  async settle(batch: ApiImportBatch): Promise<ApiImportBatch> {
    let current = batch
    const deadline = Date.now() + 60_000
    while (IMPORT_BUSY_STATUSES.includes(current.status)) {
      if (Date.now() > deadline) throw new Error(`import still ${current.status} after 60 s`)
      await new Promise((resolve) => setTimeout(resolve, 200))
      const r = await this.get(`/${batch.id}`)
      expect(r.status).toBe(200)
      current = r.body
    }
    return current
  }
}
