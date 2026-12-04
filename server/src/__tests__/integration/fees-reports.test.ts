// Defaulters, reminders, reports and exports end to end against Postgres (Prompt 20; PRD FEE-9, FEE-10): the
// defaulters list and the dues reports adding up to the accounts the counter shows; collections agreeing with day-end;
// who may read what (teachers and parents refused; a parent's own account only); reminders through the message
// gateway (never twice for the same instalment on a day, never to a family that owes nothing, push only once the cap
// is reached, the estimate equal to what is billed); CSV and Tally exports (shape, audit, limits); and school B never
// reaching any of it.
//
// School A (people harness): Asha and Chitra in 1-A, Bharat and Dev in 2-A, each charged ₹10,000 a term for three
// terms (10 Jun, 10 Jul, 15 Sep). The clock starts on Monday 5 October 2026, 10:00 IST: every term is overdue.
// Asha pays Term 1 (₹20,000 overdue), Bharat pays everything, Chitra pays ₹31,000 (₹1,000 held as credit), Dev nothing.
import { randomBytes, randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiDayEnd, ApiReceipt, CollectBody } from '@shared/fee-counter'
import type { ApiRefund } from '@shared/fee-concessions'
import type { ApiFeeAccount } from '@shared/fee-setup'
import {
  AGEING_BUCKETS,
  REPORT_LIMITS,
  type ApiCancelledReceiptsReport,
  type ApiChequeReport,
  type ApiCollectionReport,
  type ApiDefaultersPage,
  type ApiFeeSummary,
  type ApiOutstandingReport,
  type ApiRefundReport,
  type ApiReminderChannels,
  type ApiReminderEstimate,
  type ApiReminderRun,
} from '@shared/fee-reports'
import { billedPaise } from '@shared/messaging'
import { withSchool } from '../../db/school-scope'
import { generateAccounts } from '../../fees/accounts'
import { dispatchReminders, estimateReminders, sendReminders, type ReminderDeps } from '../../fees/reminders'
import { feeYear, writeStructureVersion } from '../../fees/setup'
import type { SchoolEnqueue } from '../../jobs/enqueue'
import { uuidv7 } from '../../lib/uuid'
import { MessageGateway } from '../../messaging/gateway'
import type { TransmitReceipt, Transport } from '../../messaging/transports'
import { Browser } from './auth-harness'
import { createPeopleHarness, PASSWORD, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness
const rupees = (n: number) => n * 100
type Name = 'asha' | 'bharat' | 'chitra' | 'dev'
let students: Record<Name, string>
let admission: Record<Name, string>
let parentUserId: string

const key = () => ({ headers: { 'idempotency-key': p.key() } })
const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await p.h.db.pool.query<T>(text, params)).rows
/** Moves the clock to 10:00 IST on a day; staff sign in again (days ahead, the old sessions have ended). */
const at = (iso: string) => {
  p.h.runtime.clock.set(`${iso}T04:30:00.000Z`)
  sessions.clear()
}

const sessions = new Map<Person, Browser>()
async function as(person: Person): Promise<Browser> {
  const known = sessions.get(person)
  if (known) return known
  const browser = new Browser(p.h.app, person === 'adminB' ? p.h.b.subdomain : p.h.a.subdomain)
  await browser.open()
  const r = await browser.post('/api/v1/auth/password/sign-in', {
    identifier: `${person.toLowerCase()}@people.example`,
    password: PASSWORD,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  sessions.set(person, browser)
  return browser
}

async function get<T>(person: Person, path: string) {
  return (await as(person)).get<T>(`/api/v1${path}`)
}

async function ok<T>(person: Person, path: string): Promise<T> {
  const r = await get<T>(person, path)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return r.body
}

async function post<T>(person: Person, path: string, body: unknown, headers = key()) {
  return (await as(person)).post<T>(`/api/v1${path}`, body, headers)
}

/** A file from POST /fees/exports (not JSON, so not through the Browser's reader). */
async function exportFile(browser: Browser, body: Record<string, unknown>) {
  const res = await p.h.app.request('/api/v1/fees/exports', {
    method: 'POST',
    headers: {
      'x-school': browser.school!,
      cookie: [...browser.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
      'x-csrf-token': browser.cookies.get('sos_csrf') ?? '',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  // The bytes as they are (Response.text() would drop the byte-order mark).
  return { status: res.status, headers: res.headers, text: Buffer.from(await res.arrayBuffer()).toString('utf8') }
}

/** A CSV file's lines as cells (no quoted commas in these fixtures' names). */
const cells = (text: string) =>
  text
    .replace(/^﻿/, '')
    .trimEnd()
    .split('\r\n')
    .map((line) => line.split(','))

async function account(studentId: string): Promise<ApiFeeAccount> {
  return ok<ApiFeeAccount>('accountant', `/fees/accounts/${studentId}`)
}

async function collect(body: CollectBody) {
  const r = await post<ApiReceipt>('accountant', '/fees/counter/collect', body)
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body
}

const ledgerTotal = async (schoolId: string) =>
  Number(
    (
      await q<{ s: string }>(`SELECT coalesce(sum(amount_paise), 0) AS s FROM ledger_entries WHERE school_id = $1`, [
        schoolId,
      ])
    )[0]!.s,
  )

const auditOf = (action: string) =>
  q<{ actor_type: string; entity_key: string | null; after: Record<string, unknown> }>(
    `SELECT actor_type, entity_key, after FROM audit_log WHERE school_id = $1 AND action = $2 ORDER BY occurred_at, id`,
    [p.h.a.id, action],
  )

const setMessaging = (channels: string[], capPaise = 1_000_000, markupPct = 20) =>
  q('UPDATE schools SET messaging_channels = $2, messaging_cap_paise = $3, messaging_markup_pct = $4 WHERE id = $1', [
    p.h.a.id,
    channels,
    capPaise,
    markupPct,
  ])

const reminders = (day: string) =>
  q<{ student: string; due: string; channel: string }>(
    `SELECT s.first_name AS student, coalesce(i.name, r.due_key) AS due, r.channel
       FROM fee_reminders r JOIN fee_accounts a ON a.id = r.account_id JOIN students s ON s.id = a.student_id
       LEFT JOIN instalments i ON i.id = r.instalment_id
      WHERE r.school_id = $1 AND r.sent_on = $2 ORDER BY s.first_name, i.seq`,
    [p.h.a.id, day],
  )

/** School A's message_log rows for a purpose; with `since` (from loggedIds), only those written after it was taken. */
const logged = (purpose = 'fee_reminder', since: ReadonlySet<string> = new Set()) =>
  q<{ channel: string; status: string; billed: number }>(
    `SELECT channel, status, billed_paise::int AS billed FROM message_log
      WHERE school_id = $1 AND purpose = $2 AND NOT (id = ANY($3::uuid[])) ORDER BY created_at, id`,
    [p.h.a.id, purpose, [...since]],
  )

/**
 * The ids of school A's message_log rows so far. What a send logged is read by id, never by position: rows written at
 * the same test instant tie on created_at and their UUID v7 ids sort randomly (see messageLog in platform-harness).
 */
const loggedIds = async () =>
  new Set((await q<{ id: string }>('SELECT id FROM message_log WHERE school_id = $1', [p.h.a.id])).map((r) => r.id))

const bell = () =>
  q<{ user_id: string; vars: Record<string, string>; link: string; pushed: boolean }>(
    `SELECT user_id, title_vars AS vars, link, pushed_at IS NOT NULL AS pushed FROM notifications
      WHERE school_id = $1 AND title_key = 'notice.feeReminder' ORDER BY created_at, id`,
    [p.h.a.id],
  )

function recordingEnqueue(calls: { queue: string; payload: unknown }[]): SchoolEnqueue {
  return (async (_scope: unknown, queue: string, payload: unknown) => {
    calls.push({ queue, payload })
    return uuidv7()
  }) as unknown as SchoolEnqueue
}

/** A provider that "sends" at a fixed price, recording what it was handed. */
function pricedTransport(costPaise: number, sent: string[]): Transport {
  return {
    live: false,
    quotePaise: () => costPaise,
    transmit: async (m): Promise<TransmitReceipt> => {
      sent.push(`${m.channel}:${m.to}:${m.text ?? ''}`)
      return { provider: 'fake', providerMessageId: randomUUID(), costPaise }
    },
  }
}

function pricedDeps(sent: string[]): ReminderDeps {
  const { db, clock, log, config, messaging } = p.h.runtime.deps
  return {
    db,
    clock,
    log,
    config,
    recipientKey: messaging.recipientKey,
    gateway: new MessageGateway({
      db: p.h.appDb,
      transport: pricedTransport(0, sent),
      channelTransports: { sms: pricedTransport(13, sent), whatsapp: pricedTransport(25, sent) },
      log,
      now: () => p.h.runtime.clock.now(),
      recipientKey: messaging.recipientKey,
    }),
  }
}

const everyone = () => [students.asha, students.bharat, students.chitra, students.dev]

beforeAll(async () => {
  p = await createPeopleHarness()
  p.h.runtime.clock.set('2026-10-05T04:30:00.000Z')
  const rows = await q<{ id: string; first_name: string; admission_no: string }>(
    `SELECT id, first_name, admission_no FROM students WHERE school_id = $1 ORDER BY admission_no`,
    [p.h.a.id],
  )
  const of = (name: string) => rows.find((r) => r.first_name === name)!
  students = { asha: of('Asha').id, bharat: of('Bharat').id, chitra: of('Chitra').id, dev: of('Dev').id }
  admission = {
    asha: of('Asha').admission_no,
    bharat: of('Bharat').admission_no,
    chitra: of('Chitra').admission_no,
    dev: of('Dev').admission_no,
  }
  for (const schoolId of [p.h.a.id, p.h.b.id]) {
    await withSchool(p.h.appDb, schoolId, async (scope) => {
      const year = (await feeYear(scope))!
      const actor = { userId: null, name: 'Reports Test' }
      const { rows: classes } = await scope.tx.execute<{ id: string }>(sql`SELECT id FROM classes ORDER BY name`)
      for (const c of classes) {
        await writeStructureVersion(scope, {
          yearId: year.id,
          classId: c.id,
          baseVersion: null,
          heads: [
            { name: 'Tuition', category: 'tuition', amountPaise: rupees(24_000), frequency: 'termly' },
            { name: 'Activities', category: 'other', amountPaise: rupees(6_000), frequency: 'termly' },
          ],
          instalments: [
            { seq: 1, name: 'Term 1', dueDate: '2026-06-10' },
            { seq: 2, name: 'Term 2', dueDate: '2026-07-10' },
            { seq: 3, name: 'Term 3', dueDate: '2026-09-15' },
          ],
          source: 'edit',
          actor,
        })
      }
      await generateAccounts(scope, { year, effectiveOn: '2026-06-01', actor })
    })
  }
  // The parent (Asha's father) signs in and allows notifications on one device (push through the log transport).
  await p.asParent()
  parentUserId = (await q<{ id: string }>('SELECT id FROM users WHERE phone = $1', [p.h.phoneA]))[0]!.id
  const [session] = await q<{ id: string }>(
    `SELECT id FROM sessions WHERE user_id = $1 AND school_id = $2 ORDER BY created_at DESC LIMIT 1`,
    [parentUserId, p.h.a.id],
  )
  await q(
    `INSERT INTO push_subscriptions (id, school_id, user_id, session_id, endpoint, p256dh, auth, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
    [
      uuidv7(),
      p.h.a.id,
      parentUserId,
      session!.id,
      `https://fcm.googleapis.com/fcm/send/${randomBytes(24).toString('base64url')}`,
      randomBytes(65).toString('base64url'),
      randomBytes(16).toString('base64url'),
    ],
  )
  await collect({ studentId: students.asha, amountPaise: rupees(10_000), mode: 'cash' })
  await collect({
    studentId: students.bharat,
    amountPaise: rupees(30_000),
    mode: 'cheque',
    reference: '000123',
    bank: 'SBI',
  })
  await collect({ studentId: students.chitra, amountPaise: rupees(31_000), mode: 'upi', reference: 'UPI-1' })
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

describe('defaulters and dues, read from the ledger', { timeout: 30_000 }, () => {
  it('lists who has something overdue, longest first, aged by each instalment’s own due date', async () => {
    const page = await ok<ApiDefaultersPage>('accountant', '/fees/defaulters')
    expect(page.today).toBe('2026-10-05')
    expect(
      page.items.map((d) => [d.student.admissionNo, d.overduePaise, d.duePaise, d.since, d.daysOverdue, d.bucket]),
    ).toEqual([
      [admission.dev, rupees(30_000), rupees(30_000), '2026-06-10', 117, '90+'],
      [admission.asha, rupees(20_000), rupees(20_000), '2026-07-10', 87, '61-90'],
    ])
    // 5 Oct: Term 1 is 117 days late, Term 2 87, Term 3 20.
    expect(page.items[0]!.ageing).toEqual({
      '1-30': rupees(10_000),
      '31-60': 0,
      '61-90': rupees(10_000),
      '90+': rupees(10_000),
    })
    expect(page.items[1]!.ageing).toEqual({ '1-30': rupees(10_000), '31-60': 0, '61-90': rupees(10_000), '90+': 0 })
    expect(page.totals).toEqual({
      students: 2,
      overduePaise: rupees(50_000),
      duePaise: rupees(50_000),
      ageing: { '1-30': rupees(20_000), '31-60': 0, '61-90': rupees(20_000), '90+': rupees(10_000) },
    })
    expect(page.items[0]).toMatchObject({ guardianName: 'Father Nair', lastReminder: null })
    expect(page.items[0]!.guardianPhone).toMatch(/^\+91/)
    expect(page.items[0]!.student.sectionLabel).toBe('2-A')
  })

  it('every figure is the accounts’: a list, a report and an export each add up to the balances the counter shows', async () => {
    const accounts = await Promise.all(everyone().map(account))
    const balances = accounts.reduce((s, a) => s + a.balancePaise, 0)
    expect(balances).toBe(rupees(49_000))
    // The balances are the ledger's sum, and so is everything below.
    expect(await ledgerTotal(p.h.a.id)).toBe(balances)

    const out = await ok<ApiOutstandingReport>('accountant', '/fees/reports/outstanding')
    expect(out.unreadable).toBe(0)
    expect(out.totals.duePaise - out.totals.creditPaise).toBe(balances)
    expect(out.totals).toMatchObject({
      students: 4,
      dueStudents: 2,
      overdueStudents: 2,
      duePaise: rupees(50_000),
      overduePaise: rupees(50_000),
      creditPaise: rupees(1_000),
    })
    expect(out.rows.map((r) => [r.sectionLabel, r.students, r.duePaise, r.creditPaise])).toEqual([
      ['1-A', 2, rupees(20_000), rupees(1_000)],
      ['2-A', 2, rupees(30_000), 0],
    ])
    // The sections add up to the totals, bucket by bucket.
    for (const b of AGEING_BUCKETS) {
      expect(out.rows.reduce((s, r) => s + r.ageing[b], 0)).toBe(out.totals.ageing[b])
    }
    expect(AGEING_BUCKETS.reduce((s, b) => s + out.totals.ageing[b], 0)).toBe(out.totals.overduePaise)

    // Per student: the report's row is that student's account.
    const file = await exportFile(await as('accountant'), { kind: 'dues_by_student' })
    expect(file.status).toBe(200)
    const lines = cells(file.text)
    expect(lines[0]!.slice(0, 7)).toEqual([
      'Student',
      'Admission no',
      'Class',
      'Due',
      'Overdue',
      'Credit held',
      'Balance',
    ])
    for (const a of accounts) {
      const adm = Object.values(admission)[everyone().indexOf(a.studentId)]!
      const row = lines.find((l) => l[1] === adm)!
      expect(Number(row[6]) * 100, adm).toBe(a.balancePaise)
      expect(Number(row[3]) * 100, adm).toBe(a.instalments.reduce((s, i) => s + i.remainingPaise, 0))
      expect(Number(row[5]) * 100, adm).toBe(a.advancePaise)
    }
    const total = lines[lines.length - 1]!
    expect(total[0]).toBe('Total of 4 students')
    expect(Number(total[6]) * 100).toBe(balances)

    const defaulters = await ok<ApiDefaultersPage>('accountant', '/fees/defaulters')
    for (const d of defaulters.items) {
      const a = accounts.find((x) => x.studentId === d.student.id)!
      expect(d.duePaise).toBe(a.balancePaise)
      expect(d.overduePaise).toBe(
        a.instalments.filter((i) => i.status === 'overdue').reduce((s, i) => s + i.remainingPaise, 0),
      )
    }
    expect(defaulters.totals.overduePaise).toBe(out.totals.overduePaise)
  })

  it('filters by section, days, amount and bucket, and pages with stable totals', async () => {
    const section = (await q<{ id: string }>(`SELECT id FROM sections WHERE id = $1`, [p.sections.other]))[0]!.id
    const bySection = await ok<ApiDefaultersPage>('accountant', `/fees/defaulters?sectionId=${section}`)
    expect(bySection.items.map((d) => d.student.admissionNo)).toEqual([admission.dev])
    expect(bySection.totals).toMatchObject({ students: 1, overduePaise: rupees(30_000) })
    expect((await ok<ApiDefaultersPage>('accountant', '/fees/defaulters?minDays=100')).items).toHaveLength(1)
    expect((await ok<ApiDefaultersPage>('accountant', '/fees/defaulters?minDays=200')).items).toEqual([])
    expect(
      (await ok<ApiDefaultersPage>('accountant', `/fees/defaulters?minDuePaise=${rupees(20_000)}`)).items,
    ).toHaveLength(1)
    expect(
      (await ok<ApiDefaultersPage>('accountant', '/fees/defaulters?bucket=61-90')).items.map(
        (d) => d.student.admissionNo,
      ),
    ).toEqual([admission.asha])

    const first = await ok<ApiDefaultersPage>('accountant', '/fees/defaulters?limit=1')
    expect(first.items).toHaveLength(1)
    expect(first.nextCursor).toBe('1')
    expect(first.totals.students).toBe(2)
    const second = await ok<ApiDefaultersPage>('accountant', `/fees/defaulters?limit=1&cursor=${first.nextCursor}`)
    expect(second.items.map((d) => d.student.admissionNo)).toEqual([admission.asha])
    expect(second.nextCursor).toBeNull()
    expect((await get('accountant', '/fees/defaulters?bucket=old')).status).toBe(400)
    // The app asks for the whole list at once (one reading of the ledgers); more than that is refused.
    expect(
      (await ok<ApiDefaultersPage>('accountant', `/fees/defaulters?limit=${REPORT_LIMITS.defaultersMax}`)).items,
    ).toHaveLength(2)
    expect((await get('accountant', `/fees/defaulters?limit=${REPORT_LIMITS.defaultersMax + 1}`)).status).toBe(400)
  })

  it('the summary’s tiles are the same figures, and move when a payment is collected', async () => {
    const before = await ok<ApiFeeSummary>('admin', '/fees/summary')
    const day = await ok<ApiDayEnd>('accountant', '/fees/day-end')
    expect(before).toMatchObject({
      today: '2026-10-05',
      collectedTodayPaise: day.totals.totalPaise,
      receiptsToday: 3,
      collectedThisMonthPaise: rupees(71_000),
      collectedThisYearPaise: rupees(71_000),
      outstandingPaise: rupees(50_000),
      outstandingStudents: 2,
      duePaise: rupees(50_000),
      dueStudents: 2,
    })
    // ₹1,20,000 has fallen due; ₹70,000 of it is paid (Chitra's extra ₹1,000 is credit, not a due paid).
    expect(before.collectionRate).toBeCloseTo(70_000 / 120_000, 10)
    expect(before.daily).toHaveLength(60)
    expect(before.daily[59]).toEqual({ date: '2026-10-05', amountPaise: rupees(71_000), count: 3 })
    expect(before.daily[0]!.date).toBe('2026-08-07')
    expect(before.monthly).toEqual([{ month: '2026-10', amountPaise: rupees(71_000), count: 3 }])

    await collect({
      studentId: students.asha,
      amountPaise: rupees(5_000),
      mode: 'cash',
      remarks: 'Father promised the balance by the 15th',
    })
    const after = await ok<ApiFeeSummary>('admin', '/fees/summary')
    expect(after.collectedTodayPaise).toBe(rupees(76_000))
    expect(after.outstandingPaise).toBe(rupees(45_000))
    expect(after.outstandingStudents).toBe(2)
  })
})

describe('who may read what', { timeout: 30_000 }, () => {
  const OFFICE_READS = [
    '/fees/summary',
    '/fees/defaulters',
    '/fees/reports/collections',
    '/fees/reports/outstanding',
    '/fees/reports/concessions',
    '/fees/reports/cancelled-receipts',
    '/fees/reports/cheques',
    '/fees/reports/refunds',
  ]

  it('a teacher, the counsellor and the front office are refused every office report and write', async () => {
    for (const person of ['teacher', 'counsellor', 'frontOffice'] as const) {
      for (const path of OFFICE_READS) expect((await get(person, path)).status, `${person} ${path}`).toBe(403)
      expect((await post(person, '/fees/reminders/estimate', { studentIds: everyone() })).status).toBe(403)
      expect((await post(person, '/fees/reminders', { studentIds: everyone() })).status).toBe(403)
      expect((await exportFile(await as(person), { kind: 'receipts' })).status).toBe(403)
    }
    expect(await reminders('2026-10-05')).toEqual([])
  })

  it('a parent is refused every office report, reads their own child’s account, and gets 404 for another family’s', async () => {
    const parent = await p.asParent()
    for (const path of OFFICE_READS) expect((await parent.get(`/api/v1${path}`)).status, path).toBe(403)
    expect((await parent.post('/api/v1/fees/reminders', { studentIds: everyone() }, key())).status).toBe(403)
    expect((await exportFile(parent, { kind: 'dues_by_student' })).status).toBe(403)

    const own = await parent.get<ApiFeeAccount>(`/api/v1/fees/accounts/${students.asha}`)
    expect(own.status).toBe(200)
    expect(own.body.balancePaise).toBe(rupees(15_000))
    expect(own.body.payments.map((x) => x.receiptNo).filter(Boolean)).toHaveLength(2)
    // Nothing of the office's: no guardian list, no payer, no notes.
    expect(own.body.guardians).toEqual([])
    expect(own.body.payers).toEqual([])
    expect(own.body.ledger.every((e) => e.note === null && e.payerName === null)).toBe(true)
    // Nor the cashier's remarks, nor which member of staff took a payment or wrote an entry.
    const office = await account(students.asha)
    expect(office.payments.some((x) => x.remarks === 'Father promised the balance by the 15th')).toBe(true)
    expect(office.payments.every((x) => x.kind !== 'receipt' || x.collectedByName)).toBe(true)
    expect(own.body.payments.every((x) => x.remarks === null && x.collectedByName === null)).toBe(true)
    expect(own.body.ledger.every((e) => e.createdByName === '' && e.reason === null)).toBe(true)
    expect(JSON.stringify(own.body)).not.toContain('promised')
    expect(JSON.stringify(own.body)).not.toContain('(accountant)')
    // Their own receipt opens; another family's account and receipt are "not found".
    const receiptId = own.body.payments.find((x) => x.kind === 'receipt')!.id
    const remarked = office.payments.find((x) => x.remarks)!.id
    const mine = await parent.get<ApiReceipt>(`/api/v1/fees/receipts/${remarked}`)
    expect(mine.status).toBe(200)
    expect(mine.body).toMatchObject({ remarks: null, collectedByName: '', payerName: null, amountPaise: rupees(5_000) })
    expect(JSON.stringify(mine.body)).not.toContain('promised')
    expect((await parent.get(`/api/v1/fees/receipts/${receiptId}`)).status).toBe(200)
    const other = await parent.get(`/api/v1/fees/accounts/${students.dev}`)
    expect(other.status).toBe(404)
    const devReceipt = (await account(students.bharat)).payments[0]!.id
    expect((await parent.get(`/api/v1/fees/receipts/${devReceipt}`)).status).toBe(404)
  })

  it('the principal and the admin read the reports and may export; dues need the fee_dues field rule', async () => {
    for (const person of ['principal', 'admin'] as const) {
      for (const path of OFFICE_READS) expect((await get(person, path)).status, `${person} ${path}`).toBe(200)
      expect((await exportFile(await as(person), { kind: 'outstanding' })).status).toBe(200)
    }
    await q(
      `UPDATE field_permissions SET allowed = false WHERE school_id = $1 AND field = 'fee_dues' AND role = 'admin'`,
      [p.h.a.id],
    )
    try {
      const summary = await ok<ApiFeeSummary>('admin', '/fees/summary')
      expect(summary.collectedTodayPaise).toBe(rupees(76_000))
      expect('outstandingPaise' in summary).toBe(false)
      expect('collectionRate' in summary).toBe(false)
      expect((await get('admin', '/fees/defaulters')).status).toBe(403)
      expect((await get('admin', '/fees/reports/outstanding')).status).toBe(403)
      expect((await post('admin', '/fees/reminders/estimate', { studentIds: everyone() })).status).toBe(403)
      expect((await exportFile(await as('admin'), { kind: 'defaulters' })).status).toBe(403)
      expect((await exportFile(await as('admin'), { kind: 'receipts' })).status).toBe(200)
    } finally {
      await q(
        `UPDATE field_permissions SET allowed = true WHERE school_id = $1 AND field = 'fee_dues' AND role = 'admin'`,
        [p.h.a.id],
      )
    }
  })

  it('a role without guardian phones gets the defaulters without them', async () => {
    await q(
      `UPDATE field_permissions SET allowed = false WHERE school_id = $1 AND field = 'guardian_phones' AND role = 'accountant'`,
      [p.h.a.id],
    )
    try {
      const page = await ok<ApiDefaultersPage>('accountant', '/fees/defaulters')
      expect(page.items.length).toBeGreaterThan(0)
      expect(page.items.every((d) => !('guardianPhone' in d) && d.guardianName)).toBe(true)
      const file = await exportFile(await as('accountant'), { kind: 'defaulters' })
      expect(file.text).not.toContain('Guardian phone')
      expect(file.text).not.toMatch(/\+91\d{10}/)
    } finally {
      await q(
        `UPDATE field_permissions SET allowed = true WHERE school_id = $1 AND field = 'guardian_phones' AND role = 'accountant'`,
        [p.h.a.id],
      )
    }
  })
})

describe('collections agree with day-end', { timeout: 30_000 }, () => {
  it('a day in the report is that day’s day-end total; by mode, class and head add up to it', async () => {
    const day = await ok<ApiDayEnd>('accountant', '/fees/day-end')
    const report = await ok<ApiCollectionReport>(
      'accountant',
      '/fees/reports/collections?from=2026-10-05&to=2026-10-05',
    )
    expect(report.days).toHaveLength(1)
    expect(report.days[0]).toMatchObject({
      date: '2026-10-05',
      count: day.totals.count,
      totalPaise: day.totals.totalPaise,
    })
    for (const m of day.totals.byMode) expect(report.days[0]!.byMode[m.mode], m.mode).toBe(m.amountPaise)
    expect(report.totalPaise).toBe(rupees(76_000))
    const sum = (rows: { amountPaise: number }[]) => rows.reduce((s, r) => s + r.amountPaise, 0)
    for (const view of [report.byMode, report.byClass, report.bySection, report.byHead])
      expect(sum(view)).toBe(report.totalPaise)
    expect(report.byClass).toEqual([
      { key: '1', count: 3, amountPaise: rupees(46_000) },
      { key: '2', count: 1, amountPaise: rupees(30_000) },
    ])
    // Terms split 4:1 over Tuition and Activities; Chitra's extra ₹1,000 is an advance, not a head's income.
    expect(Object.fromEntries(report.byHead.map((h) => [h.key, h.amountPaise]))).toEqual({
      Tuition: rupees(60_000),
      Activities: rupees(15_000),
      'Advance (credit)': rupees(1_000),
    })
    // The receipts' money is the ledger's payment entries.
    const [{ paid }] = await q<{ paid: string }>(
      `SELECT -sum(amount_paise) AS paid FROM ledger_entries WHERE school_id = $1 AND entry_type = 'payment'`,
      [p.h.a.id],
    )
    expect(Number(paid)).toBe(report.totalPaise)
  })

  it('a cancelled receipt leaves every total, and is listed with its reason; a cheque shows its state', async () => {
    const wrong = await collect({
      studentId: students.dev,
      amountPaise: rupees(2_000),
      mode: 'cheque',
      reference: '000999',
      bank: 'HDFC',
    })
    const during = await ok<ApiCollectionReport>(
      'accountant',
      '/fees/reports/collections?from=2026-10-05&to=2026-10-05',
    )
    expect(during.totalPaise).toBe(rupees(78_000))
    const cancelled = await post<ApiReceipt>('principal', `/fees/receipts/${wrong.id}/cancel`, {
      reason: 'Cheque bounced',
    })
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200)

    const report = await ok<ApiCollectionReport>(
      'accountant',
      '/fees/reports/collections?from=2026-10-05&to=2026-10-05',
    )
    expect(report).toMatchObject({
      totalPaise: rupees(76_000),
      count: 4,
      cancelledCount: 1,
      cancelledPaise: rupees(2_000),
    })
    expect(report.days[0]).toMatchObject({
      count: 4,
      totalPaise: rupees(76_000),
      cancelledCount: 1,
      cancelledPaise: rupees(2_000),
    })
    const day = await ok<ApiDayEnd>('accountant', '/fees/day-end')
    expect(report.totalPaise).toBe(day.totals.totalPaise)

    const list = await ok<ApiCancelledReceiptsReport>('accountant', '/fees/reports/cancelled-receipts')
    expect(list.rows).toHaveLength(1)
    expect(list.rows[0]).toMatchObject({
      receiptNo: wrong.receiptNo,
      amountPaise: rupees(2_000),
      reason: 'Cheque bounced',
      cancelledOn: '2026-10-05',
      student: { admissionNo: admission.dev },
    })
    expect(list.totalPaise).toBe(rupees(2_000))

    const cheques = await ok<ApiChequeReport>('accountant', '/fees/reports/cheques')
    expect(cheques.rows.map((c) => [c.number, c.bank, c.status, c.note])).toEqual([
      ['000999', 'HDFC', 'bounced', 'Cheque bounced'],
      ['000123', 'SBI', 'received', null],
    ])
    // The defaulters are back where they were: Dev still owes ₹30,000.
    const page = await ok<ApiDefaultersPage>('accountant', '/fees/defaulters')
    expect(page.items[0]).toMatchObject({ overduePaise: rupees(30_000) })
  })

  it('a refund is reported on its own and never taken off the day’s collections', async () => {
    const receipt = (await account(students.chitra)).payments[0]!
    const asked = await post<ApiRefund>('accountant', '/fees/refunds', {
      receiptId: receipt.id,
      amountPaise: rupees(1_000),
      mode: 'cash',
      reason: 'Paid ₹1,000 too much',
    })
    expect(asked.status, JSON.stringify(asked.body)).toBe(201)
    const decided = await post('principal', `/fees/refunds/${asked.body.id}/decide`, { decision: 'approved' })
    expect(decided.status, JSON.stringify(decided.body)).toBe(200)
    const refunds = await ok<ApiRefundReport>('accountant', '/fees/reports/refunds')
    expect(refunds).toMatchObject({ totalPaise: rupees(1_000), truncated: false })
    expect(refunds.rows[0]).toMatchObject({
      receiptNo: receipt.receiptNo,
      amountPaise: rupees(1_000),
      approvedOn: '2026-10-05',
    })
    const report = await ok<ApiCollectionReport>('accountant', '/fees/reports/collections')
    expect(report).toMatchObject({ totalPaise: rupees(76_000), refundedPaise: rupees(1_000) })
    // The credit is gone, and the dues report still adds up to the ledger.
    const out = await ok<ApiOutstandingReport>('accountant', '/fees/reports/outstanding')
    expect(out.totals.creditPaise).toBe(0)
    expect(out.totals.duePaise - out.totals.creditPaise).toBe(await ledgerTotal(p.h.a.id))
  })

  it('refuses a period that ends before it starts or runs past the limit', async () => {
    expect((await get('accountant', '/fees/reports/collections?from=2026-10-06&to=2026-10-05')).status).toBe(400)
    expect((await get('accountant', '/fees/reports/collections?from=2024-01-01&to=2026-10-05')).status).toBe(400)
    expect((await get('accountant', '/fees/reports/collections?from=2026-02-30')).status).toBe(400)
    const widest = await ok<ApiCollectionReport>('accountant', '/fees/reports/collections?to=2026-10-05')
    expect(widest.from).toBe('2026-04-01')
  })
})

describe('exports: files, limits and the audit entry', { timeout: 30_000 }, () => {
  it('the receipt register is a CSV with one line per receipt and the total of those that stand; audited', async () => {
    const before = (await auditOf('fee_report.export')).length
    const file = await exportFile(await as('accountant'), { kind: 'receipts', from: '2026-10-01', to: '2026-10-05' })
    expect(file.status).toBe(200)
    expect(file.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(file.headers.get('content-disposition')).toBe(
      'attachment; filename="fee-receipts-2026-10-01-to-2026-10-05.csv"',
    )
    expect(file.headers.get('cache-control')).toBe('no-store')
    expect(file.text.startsWith('﻿')).toBe(true)
    const lines = cells(file.text)
    expect(lines[0]).toEqual([
      'Receipt no',
      'Date',
      'Student',
      'Admission no',
      'Class',
      'Mode',
      'Channel',
      'Reference',
      'Bank',
      'Amount',
      'Paid towards',
      'Status',
      'Cancelled on',
      'Reason',
      'Collected by',
    ])
    expect(lines).toHaveLength(1 + 5 + 1)
    const bounced = lines.find((l) => l[7] === '000999')!
    expect(bounced[6]).toBe('Counter')
    expect(bounced.slice(9, 14)).toEqual(['2000.00', 'Term 1 (part)', 'Cancelled', '2026-10-05', 'Cheque bounced'])
    expect(lines[6]![0]).toBe('Total of 4 receipts that stand')
    expect(lines[6]![9]).toBe('76000.00')

    const entries = await auditOf('fee_report.export')
    expect(entries).toHaveLength(before + 1)
    expect(entries[entries.length - 1]).toMatchObject({
      actor_type: 'user',
      entity_key: 'receipts',
      after: {
        report: 'receipts',
        rows: 5,
        from: '2026-10-01',
        to: '2026-10-05',
        file: 'fee-receipts-2026-10-01-to-2026-10-05.csv',
      },
    })
  })

  it('collections by day is the report, and the defaulters export is the list', async () => {
    const byDay = cells((await exportFile(await as('accountant'), { kind: 'collections_by_day' })).text)
    expect(byDay[0]).toEqual([
      'Date',
      'Receipts',
      'Cash',
      'Cheque',
      'DD',
      'UPI',
      'Card',
      'Net banking',
      'Total',
      'Cancelled receipts',
      'Cancelled amount',
      'Cancelled after day-end',
    ])
    expect(byDay[1]).toEqual([
      '2026-10-05',
      '4',
      '15000.00',
      '30000.00',
      '0.00',
      '31000.00',
      '0.00',
      '0.00',
      '76000.00',
      '1',
      '2000.00',
      '0.00',
    ])
    expect(byDay[2]![0]).toBe('Total')

    const file = await exportFile(await as('accountant'), { kind: 'defaulters', minDays: 100 })
    const lines = cells(file.text)
    expect(lines[0]![4]).toBe('Guardian phone')
    expect(lines).toHaveLength(3)
    expect(lines[1]!.slice(0, 3)).toEqual(['Dev Nair', admission.dev, '2-A'])
    // A phone starts with "+": kept as text, never a formula.
    expect(lines[1]![4]).toMatch(/^'\+91/)
    const audited = (await auditOf('fee_report.export')).at(-1)!
    expect(audited.after).toMatchObject({ report: 'defaulters', rows: 1, asOf: '2026-10-05', filtered: true })
  })

  it('the Tally export is well-formed XML whose vouchers balance, without the cancelled receipt', async () => {
    const file = await exportFile(await as('accountant'), { kind: 'tally' })
    expect(file.status).toBe(200)
    expect(file.headers.get('content-type')).toBe('application/xml; charset=utf-8')
    expect(file.text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<ENVELOPE>')).toBe(true)
    expect(file.text.trimEnd().endsWith('</ENVELOPE>')).toBe(true)
    const vouchers = file.text.split('<VOUCHER ').slice(1)
    expect(vouchers).toHaveLength(4)
    let credited = 0
    for (const v of vouchers) {
      const amounts = [...v.matchAll(/<AMOUNT>(-?\d+\.\d\d)<\/AMOUNT>/g)].map((m) => Math.round(Number(m[1]) * 100))
      // Debits are negative, credits positive: every voucher sums to nothing.
      expect(amounts.reduce((s, a) => s + a, 0)).toBe(0)
      credited += amounts.filter((a) => a > 0).reduce((s, a) => s + a, 0)
    }
    expect(credited).toBe(rupees(76_000))
    expect(file.text).not.toContain('000999')
    // Each voucher names its receipt, so importing the file twice doesn't double the books.
    expect(new Set([...file.text.matchAll(/REMOTEID="(zocampus-receipt-[0-9a-f-]{36})"/g)].map((m) => m[1])).size).toBe(
      4,
    )
    expect(file.text).toContain('<LEDGER NAME="Fees - Tuition" ACTION="Create">')
    expect(file.text).toContain('<LEDGERNAME>Fees - Advance (credit)</LEDGERNAME>')
    // Every opening tag has its closing tag.
    for (const tag of ['TALLYMESSAGE', 'VOUCHER', 'LEDGER', 'ALLLEDGERENTRIES.LIST']) {
      const opened = file.text.split(new RegExp(`<${tag.replace('.', '\\.')}[ >]`)).length - 1
      expect(file.text.split(`</${tag}>`).length - 1, tag).toBe(opened)
    }
  })

  it('refuses an unknown report, a bad period and a body with extra fields', async () => {
    const accountant = await as('accountant')
    expect((await exportFile(accountant, { kind: 'payroll' })).status).toBe(400)
    expect((await exportFile(accountant, { kind: 'receipts', from: '2026-10-06', to: '2026-10-05' })).status).toBe(400)
    expect((await exportFile(accountant, { kind: 'receipts', from: '2020-01-01', to: '2026-10-05' })).status).toBe(400)
    expect((await exportFile(accountant, { kind: 'receipts', schoolId: p.h.b.id })).status).toBe(400)
  })
})

describe('reminders through the message gateway', { timeout: 60_000 }, () => {
  it('the estimate says who would be reminded and why the others would not', async () => {
    const ghost = randomUUID()
    const r = await post<ApiReminderEstimate>('accountant', '/fees/reminders/estimate', {
      studentIds: [...everyone(), ghost],
    })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toMatchObject({
      selected: 5,
      // Asha's father has the app. Nobody in Dev's family can be told (no app, WhatsApp and SMS off): not counted.
      accounts: 1,
      // Bharat and Chitra owe nothing; the fifth id is nobody's.
      skipped: { nothing_due: 2, not_overdue: 0, already_today: 0, no_account: 1, not_reachable: 1 },
      // Only Asha's father has the app.
      inApp: 1,
      whatsapp: 0,
      sms: 0,
      estimatedPaise: 0,
      perMessagePaise: { whatsapp: null, sms: null },
      overduePaise: rupees(15_000),
    })
    // An estimate writes nothing.
    expect(await reminders('2026-10-05')).toEqual([])
    expect(await bell()).toEqual([])
  })

  it('sends once: a bell item and a push to the family with the app, one row per overdue instalment; audited', async () => {
    p.h.runtime.deps.messaging.outbox!.clear()
    const r = await post<ApiReminderRun>('accountant', '/fees/reminders', { studentIds: everyone() })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body).toMatchObject({
      sentOn: '2026-10-05',
      accounts: 1,
      skipped: { nothing_due: 2, already_today: 0, not_reachable: 1 },
      inApp: 1,
      paidFamilies: 0,
    })
    expect(await reminders('2026-10-05')).toEqual([
      { student: 'Asha', due: 'Term 2', channel: 'app' },
      { student: 'Asha', due: 'Term 3', channel: 'app' },
      // Nothing for Dev: a reminder nobody could receive is not a reminder.
    ])
    // Asha's father only: nobody is told about another family's child.
    expect(await bell()).toEqual([
      {
        user_id: parentUserId,
        vars: { name: 'Asha', amount: '₹15,000' },
        link: `/parent/fees?child=${students.asha}`,
        pushed: true,
      },
    ])
    const pushes = p.h.runtime.deps.messaging.outbox!.list().filter((m) => m.purpose === 'fee_reminder')
    expect(pushes).toHaveLength(1)
    expect(pushes[0]).toMatchObject({
      channel: 'push',
      title: 'Fee reminder',
      text: '₹15,000 of school fees is overdue for Asha',
    })
    expect(await logged()).toEqual([{ channel: 'push', status: 'delivered', billed: 0 }])
    const audited = await auditOf('fee_reminders.sent')
    expect(audited).toHaveLength(1)
    expect(audited[0]!.after).toMatchObject({
      date: '2026-10-05',
      students: 1,
      inApp: 1,
      paidChannels: false,
      nothingDue: 2,
      notReachable: 1,
    })
    // The list shows it.
    const page = await ok<ApiDefaultersPage>('accountant', '/fees/defaulters')
    expect(page.items.map((d) => [d.student.admissionNo, d.lastReminder, d.reachable])).toEqual([
      [admission.dev, null, false],
      [admission.asha, { sentOn: '2026-10-05', channel: 'app' }, true],
    ])
  })

  it('a second send the same day sends nothing new; a replayed request answers as the first did', async () => {
    const again = await post<ApiReminderRun>('accountant', '/fees/reminders', { studentIds: everyone() })
    expect(again.status).toBe(201)
    expect(again.body).toMatchObject({
      id: null,
      accounts: 0,
      skipped: { already_today: 1, nothing_due: 2, not_reachable: 1 },
      inApp: 0,
    })
    expect(await reminders('2026-10-05')).toHaveLength(2)
    expect(await bell()).toHaveLength(1)
    expect(await logged()).toHaveLength(1)
    expect(await auditOf('fee_reminders.sent')).toHaveLength(1)
    expect(await q(`SELECT 1 FROM fee_reminder_runs WHERE school_id = $1`, [p.h.a.id])).toHaveLength(1)
    // The principal sending too changes nothing either.
    expect((await post<ApiReminderRun>('principal', '/fees/reminders', { studentIds: everyone() })).body.accounts).toBe(
      0,
    )

    // The database is the guard: a second row for the same instalment and day is refused.
    await expect(
      p.h.db.pool.query(
        `INSERT INTO fee_reminders (id, school_id, run_id, account_id, due_key, instalment_id, sent_on, channel)
         SELECT gen_random_uuid(), school_id, run_id, account_id, due_key, instalment_id, sent_on, channel
           FROM fee_reminders WHERE school_id = $1 LIMIT 1`,
        [p.h.a.id],
      ),
    ).rejects.toThrow(/fee_reminders_once_a_day/)
  })

  it('the next day they may be reminded again; two requests at once remind each account once', async () => {
    at('2026-10-06')
    const headers = () => key()
    const [one, two] = await Promise.all([
      post<ApiReminderRun>('accountant', '/fees/reminders', { studentIds: everyone() }, headers()),
      post<ApiReminderRun>('accountant', '/fees/reminders', { studentIds: everyone() }, headers()),
    ])
    expect([one.status, two.status]).toEqual([201, 201])
    expect(one.body.accounts + two.body.accounts).toBe(1)
    expect(await reminders('2026-10-06')).toHaveLength(2)
    expect(await bell()).toHaveLength(2)
    expect(await logged()).toHaveLength(2)

    // The same Idempotency-Key again: the first answer, nothing new.
    const k = key()
    at('2026-10-07')
    const first = await post<ApiReminderRun>('accountant', '/fees/reminders', { studentIds: [students.asha] }, k)
    const replay = await post<ApiReminderRun>('accountant', '/fees/reminders', { studentIds: [students.asha] }, k)
    expect(replay.body).toEqual(first.body)
    expect(first.body.accounts).toBe(1)
    expect(await reminders('2026-10-07')).toHaveLength(2)
  })

  it('siblings’ parents get one paid message, and the cost shown before sending is what the send bills', async () => {
    at('2026-10-08')
    // Asha's father is Dev's first guardian too from now on: one family, two children with fees overdue.
    const [father] = await q<{ id: string }>(`SELECT id FROM guardians WHERE school_id = $1 AND phone = $2`, [
      p.h.a.id,
      p.h.phoneA,
    ])
    await q(`DELETE FROM student_guardians WHERE school_id = $1 AND student_id = $2`, [p.h.a.id, students.dev])
    await q(
      `INSERT INTO student_guardians (school_id, student_id, guardian_id, relation, is_primary) VALUES ($1, $2, $3, 'father', true)`,
      [p.h.a.id, students.dev, father!.id],
    )
    await setMessaging(['whatsapp', 'sms'], 1_000_000, 20)
    const sent: string[] = []
    const deps = pricedDeps(sent)
    const estimate = await estimateReminders(deps, p.h.a.id, '2026-10-08', { studentIds: everyone(), paid: true })
    // Two accounts, one family phone: one WhatsApp message (25 paise, billed 30 with the 20% markup).
    expect(estimate).toMatchObject({ accounts: 2, whatsapp: 1, sms: 0, notReached: 0, inApp: 1 })
    expect(estimate.perMessagePaise).toEqual({ whatsapp: billedPaise(25, 20), sms: billedPaise(13, 20) })
    expect(estimate.estimatedPaise).toBe(billedPaise(25, 20))
    // Without the paid channels nothing is priced.
    const free = await estimateReminders(deps, p.h.a.id, '2026-10-08', { studentIds: everyone(), paid: false })
    expect(free).toMatchObject({
      accounts: 2,
      whatsapp: 0,
      sms: 0,
      estimatedPaise: 0,
      perMessagePaise: { whatsapp: null, sms: null },
    })

    const calls: { queue: string; payload: unknown }[] = []
    const { run, next } = await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      sendReminders(
        scope,
        { enqueue: recordingEnqueue(calls) },
        {
          studentIds: everyone(),
          paid: true,
          today: '2026-10-08',
          now: p.h.runtime.clock.now(),
          actor: { userId: null, name: 'Reports Test' },
          estimatedPaise: estimate.estimatedPaise,
        },
      ),
    )
    expect(next).toBe('queued')
    expect(calls).toEqual([{ queue: 'fee-reminder-send', payload: { runId: run.id } }])
    // Bharat and Chitra owe nothing: no row, no bell item, nothing planned for them.
    expect(run).toMatchObject({ accounts: 2, paidFamilies: 1, inApp: 1, skipped: { nothing_due: 2 } })
    expect([...new Set((await reminders('2026-10-08')).map((r) => `${r.student}:${r.channel}`))]).toEqual([
      'Asha:whatsapp',
      'Dev:whatsapp',
    ])
    const result = await dispatchReminders(deps, p.h.a.id, run.id!)
    expect(result).toMatchObject({
      accounts: 2,
      dropped: 0,
      messages: 1,
      delivered: 1,
      billedPaise: estimate.estimatedPaise,
    })
    expect(sent.filter((x) => !x.startsWith('push:'))).toEqual([
      `whatsapp:${p.h.phoneA}:${p.h.a.name}: school fees of Rs 45,000 for Asha, Dev are overdue.`,
    ])
    const [{ billed }] = await q<{ billed: string }>(
      `SELECT sum(m.billed_paise) AS billed FROM message_log m JOIN fee_reminder_runs r ON r.batch_id = m.batch_id
        WHERE r.id = $1`,
      [run.id],
    )
    expect(Number(billed)).toBe(estimate.estimatedPaise)
    // In the app the father has one item per child, each opening that child's fees.
    const items = (await bell()).slice(-2)
    expect(items.map((i) => [i.vars.name, i.vars.amount, i.link]).sort()).toEqual([
      ['Asha', '₹15,000', `/parent/fees?child=${students.asha}`],
      ['Dev', '₹30,000', `/parent/fees?child=${students.dev}`],
    ])
    // Dev's father reads Dev's account now: the bounced cheque shows as cancelled, without why or by whom.
    const parent = await p.asParent()
    const devAccount = await parent.get<ApiFeeAccount>(`/api/v1/fees/accounts/${students.dev}`)
    expect(devAccount.status).toBe(200)
    const bounced = devAccount.body.payments.find((x) => x.status === 'cancelled')!
    expect(devAccount.body.ledger.filter((e) => e.type === 'reversal')).toHaveLength(1)
    expect(devAccount.body.ledger.every((e) => e.reason === null && e.createdByName === '')).toBe(true)
    const cancelledReceipt = await parent.get<ApiReceipt>(`/api/v1/fees/receipts/${bounced.id}`)
    expect(cancelledReceipt.body.status).toBe('cancelled')
    expect(cancelledReceipt.body.cancellation).toMatchObject({ reason: '', byName: '' })
    expect(JSON.stringify(devAccount.body) + JSON.stringify(cancelledReceipt.body)).not.toContain('bounced')
    // Claimed once: the job running again sends nothing.
    expect(await dispatchReminders(deps, p.h.a.id, run.id!)).toEqual({ skipped: 'already_dispatched' })
    expect(await dispatchReminders(deps, p.h.a.id, randomUUID())).toEqual({ skipped: 'no_run' })
    expect(sent.filter((x) => !x.startsWith('push:'))).toHaveLength(1)
  })

  it('a family that pays before the messages go is dropped: nothing is sent to a paid-up account', async () => {
    at('2026-10-09')
    const sent: string[] = []
    const deps = pricedDeps(sent)
    const { run } = await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      sendReminders(
        scope,
        { enqueue: recordingEnqueue([]) },
        {
          studentIds: everyone(),
          paid: true,
          today: '2026-10-09',
          now: p.h.runtime.clock.now(),
          actor: { userId: null, name: 'Reports Test' },
          estimatedPaise: 0,
        },
      ),
    )
    expect(run).toMatchObject({ accounts: 2, paidFamilies: 1 })
    // Dev's fees are paid in full before the job runs.
    await collect({ studentId: students.dev, amountPaise: rupees(30_000), mode: 'cash' })
    const result = await dispatchReminders(deps, p.h.a.id, run.id!)
    expect(result).toMatchObject({ accounts: 1, dropped: 1, messages: 1, delivered: 1, pushed: 1 })
    expect(sent.filter((x) => !x.startsWith('push:'))).toEqual([
      `whatsapp:${p.h.phoneA}:${p.h.a.name}: school fees of Rs 15,000 for Asha are overdue.`,
    ])
    // Only Asha's bell item was pushed; Dev's (written while he owed) never reaches a device.
    const items = (await bell()).slice(-2)
    expect(items.map((i) => [i.vars.name, i.pushed]).sort()).toEqual([
      ['Asha', true],
      ['Dev', false],
    ])
  })

  it('once the monthly cap is reached the paid message is held back, the push still goes, and the record says "in the app"', async () => {
    at('2026-10-10')
    await setMessaging(['whatsapp', 'sms'], 0)
    // Before sending, the office is told: nothing paid will go; Asha's family is still reached in the app.
    const estimate = await post<ApiReminderEstimate>('accountant', '/fees/reminders/estimate', {
      studentIds: everyone(),
      paid: true,
    })
    expect(estimate.body).toMatchObject({
      accounts: 1,
      whatsapp: 0,
      sms: 0,
      notReached: 1,
      estimatedPaise: 0,
      inApp: 1,
    })

    // The cap is reached between the plan and the send (the plan still had the paid message): the gateway holds it.
    const before = await loggedIds()
    const sent: string[] = []
    const deps = pricedDeps(sent)
    const { run } = await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      sendReminders(
        scope,
        { enqueue: recordingEnqueue([]) },
        {
          studentIds: everyone(),
          paid: true,
          paidUsable: true,
          today: '2026-10-10',
          now: p.h.runtime.clock.now(),
          actor: { userId: null, name: 'Reports Test' },
          estimatedPaise: 0,
        },
      ),
    )
    expect(run).toMatchObject({ accounts: 1, inApp: 1, paidFamilies: 1 })
    expect([...new Set((await reminders('2026-10-10')).map((r) => `${r.student}:${r.channel}`))]).toEqual([
      'Asha:whatsapp',
    ])
    const result = await dispatchReminders(deps, p.h.a.id, run.id!)
    expect(result).toMatchObject({ messages: 1, delivered: 0, billedPaise: 0, pushed: 1, unreached: 0 })
    const after = await logged('fee_reminder', before)
    expect(after.sort((a, b) => a.channel.localeCompare(b.channel))).toEqual([
      { channel: 'push', status: 'delivered', billed: 0 },
      { channel: 'whatsapp', status: 'suppressed_cap', billed: 0 },
    ])
    expect(sent.filter((x) => !x.startsWith('push:'))).toEqual([])
    expect((await bell()).at(-1)).toMatchObject({ pushed: true, vars: { name: 'Asha' } })
    // The WhatsApp message never went, so the record no longer says it did: Asha was reminded in the app.
    expect([...new Set((await reminders('2026-10-10')).map((r) => `${r.student}:${r.channel}`))]).toEqual(['Asha:app'])
    await setMessaging([])
  })
})

describe('after the day is closed, and when the gateway fails', { timeout: 60_000 }, () => {
  it('a cheque bounced after its day closed: the closing keeps its frozen total, and the report says what was cancelled of it', async () => {
    at('2026-10-10')
    // A cash receipt taken by mistake and cancelled the same morning, before the close: never in the closing.
    const mistake = await collect({ studentId: students.asha, amountPaise: rupees(1_000), mode: 'cash' })
    expect((await post('principal', `/fees/receipts/${mistake.id}/cancel`, { reason: 'Wrong student' })).status).toBe(
      200,
    )
    const cheque = await collect({
      studentId: students.asha,
      amountPaise: rupees(2_000),
      mode: 'cheque',
      reference: '000555',
      bank: 'SBI',
    })
    const closed = await post<ApiDayEnd>('accountant', '/fees/day-end/close', {})
    expect(closed.status, JSON.stringify(closed.body)).toBe(200)
    at('2026-10-12')
    const bounced = await post<ApiReceipt>('principal', `/fees/receipts/${cheque.id}/cancel`, {
      reason: 'Returned unpaid',
    })
    expect(bounced.status, JSON.stringify(bounced.body)).toBe(200)

    const day = await ok<ApiDayEnd>('accountant', '/fees/day-end?date=2026-10-10')
    const report = await ok<ApiCollectionReport>(
      'accountant',
      '/fees/reports/collections?from=2026-10-10&to=2026-10-10',
    )
    // The books as they stand: the bounced cheque is no collection. The closing still counted it.
    expect(report.days).toHaveLength(1)
    expect(report.days[0]).toMatchObject({
      totalPaise: 0,
      count: 0,
      cancelledCount: 2,
      cancelledPaise: rupees(3_000),
      // Only the cheque was cancelled after the close.
      cancelledAfterClosePaise: rupees(2_000),
    })
    expect(day.totals.totalPaise).toBe(rupees(2_000))
    expect(day.totals.totalPaise).toBe(report.days[0]!.totalPaise + report.days[0]!.cancelledAfterClosePaise)
    const byDay = cells(
      (await exportFile(await as('accountant'), { kind: 'collections_by_day', from: '2026-10-10', to: '2026-10-10' }))
        .text,
    )
    expect(byDay[0]!.slice(-3)).toEqual(['Cancelled receipts', 'Cancelled amount', 'Cancelled after day-end'])
    expect(byDay[1]!.slice(-4)).toEqual(['0.00', '2', '3000.00', '2000.00'])
    // The register lists the newest cheques first, across days.
    const all = await ok<ApiChequeReport>('accountant', '/fees/reports/cheques')
    expect(all.rows.map((c) => c.number)).toEqual(['000555', '000999', '000123'])
    expect(all.truncated).toBe(false)
    const cheques = await ok<ApiChequeReport>('accountant', '/fees/reports/cheques?from=2026-10-10&to=2026-10-12')
    expect(cheques.rows.map((c) => [c.number, c.status, c.closedOn])).toEqual([['000555', 'bounced', '2026-10-10']])
    // Asha owes what she owed before it.
    expect((await account(students.asha)).balancePaise).toBe(rupees(15_000))
  })

  it('a gateway that can’t take the first batch gives the run back for the job’s retry; nothing is sent twice', async () => {
    at('2026-10-13')
    await setMessaging(['whatsapp', 'sms'])
    const sent: string[] = []
    const good = pricedDeps(sent)
    let refusals = 0
    const down: ReminderDeps = {
      ...good,
      gateway: {
        estimate: good.gateway.estimate.bind(good.gateway),
        // Pushes go through; the paid batch is refused before anything is sent (as a spend-lock timeout would).
        dispatch: async (
          messages: Parameters<MessageGateway['dispatch']>[0],
          options: Parameters<MessageGateway['dispatch']>[1],
        ) => {
          if (messages.some((m) => m.channel !== 'push')) {
            refusals++
            throw new Error('gateway down')
          }
          return good.gateway.dispatch(messages, options)
        },
      } as unknown as MessageGateway,
    }
    const { run } = await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      sendReminders(
        scope,
        { enqueue: recordingEnqueue([]) },
        {
          studentIds: [students.asha],
          paid: true,
          today: '2026-10-13',
          now: p.h.runtime.clock.now(),
          actor: { userId: null, name: 'Reports Test' },
          estimatedPaise: 0,
        },
      ),
    )
    await expect(dispatchReminders(down, p.h.a.id, run.id!)).rejects.toThrow('gateway down')
    // Tried a few times, then given back.
    expect(refusals).toBe(3)
    expect(await q(`SELECT dispatched_at FROM fee_reminder_runs WHERE id = $1`, [run.id])).toEqual([
      { dispatched_at: null },
    ])
    expect(sent.filter((x) => !x.startsWith('push:'))).toEqual([])
    // The push went with the first try (free, claimed once); the retry sends the paid message and no second push.
    const retried = await dispatchReminders(good, p.h.a.id, run.id!)
    expect(retried).toMatchObject({ messages: 1, delivered: 1, pushed: 0 })
    expect(sent.filter((x) => !x.startsWith('push:'))).toHaveLength(1)
    expect(sent.filter((x) => x.startsWith('push:'))).toHaveLength(1)
    await setMessaging([])
  })
})

describe('a family nobody can reach', { timeout: 60_000 }, () => {
  it('is not marked as reminded and is not locked out; once a channel is on it is reminded, once', async () => {
    at('2026-10-14')
    await setMessaging([])
    // Bharat's cheque bounces: he owes ₹30,000 again. Nobody in his family has the app.
    const cheque = (await account(students.bharat)).payments.find((x) => x.status === 'issued')!
    expect((await post('principal', `/fees/receipts/${cheque.id}/cancel`, { reason: 'Returned unpaid' })).status).toBe(
      200,
    )
    const audits = (await auditOf('fee_reminders.sent')).length
    const logs = await loggedIds()

    const estimate = await post<ApiReminderEstimate>('accountant', '/fees/reminders/estimate', {
      studentIds: [students.bharat],
    })
    expect(estimate.body).toMatchObject({
      selected: 1,
      accounts: 0,
      inApp: 0,
      overduePaise: 0,
      skipped: { not_reachable: 1 },
    })
    const nobody = await post<ApiReminderRun>('accountant', '/fees/reminders', { studentIds: [students.bharat] })
    expect(nobody.status).toBe(201)
    expect(nobody.body).toMatchObject({
      id: null,
      accounts: 0,
      inApp: 0,
      paidFamilies: 0,
      skipped: { not_reachable: 1 },
    })
    // Nothing was recorded, sent or audited as a reminder.
    expect((await reminders('2026-10-14')).filter((r) => r.student === 'Bharat')).toEqual([])
    expect(await logged('fee_reminder', logs)).toEqual([])
    expect(await auditOf('fee_reminders.sent')).toHaveLength(audits)
    const listed = async () =>
      (await ok<ApiDefaultersPage>('accountant', '/fees/defaulters')).items.find(
        (d) => d.student.id === students.bharat,
      )!
    expect(await listed()).toMatchObject({ lastReminder: null, reachable: false, overduePaise: rupees(30_000) })

    // Later the same day the school switches WhatsApp on: now he can be reached, and the earlier attempt is no bar.
    await setMessaging(['whatsapp'])
    expect(await listed()).toMatchObject({ lastReminder: null, reachable: true })
    const reached = await post<ApiReminderRun>('accountant', '/fees/reminders', {
      studentIds: [students.bharat],
      paid: true,
    })
    expect(reached.body).toMatchObject({ accounts: 1, inApp: 0, paidFamilies: 1, skipped: { not_reachable: 0 } })
    expect(await logged('fee_reminder', logs)).toEqual([{ channel: 'whatsapp', status: 'delivered', billed: 0 }])
    expect(await listed()).toMatchObject({
      lastReminder: { sentOn: '2026-10-14', channel: 'whatsapp' },
      reachable: true,
    })
    // A family that was sent a message is never sent a second one for the same instalments that day.
    const again = await post<ApiReminderRun>('accountant', '/fees/reminders', {
      studentIds: [students.bharat],
      paid: true,
    })
    expect(again.body).toMatchObject({ id: null, accounts: 0, skipped: { already_today: 1, not_reachable: 0 } })
    expect(await logged('fee_reminder', logs)).toHaveLength(1)
  })

  it('a paid message that does not go to a family without the app leaves them unreminded', async () => {
    at('2026-10-15')
    // The plan had the message; the cap is at nothing when it is sent.
    await setMessaging(['whatsapp'], 0)
    const sent: string[] = []
    const { run } = await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      sendReminders(
        scope,
        { enqueue: recordingEnqueue([]) },
        {
          studentIds: [students.bharat],
          paid: true,
          paidUsable: true,
          today: '2026-10-15',
          now: p.h.runtime.clock.now(),
          actor: { userId: null, name: 'Reports Test' },
          estimatedPaise: 0,
        },
      ),
    )
    expect(run.accounts).toBe(1)
    expect((await reminders('2026-10-15')).length).toBe(3)
    const result = await dispatchReminders(pricedDeps(sent), p.h.a.id, run.id!)
    expect(result).toMatchObject({ messages: 1, delivered: 0, unreached: 1 })
    expect(sent).toEqual([])
    // Nobody was told: no row stays, so he isn't shown as reminded and can be reminded when the cap allows.
    expect(await reminders('2026-10-15')).toEqual([])
    await setMessaging(['whatsapp'], 1_000_000)
    const retry = await post<ApiReminderRun>('accountant', '/fees/reminders', {
      studentIds: [students.bharat],
      paid: true,
    })
    expect(retry.body).toMatchObject({ accounts: 1, paidFamilies: 1 })
    await setMessaging([])
  })

  it('a message the provider may have taken (a failure, not a hold) keeps the family as reminded', async () => {
    at('2026-10-16')
    await setMessaging(['whatsapp'], 1_000_000)
    const failing: ReminderDeps = {
      ...pricedDeps([]),
      gateway: new MessageGateway({
        db: p.h.appDb,
        transport: pricedTransport(0, []),
        channelTransports: {
          whatsapp: {
            live: false,
            quotePaise: () => 25,
            transmit: async () => {
              throw new Error('provider timed out')
            },
          },
        },
        log: p.h.runtime.deps.log,
        now: () => p.h.runtime.clock.now(),
        recipientKey: p.h.runtime.deps.messaging.recipientKey,
      }),
    }
    const { run } = await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      sendReminders(
        scope,
        { enqueue: recordingEnqueue([]) },
        {
          studentIds: [students.bharat],
          paid: true,
          today: '2026-10-16',
          now: p.h.runtime.clock.now(),
          actor: { userId: null, name: 'Reports Test' },
          estimatedPaise: 0,
        },
      ),
    )
    const before = await loggedIds()
    const result = await dispatchReminders(failing, p.h.a.id, run.id!)
    expect(result).toMatchObject({ messages: 1, delivered: 0, unreached: 0 })
    expect(await logged('fee_reminder', before)).toEqual([{ channel: 'whatsapp', status: 'failed', billed: 0 }])
    // The rows stay (never a second message on a guess): a second send today sends nothing.
    expect(await reminders('2026-10-16')).toHaveLength(3)
    const again = await post<ApiReminderRun>('accountant', '/fees/reminders', {
      studentIds: [students.bharat],
      paid: true,
    })
    expect(again.body).toMatchObject({ accounts: 0, skipped: { already_today: 1 } })
    await setMessaging([])
  })
})

describe('an online payment (Prompt 19) in the reports', { timeout: 60_000 }, () => {
  it('counts like any receipt: by mode and head, in day-end’s total, the register (as an online receipt) and Tally', async () => {
    at('2026-10-19')
    const admin = await as('admin')
    const connected = await admin.request(
      'PUT',
      '/api/v1/settings/payment-gateway/test',
      { provider: 'simulated', enabled: true },
      key(),
    )
    expect(connected.status, JSON.stringify(connected.body)).toBe(200)
    await collect({ studentId: students.asha, amountPaise: rupees(500), mode: 'cash' })
    // Asha's father pays ₹1,000 by UPI through the gateway; the webhook records it.
    const parent = await p.asParent()
    const order = await parent.request<{ order: { id: string }; checkout: { url: string } }>(
      'POST',
      '/api/v1/fees/online/orders',
      { studentId: students.asha, amountPaise: rupees(1_000) },
      key(),
    )
    expect(order.status, JSON.stringify(order.body)).toBe(201)
    const paid = await p.h.app.request(
      `/api/sim-gateway/pay${order.body.checkout.url.slice(order.body.checkout.url.indexOf('?'))}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ outcome: 'success', method: 'upi' }),
      },
    )
    expect(paid.status).toBe(200)
    const online = await q<{ receipt_no: string; channel: string; mode: string }>(
      `SELECT r.receipt_no, fp.channel, fp.mode FROM fee_payments fp JOIN fee_receipts r ON r.payment_id = fp.id
        WHERE fp.school_id = $1 AND fp.channel = 'online'`,
      [p.h.a.id],
    )
    expect(online).toHaveLength(1)
    expect(online[0]).toMatchObject({ channel: 'online', mode: 'upi' })

    const day = await ok<ApiDayEnd>('accountant', '/fees/day-end')
    const report = await ok<ApiCollectionReport>(
      'accountant',
      '/fees/reports/collections?from=2026-10-19&to=2026-10-19',
    )
    expect(day.totals).toMatchObject({ totalPaise: rupees(1_500), onlinePaise: rupees(1_000), onlineCount: 1 })
    expect(report.days).toHaveLength(1)
    expect(report.days[0]).toMatchObject({ count: 2, totalPaise: day.totals.totalPaise })
    for (const m of day.totals.byMode) expect(report.days[0]!.byMode[m.mode], m.mode).toBe(m.amountPaise)
    expect(report.byMode).toEqual([
      { key: 'cash', count: 1, amountPaise: rupees(500) },
      { key: 'upi', count: 1, amountPaise: rupees(1_000) },
    ])
    expect(report.byHead.reduce((sum, h) => sum + h.amountPaise, 0)).toBe(rupees(1_500))
    expect((await ok<ApiFeeSummary>('accountant', '/fees/summary')).collectedTodayPaise).toBe(rupees(1_500))

    const range = { from: '2026-10-19', to: '2026-10-19' }
    const register = cells((await exportFile(await as('accountant'), { kind: 'receipts', ...range })).text)
    const line = register.find((l) => l[0] === online[0]!.receipt_no)!
    // Mode, channel, the gateway's payment id as its reference; taken by "Online payment", not a member of staff.
    expect([line[5], line[6]]).toEqual(['UPI', 'Online'])
    expect(line[7]).not.toBe('')
    expect(line.at(-1)).toBe('Online payment')
    expect(register.at(-1)![9]).toBe('1500.00')
    const tally = (await exportFile(await as('accountant'), { kind: 'tally', ...range })).text
    const voucher = tally
      .split('<VOUCHER ')
      .find((v) => v.includes(`<VOUCHERNUMBER>${online[0]!.receipt_no}</VOUCHERNUMBER>`))!
    expect(voucher).toContain('<PARTYLEDGERNAME>School Bank Account</PARTYLEDGERNAME>')
    expect(voucher).toContain('Online UPI')
    const amounts = [...voucher.matchAll(/<AMOUNT>(-?\d+\.\d\d)<\/AMOUNT>/g)].map((m) => Math.round(Number(m[1]) * 100))
    expect(amounts.reduce((sum, a) => sum + a, 0)).toBe(0)
    // Dues still add up to the ledger with an online payment in it.
    const out = await ok<ApiOutstandingReport>('accountant', '/fees/reports/outstanding')
    expect(out.totals.duePaise - out.totals.creditPaise).toBe(await ledgerTotal(p.h.a.id))
  })
})

describe('school B', { timeout: 30_000 }, () => {
  it('sees only its own figures, and can neither remind nor export A’s students', async () => {
    const page = await ok<ApiDefaultersPage>('adminB', '/fees/defaulters')
    // B's four students owe their own three terms; none of them is A's.
    expect(page.totals).toMatchObject({ students: 4, overduePaise: rupees(120_000) })
    const mine = new Set(Object.values(admission))
    expect(page.items.some((d) => mine.has(d.student.admissionNo))).toBe(false)
    expect(page.items.every((d) => d.lastReminder === null)).toBe(true)
    const summary = await ok<ApiFeeSummary>('adminB', '/fees/summary')
    expect(summary).toMatchObject({ collectedTodayPaise: 0, collectedThisYearPaise: 0, outstandingStudents: 4 })
    const collections = await ok<ApiCollectionReport>('adminB', '/fees/reports/collections')
    expect(collections).toMatchObject({ count: 0, totalPaise: 0, cancelledCount: 0, refundedPaise: 0 })
    for (const path of ['cancelled-receipts', 'cheques', 'refunds']) {
      expect((await ok<{ rows: unknown[] }>('adminB', `/fees/reports/${path}`)).rows, path).toEqual([])
    }

    const estimate = await post<ApiReminderEstimate>('adminB', '/fees/reminders/estimate', { studentIds: everyone() })
    expect(estimate.body).toMatchObject({ accounts: 0, skipped: { no_account: 4 }, overduePaise: 0 })
    const before = (await q(`SELECT 1 FROM fee_reminders`)).length
    const sent = await post<ApiReminderRun>('adminB', '/fees/reminders', { studentIds: everyone() })
    expect(sent.body).toMatchObject({ id: null, accounts: 0, skipped: { no_account: 4 } })
    expect((await q(`SELECT 1 FROM fee_reminders`)).length).toBe(before)

    const file = await exportFile(await as('adminB'), { kind: 'receipts' })
    expect(file.status).toBe(200)
    expect(cells(file.text)).toHaveLength(2)
    const dues = await exportFile(await as('adminB'), { kind: 'dues_by_student' })
    for (const adm of mine) expect(dues.text).not.toContain(adm)
    // B's export is audited in B, never in A.
    const [{ n }] = await q<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log WHERE school_id = $1 AND action = 'fee_report.export'`,
      [p.h.b.id],
    )
    expect(n).toBe(2)
  })
})

describe(
  'the channel a reminder goes on (the principal’s "Send in app" / "Send on WhatsApp")',
  { timeout: 60_000 },
  () => {
    const runs = async () =>
      Number(
        (await q<{ n: string }>(`SELECT count(*) AS n FROM fee_reminder_runs WHERE school_id = $1`, [p.h.a.id]))[0]!.n,
      )

    it('says which channels can be used: WhatsApp is not connected while no provider is wired', async () => {
      await setMessaging(['whatsapp', 'sms'])
      expect(await ok<ApiReminderChannels>('principal', '/fees/reminders/channels')).toEqual({
        app: 'available',
        whatsapp: 'not_connected',
      })
      expect(await ok<ApiReminderChannels>('accountant', '/fees/reminders/channels')).toMatchObject({
        whatsapp: 'not_connected',
      })
      for (const person of ['teacher', 'counsellor', 'frontOffice'] as const) {
        expect((await get(person, '/fees/reminders/channels')).status, person).toBe(403)
      }
      expect((await (await p.asParent()).get('/api/v1/fees/reminders/channels')).status).toBe(403)
      await setMessaging([])
    })

    it('refuses "whatsapp" with channel_not_configured, writing nothing; refuses an unknown channel', async () => {
      at('2026-10-26')
      await setMessaging(['whatsapp', 'sms'])
      const before = await runs()
      const since = await loggedIds()
      const estimate = await post('principal', '/fees/reminders/estimate', {
        studentIds: everyone(),
        channel: 'whatsapp',
      })
      expect(estimate.status, JSON.stringify(estimate.body)).toBe(409)
      expect(estimate.body).toMatchObject({
        error: { code: 'channel_not_configured', details: { channel: 'whatsapp', state: 'not_connected' } },
      })
      const sent = await post('principal', '/fees/reminders', { studentIds: everyone(), channel: 'whatsapp' })
      expect(sent.status, JSON.stringify(sent.body)).toBe(409)
      expect(sent.body).toMatchObject({ error: { code: 'channel_not_configured' } })
      for (const body of [
        { studentIds: everyone(), channel: 'sms' },
        { studentIds: everyone(), channel: 'app', paid: true },
      ]) {
        const bad = await post('principal', '/fees/reminders', body)
        expect(bad.status, JSON.stringify(body)).toBe(400)
        expect(bad.body).toMatchObject({ error: { code: 'validation_failed' } })
      }
      expect(await runs()).toBe(before)
      expect(await reminders('2026-10-26')).toEqual([])
      expect(await logged('fee_reminder', since)).toEqual([])
      await setMessaging([])
    })

    it('"app" is the app and push only, even where the school has WhatsApp and SMS on', async () => {
      at('2026-10-27')
      await setMessaging(['whatsapp', 'sms'])
      const since = await loggedIds()
      const estimate = await post<ApiReminderEstimate>('principal', '/fees/reminders/estimate', {
        studentIds: everyone(),
        channel: 'app',
      })
      expect(estimate.status, JSON.stringify(estimate.body)).toBe(200)
      expect(estimate.body).toMatchObject({ whatsapp: 0, sms: 0, estimatedPaise: 0 })
      const sent = await post<ApiReminderRun>('principal', '/fees/reminders', {
        studentIds: everyone(),
        channel: 'app',
      })
      expect(sent.status, JSON.stringify(sent.body)).toBe(201)
      expect(sent.body).toMatchObject({ paidFamilies: 0, estimatedPaise: 0 })
      expect(sent.body.accounts).toBe(estimate.body.accounts)
      expect((await reminders('2026-10-27')).every((r) => r.channel === 'app')).toBe(true)
      expect((await logged('fee_reminder', since)).filter((m) => m.channel !== 'push')).toEqual([])
      await setMessaging([])
    })
  },
)
