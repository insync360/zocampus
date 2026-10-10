// Reimbursement claims (Prompt 28; PRD HR-2), end to end against Postgres: the bill's upload through a signed link
// (type and size limits, a key inside the school and under the claimant), submitting, who decides (never their own),
// the payout (with a month's salary, or separately), what payroll reads and settles, who may open a bill, the bells,
// and school B never reaching school A's claims.
//
// School A (people harness): T-001 (teacher), T-002 (the other teacher), P-001 (principal), N-001 (admin); the
// accountant has no staff record. The clock is fixed at Friday 2 October 2026, 10:00 IST.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ApiClaim, ApiMyClaims, ClaimReceiptTicket } from '@shared/hr'
import type { Page } from '@shared/people'
import { withSchool } from '../../db/school-scope'
import { claimsForPayroll, settlePayrollClaims } from '../../hr/claims'
import { uuidv7 } from '../../lib/uuid'
import type { Browser } from './auth-harness'
import { createPeopleHarness, type PeopleHarness, type Person } from './people-harness'

let p: PeopleHarness

const TODAY = '2026-10-02'
const CLAIMS = '/api/v1/hr/claims'
const PDF = Buffer.from('%PDF-1.4 auto fare bill')

beforeAll(async () => {
  p = await createPeopleHarness()
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const key = () => ({ headers: { 'idempotency-key': p.key() } })
type Refusal = { error: { code: string; message: string; details?: { reason?: string } & Record<string, unknown> } }

const file = (overrides: Record<string, unknown> = {}) => ({
  fileName: 'auto-receipt.pdf',
  contentType: 'application/pdf',
  sizeBytes: PDF.length,
  ...overrides,
})

/** Asks for a ticket and uploads the bill; returns what a claim names. */
async function upload(b: Browser, bytes: Buffer = PDF, name = 'auto-receipt.pdf') {
  const ticket = await b.post<ClaimReceiptTicket>(
    `${CLAIMS}/receipt-uploads`,
    file({ fileName: name, sizeBytes: bytes.length }),
  )
  expect(ticket.status, JSON.stringify(ticket.body)).toBe(201)
  const put = await p.h.app.request(ticket.body.url, {
    method: 'PUT',
    headers: ticket.body.headers,
    body: new Uint8Array(bytes),
  })
  expect(put.status).toBe(200)
  return { uploadId: ticket.body.uploadId, ...file({ fileName: name, sizeBytes: bytes.length }) }
}

async function submit(who: Person, body: Record<string, unknown> = {}, expected = 201) {
  const b = await p.as(who)
  const r = await b.post<ApiClaim & Refusal>(
    CLAIMS,
    {
      type: 'travel',
      amountPaise: 64_000,
      expenseDate: '2026-09-28',
      description: 'Auto fare to the olympiad',
      ...body,
    },
    key(),
  )
  expect(r.status, JSON.stringify(r.body)).toBe(expected)
  return r.body
}

const act = async (who: Person, path: string, body: unknown, expected = 200) => {
  const r = await (await p.as(who)).post<ApiClaim & Refusal>(`${CLAIMS}/${path}`, body, key())
  expect(r.status, `${who} ${path} ${JSON.stringify(r.body)}`).toBe(expected)
  return r.body
}

async function notices(who: string) {
  const { rows } = await p.h.db.pool.query<{ title_key: string; title_vars: Record<string, string>; link: string }>(
    `SELECT n.title_key, n.title_vars, n.link FROM notifications n JOIN users u ON u.id = n.user_id
      WHERE u.email = $1 AND n.school_id = $2 ORDER BY n.ctid`,
    [`${who}@people.example`, p.h.a.id],
  )
  return rows
}

async function audits(entityId: string) {
  const { rows } = await p.h.db.pool.query<{ action: string; after: Record<string, unknown> }>(
    `SELECT action, after FROM audit_log WHERE entity_id = $1 ORDER BY occurred_at, id`,
    [entityId],
  )
  return rows
}

let first: ApiClaim

describe('the bill', () => {
  it('only a PDF or a photo of at most 10 MB gets an upload link', async () => {
    const teacher = await p.as('teacher')
    const ask = (body: Record<string, unknown>) => teacher.post<Refusal>(`${CLAIMS}/receipt-uploads`, body)
    expect((await ask(file({ contentType: 'application/zip' }))).status).toBe(400)
    expect((await ask(file({ contentType: 'text/html', fileName: 'bill.html' }))).status).toBe(400)
    expect((await ask(file({ contentType: 'image/svg+xml' }))).status).toBe(400)
    expect((await ask(file({ sizeBytes: 10 * 1024 * 1024 + 1 }))).status).toBe(400)
    expect((await ask(file({ sizeBytes: 0 }))).status).toBe(400)
    expect((await ask(file({ fileName: '../../etc/passwd' }))).status).toBe(400)
    expect((await ask(file({ fileName: 'a\\b.pdf' }))).status).toBe(400)
    expect((await ask(file({ sizeBytes: 10 * 1024 * 1024, contentType: 'image/jpeg' }))).status).toBe(201)
    // A parent has no claims; staff without a staff record have nobody to claim for.
    expect((await (await p.asParent()).post(`${CLAIMS}/receipt-uploads`, file())).status).toBe(403)
    expect((await (await p.as('accountant')).post(`${CLAIMS}/receipt-uploads`, file())).status).toBe(403)
  })

  it('the link takes only the file it was made for', async () => {
    const teacher = await p.as('teacher')
    const ticket = await teacher.post<ClaimReceiptTicket>(`${CLAIMS}/receipt-uploads`, file())
    const wrongSize = await p.h.app.request(ticket.body.url, {
      method: 'PUT',
      headers: ticket.body.headers,
      body: new Uint8Array(Buffer.concat([PDF, Buffer.from('more')])),
    })
    expect(wrongSize.status).toBeGreaterThanOrEqual(400)
    const wrongType = await p.h.app.request(ticket.body.url, {
      method: 'PUT',
      headers: { ...ticket.body.headers, 'content-type': 'text/html' },
      body: new Uint8Array(PDF),
    })
    expect(wrongType.status).toBeGreaterThanOrEqual(400)
  })
})

describe('submitting', () => {
  it('a staff member submits a claim with its bill: numbered, in paise, with the key inside the school', async () => {
    const teacher = await p.as('teacher')
    const receipt = await upload(teacher)
    first = (await submit('teacher', { receipt })) as ApiClaim
    expect(first).toMatchObject({
      number: 'CLM-0001',
      type: 'travel',
      amountPaise: 64_000,
      expenseDate: '2026-09-28',
      description: 'Auto fare to the olympiad',
      receipt: { fileName: 'auto-receipt.pdf', contentType: 'application/pdf', sizeBytes: PDF.length },
      status: 'submitted',
      submittedOn: TODAY,
      decidedBy: null,
      payout: null,
      paidOn: null,
    })
    expect(first.staff).toMatchObject({ id: p.staffIds.teacher, employeeId: 'T-001' })
    // The response never carries the storage key.
    expect(JSON.stringify(first)).not.toContain('schools/')
    const { rows } = await p.h.db.pool.query<{ receipt_key: string }>(
      `SELECT receipt_key FROM staff_claims WHERE id = $1`,
      [first.id],
    )
    expect(rows[0]!.receipt_key).toBe(
      `schools/${p.h.a.id}/claims/${p.staffIds.teacher}/${receipt.uploadId}/auto-receipt.pdf`,
    )
    const entries = await audits(first.id)
    expect(entries.map((e) => e.action)).toEqual(['staff_claim.submit'])
    expect(entries[0]!.after).toMatchObject({ number: 'CLM-0001', amountRupees: 640, bill: 'auto-receipt.pdf' })
  })

  it('tells the people who decide, with the amount as the app writes money', async () => {
    for (const who of ['principal', 'admin']) {
      const got = await notices(who)
      expect(got.map((n) => n.title_key)).toEqual(['notice.claim'])
      expect(got[0]!.title_vars).toMatchObject({ amount: '₹640' })
    }
    expect((await notices('principal'))[0]!.link).toBe('/staff')
    expect((await notices('admin'))[0]!.link).toBe('/admin/hr?tab=claims')
    expect(await notices('teacher')).toEqual([])
  })

  it('a bill that did not arrive, does not match, or is someone else’s upload is refused', async () => {
    const teacher = await p.as('teacher')
    const ticket = await teacher.post<ClaimReceiptTicket>(`${CLAIMS}/receipt-uploads`, file())
    // Never uploaded.
    await submit('teacher', { receipt: { uploadId: ticket.body.uploadId, ...file() } }, 409)
    const receipt = await upload(teacher)
    // Described as something else.
    await submit('teacher', { receipt: { ...receipt, sizeBytes: 3 } }, 400)
    await submit('teacher', { receipt: { ...receipt, contentType: 'image/png' } }, 400)
    await submit('teacher', { receipt: { ...receipt, contentType: 'application/zip' } }, 400)
    // Another person naming the teacher's upload: the key is rebuilt under the claimant, so it isn't there.
    await submit('otherTeacher', { receipt }, 409)
    // One bill backs one claim: the upload that CLM-0001 already carries can't be claimed again.
    const { rows: carried } = await p.h.db.pool.query<{ receipt_key: string }>(
      `SELECT receipt_key FROM staff_claims WHERE id = $1`,
      [first.id],
    )
    const usedUpload = carried[0]!.receipt_key.split('/')[4]!
    const again = (await submit('teacher', { receipt: { uploadId: usedUpload, ...file() } }, 409)) as Refusal
    expect(again.error.details?.reason).toBe('receipt_reused')
    // An upload id that isn't one.
    await submit('teacher', { receipt: { ...receipt, uploadId: '../../x' } }, 400)
    const mine = await teacher.get<ApiMyClaims>(`${CLAIMS}/me`)
    expect(mine.body.items.map((c) => c.number)).toEqual(['CLM-0001'])
  })

  it('amounts are whole paise within bounds; an expense is not dated ahead', async () => {
    await submit('teacher', { amountPaise: 0 }, 400)
    await submit('teacher', { amountPaise: -500 }, 400)
    await submit('teacher', { amountPaise: 640.5 }, 400)
    await submit('teacher', { amountPaise: 1_000_000_01 }, 400)
    await submit('teacher', { expenseDate: '2026-10-03' }, 400)
    // An expense is claimed within a year.
    const old = (await submit('teacher', { expenseDate: '2025-10-01' }, 400)) as Refusal
    expect(old.error.details?.reason).toBe('expense_too_old')
    await submit('teacher', { expenseDate: '2015-06-01' }, 400)
    await submit('teacher', { description: '  ' }, 400)
    await submit('teacher', { type: 'meals' }, 400)
    // A bill is optional; paise are kept exactly.
    const second = (await submit('otherTeacher', {
      type: 'other',
      amountPaise: 125_050,
      description: 'Graph paper',
    })) as ApiClaim
    expect(second).toMatchObject({ number: 'CLM-0002', amountPaise: 125_050, receipt: null })
    expect((await notices('principal')).at(-1)!.title_vars).toMatchObject({ amount: '₹1,250.50' })
  })

  it('two claims at once get two numbers', async () => {
    const [a, b] = await Promise.all([
      submit('teacher', { description: 'Bus fare' }),
      submit('otherTeacher', { description: 'Chalk' }),
    ])
    expect([(a as ApiClaim).number, (b as ApiClaim).number].sort()).toEqual(['CLM-0003', 'CLM-0004'])
  })

  it('a replay with the same key makes one claim', async () => {
    const b = await p.as('principal')
    const headers = key()
    const body = { type: 'other', amountPaise: 90_000, expenseDate: '2026-09-30', description: 'Workshop fee' }
    const one = await b.post<ApiClaim>(CLAIMS, body, headers)
    const again = await b.post<ApiClaim>(CLAIMS, body, headers)
    expect([one.status, again.status]).toEqual([201, 201])
    expect(again.body.id).toBe(one.body.id)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
  })
})

describe('who reads claims', () => {
  it('a person reads their own; HR reads everyone’s, waiting first; others are refused', async () => {
    const mine = await (await p.as('otherTeacher')).get<ApiMyClaims>(`${CLAIMS}/me`)
    expect(mine.status).toBe(200)
    expect(mine.body.staff.employeeId).toBe('T-002')
    expect(mine.body.items.every((c) => c.staff.id === p.staffIds.otherTeacher)).toBe(true)
    expect(mine.body.items).toHaveLength(2)
    for (const who of ['admin', 'principal', 'accountant'] as const) {
      const all = await (await p.as(who)).get<Page<ApiClaim>>(`${CLAIMS}?limit=100`)
      expect(all.status, who).toBe(200)
      expect(all.body.total).toBe(5)
    }
    for (const who of ['teacher', 'counsellor', 'frontOffice'] as const) {
      expect((await (await p.as(who)).get(CLAIMS)).status, who).toBe(403)
    }
    expect((await (await p.asParent()).get(CLAIMS)).status).toBe(403)
    expect((await (await p.asParent()).get(`${CLAIMS}/me`)).status).toBe(403)
    const filtered = await (await p.as('admin')).get<Page<ApiClaim>>(`${CLAIMS}?staffId=${p.staffIds.teacher}`)
    expect(filtered.body.items.map((c) => c.number).sort()).toEqual(['CLM-0001', 'CLM-0003'])
  })

  it('the bill opens for its claimant and for HR, through a short-lived link; nobody else', async () => {
    const link = await (await p.as('teacher')).get<{ url: string; expiresAt: string }>(`${CLAIMS}/${first.id}/receipt`)
    expect(link.status, JSON.stringify(link.body)).toBe(200)
    const got = await p.h.app.request(link.body.url)
    expect(got.status).toBe(200)
    expect(Buffer.from(await got.arrayBuffer()).equals(PDF)).toBe(true)
    for (const who of ['admin', 'principal', 'accountant'] as const) {
      expect((await (await p.as(who)).get(`${CLAIMS}/${first.id}/receipt`)).status, who).toBe(200)
    }
    // Another teacher, the counsellor and a parent: refused, whether or not the claim exists.
    for (const who of ['otherTeacher', 'counsellor', 'frontOffice'] as const) {
      expect((await (await p.as(who)).get(`${CLAIMS}/${first.id}/receipt`)).status, who).toBe(403)
      expect((await (await p.as(who)).get(`${CLAIMS}/${uuidv7()}/receipt`)).status, who).toBe(403)
    }
    expect((await (await p.asParent()).get(`${CLAIMS}/${first.id}/receipt`)).status).toBe(403)
    // A claim without a bill has none to open.
    const all = await (await p.as('admin')).get<Page<ApiClaim>>(`${CLAIMS}?limit=100`)
    const bare = all.body.items.find((c) => c.receipt === null)!
    expect((await (await p.as('admin')).get(`${CLAIMS}/${bare.id}/receipt`)).status).toBe(404)
    expect((await (await p.as('admin')).get(`${CLAIMS}/${uuidv7()}/receipt`)).status).toBe(404)
  })
})

describe('deciding', () => {
  it("a teacher, the accountant and a parent can't decide a claim", async () => {
    for (const who of ['teacher', 'otherTeacher', 'accountant', 'counsellor'] as const) {
      await act(who, `${first.id}/decision`, { decision: 'approved' }, 403)
    }
    const parent = await p.asParent()
    expect((await parent.post(`${CLAIMS}/${first.id}/decision`, { decision: 'approved' }, key())).status).toBe(403)
  })

  it('the principal approves: audited, and the claimant is told', async () => {
    const approved = (await act('principal', `${first.id}/decision`, { decision: 'approved' })) as ApiClaim
    expect(approved).toMatchObject({ status: 'approved', decidedOn: TODAY, payout: null, note: null })
    expect(approved.decidedBy).toMatchObject({ staffId: p.staffIds.principal })
    expect((await audits(first.id)).map((e) => e.action)).toEqual(['staff_claim.submit', 'staff_claim.approve'])
    const told = await notices('teacher')
    expect(told.map((n) => [n.title_key, n.link])).toEqual([['notice.claimApproved', '/staff/me?tab=claims']])
    expect(told[0]!.title_vars).toEqual({ number: 'CLM-0001', amount: '₹640' })
  })

  it('a decision is made once', async () => {
    const r = (await act('admin', `${first.id}/decision`, { decision: 'rejected', note: 'Late' }, 409)) as Refusal
    expect(r.error.details).toMatchObject({ reason: 'already_decided', status: 'approved' })
  })

  it('a rejection carries its reason to the claimant', async () => {
    const all = await (await p.as('admin')).get<Page<ApiClaim>>(`${CLAIMS}?staffId=${p.staffIds.otherTeacher}`)
    const claim = all.body.items.find((c) => c.number === 'CLM-0002')!
    const rejected = (await act('admin', `${claim.id}/decision`, {
      decision: 'rejected',
      note: "Covered by the school's training budget",
    })) as ApiClaim
    expect(rejected).toMatchObject({ status: 'rejected', note: "Covered by the school's training budget" })
    expect((await notices('otherteacher')).map((n) => n.title_key)).toEqual(['notice.claimRejected'])
    // A rejected claim is never paid.
    const pay = (await act('accountant', `${claim.id}/payout`, { method: 'separate' }, 409)) as Refusal
    expect(pay.error.details?.reason).toBe('not_approved')
  })

  it('nobody decides their own claim: the principal’s goes to the admin', async () => {
    const mine = await (await p.as('principal')).get<ApiMyClaims>(`${CLAIMS}/me`)
    const own = mine.body.items[0]!
    const r = (await act('principal', `${own.id}/decision`, { decision: 'approved' }, 403)) as Refusal
    expect(r.error.details?.reason).toBe('own_claim')
    const approved = (await act('admin', `${own.id}/decision`, { decision: 'approved' })) as ApiClaim
    expect(approved.status).toBe('approved')
    // The row itself refuses it too.
    await expect(
      p.h.db.pool.query(`UPDATE staff_claims SET decided_by_staff_id = staff_id WHERE id = $1`, [own.id]),
    ).rejects.toThrow(/staff_claims_not_own_decision/)
  })

  it('two decisions at once: one stands', async () => {
    const claim = (await submit('teacher', { description: 'Lab kits' })) as ApiClaim
    const [principal, admin] = [await p.as('principal'), await p.as('admin')]
    const results = await Promise.all([
      principal.post<ApiClaim & Refusal>(`${CLAIMS}/${claim.id}/decision`, { decision: 'approved' }, key()),
      admin.post<ApiClaim & Refusal>(`${CLAIMS}/${claim.id}/decision`, { decision: 'rejected' }, key()),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
  })
})

describe('paying', () => {
  it('only the office that runs payroll pays: not the principal, not a teacher', async () => {
    for (const who of ['principal', 'teacher', 'counsellor'] as const) {
      await act(who, `${first.id}/payout`, { method: 'separate' }, 403)
    }
  })

  it('"pay with payroll" sets the month and leaves the claim approved: ready for that run', async () => {
    // A month whose payroll has passed is refused.
    await act('accountant', `${first.id}/payout`, { method: 'payroll', payrollMonth: '2026-09' }, 400)
    await act('accountant', `${first.id}/payout`, { method: 'payroll', payrollMonth: '2026-1' }, 400)
    const set = (await act('accountant', `${first.id}/payout`, {
      method: 'payroll',
      payrollMonth: '2026-10',
    })) as ApiClaim
    expect(set).toMatchObject({ status: 'approved', payout: 'payroll', payrollMonth: '2026-10', paidOn: null })
    const ready = await (await p.as('accountant')).get<Page<ApiClaim>>(`${CLAIMS}?payrollMonth=2026-10&status=approved`)
    expect(ready.body.items.map((c) => [c.number, c.amountPaise])).toEqual([['CLM-0001', 64_000]])
    expect((await audits(first.id)).map((e) => e.action)).toEqual([
      'staff_claim.submit',
      'staff_claim.approve',
      'staff_claim.payout',
    ])
    // Nothing is said to the claimant until it is paid.
    expect((await notices('teacher')).map((n) => n.title_key)).not.toContain('notice.claimPaid')
  })

  it('payroll reads the month’s claims and marks them paid, once; another month’s claims wait for their own run', async () => {
    // A second claim, approved and set for November's payroll, then moved to December: the payout can be chosen again
    // until it is paid.
    const later = (await submit('otherTeacher', { description: 'Sports meet travel', amountPaise: 30_000 })) as ApiClaim
    await act('principal', `${later.id}/decision`, { decision: 'approved' })
    await act('accountant', `${later.id}/payout`, { method: 'payroll', payrollMonth: '2026-11' })
    const moved = (await act('accountant', `${later.id}/payout`, {
      method: 'payroll',
      payrollMonth: '2026-12',
    })) as ApiClaim
    expect(moved).toMatchObject({ status: 'approved', payout: 'payroll', payrollMonth: '2026-12' })
    expect(await withSchool(p.h.appDb, p.h.a.id, (scope) => claimsForPayroll(scope, '2026-11'))).toEqual([])
    const ready = await withSchool(p.h.appDb, p.h.a.id, (scope) => claimsForPayroll(scope, '2026-10'))
    expect(ready.map((c) => c.number)).toEqual(['CLM-0001'])
    const actor = { userId: uuidv7(), name: 'Payroll run' }
    const clock = p.h.runtime.deps.clock
    const paid = await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      settlePayrollClaims(scope, clock, '2026-10', '2026-10-31', actor),
    )
    expect(paid.map((c) => [c.number, c.status, c.payout, c.paidOn])).toEqual([
      ['CLM-0001', 'paid', 'payroll', '2026-10-31'],
    ])
    const again = await withSchool(p.h.appDb, p.h.a.id, (scope) =>
      settlePayrollClaims(scope, clock, '2026-10', '2026-10-31', actor),
    )
    expect(again).toEqual([])
    // December's claim was not touched by October's run; paid separately instead, it leaves December's list.
    const december = await withSchool(p.h.appDb, p.h.a.id, (scope) => claimsForPayroll(scope, '2026-12'))
    expect(december.map((c) => [c.id, c.status])).toEqual([[later.id, 'approved']])
    const separately = (await act('accountant', `${later.id}/payout`, { method: 'separate' })) as ApiClaim
    expect(separately).toMatchObject({ status: 'paid', payout: 'separate', payrollMonth: null, paidOn: TODAY })
    expect(await withSchool(p.h.appDb, p.h.a.id, (scope) => claimsForPayroll(scope, '2026-12'))).toEqual([])
    // Paid: no second payout.
    const r = (await act('accountant', `${first.id}/payout`, { method: 'separate' }, 409)) as Refusal
    expect(r.error.details?.reason).toBe('not_approved')
  })

  it('"pay separately" pays now, with a reference; the claimant is told', async () => {
    const mine = await (await p.as('principal')).get<ApiMyClaims>(`${CLAIMS}/me`)
    const claim = mine.body.items[0]!
    // Not dated ahead, and not before the claim was made (it was submitted today).
    await act('admin', `${claim.id}/payout`, { method: 'separate', paidOn: '2026-10-03' }, 400)
    await act('admin', `${claim.id}/payout`, { method: 'separate', paidOn: '2026-10-01' }, 400)
    const paid = (await act('admin', `${claim.id}/payout`, {
      method: 'separate',
      paidOn: TODAY,
      reference: 'NEFT 4471',
    })) as ApiClaim
    expect(paid).toMatchObject({
      status: 'paid',
      payout: 'separate',
      payrollMonth: null,
      paidOn: TODAY,
      paidReference: 'NEFT 4471',
    })
    expect((await audits(claim.id)).map((e) => e.action).at(-1)).toBe('staff_claim.pay')
    expect((await notices('principal')).map((n) => n.title_key)).toContain('notice.claimPaid')
  })

  it('nobody pays their own claim: the admin’s is paid by the accountant', async () => {
    const own = (await submit('admin', { description: 'Printer cartridge', amountPaise: 210_000 })) as ApiClaim
    await act('principal', `${own.id}/decision`, { decision: 'approved' })
    const refused = (await act('admin', `${own.id}/payout`, { method: 'separate' }, 403)) as Refusal
    expect(refused.error.details?.reason).toBe('own_claim')
    expect(((await act('accountant', `${own.id}/payout`, { method: 'separate' })) as ApiClaim).status).toBe('paid')
  })

  it('what was claimed can never be changed by the API’s role', async () => {
    const tryUpdate = (column: string, value: string) =>
      withSchool(p.h.appDb, p.h.a.id, ({ tx }) =>
        tx.execute(sql.raw(`UPDATE staff_claims SET ${column} = ${value} WHERE claim_no = 1`)),
      )
    await expect(tryUpdate('amount_paise', '1')).rejects.toThrow()
    await expect(tryUpdate('staff_id', 'staff_id')).rejects.toThrow()
    await expect(tryUpdate('receipt_key', "'schools/x/claims/y'")).rejects.toThrow()
    await expect(tryUpdate('description', "'x'")).rejects.toThrow()
    // A real school's claim is never deleted, whoever asks.
    await expect(p.h.db.pool.query(`DELETE FROM staff_claims WHERE school_id = $1`, [p.h.a.id])).rejects.toThrow(
      /permanent record/,
    )
    // A bill's key can only be inside its own school's claims prefix.
    await expect(
      p.h.db.pool.query(
        `UPDATE staff_claims SET receipt_key = 'schools/' || $2 || '/claims/x/y/z.pdf' WHERE school_id = $1 AND receipt_key IS NOT NULL`,
        [p.h.a.id, p.h.b.id],
      ),
    ).rejects.toThrow(/staff_claims_receipt_in_school/)
  })
})

describe('the demo school', () => {
  it('pays a claim made today separately, though its day is fixed in the past', async () => {
    // The demo school's day is 10 September 2026; a claim made through the API is stamped by the real clock (2 October
    // here). "Pay separately" dates the payment on the school's day and must not refuse it as before the claim.
    await p.h.db.pool.query(`UPDATE schools SET is_demo = true WHERE id = $1`, [p.h.a.id])
    try {
      const claim = (await submit('teacher', { description: 'Chart paper', expenseDate: '2026-09-09' })) as ApiClaim
      await act('principal', `${claim.id}/decision`, { decision: 'approved' })
      const paid = (await act('accountant', `${claim.id}/payout`, { method: 'separate' })) as ApiClaim
      expect(paid).toMatchObject({ status: 'paid', payout: 'separate', paidOn: '2026-09-10' })
      // Still never ahead of the school's day.
      const next = (await submit('teacher', { description: 'Markers', expenseDate: '2026-09-09' })) as ApiClaim
      await act('principal', `${next.id}/decision`, { decision: 'approved' })
      await act('accountant', `${next.id}/payout`, { method: 'separate', paidOn: '2026-10-02' }, 400)
    } finally {
      await p.h.db.pool.query(`UPDATE schools SET is_demo = false WHERE id = $1`, [p.h.a.id])
    }
  })
})

describe('school isolation', () => {
  it("school B never sees, decides, pays or opens school A's claims", async () => {
    const adminB = await p.as('adminB')
    expect((await adminB.get<Page<ApiClaim>>(CLAIMS)).body.items).toEqual([])
    expect((await adminB.post(`${CLAIMS}/${first.id}/decision`, { decision: 'approved' }, key())).status).toBe(404)
    expect((await adminB.post(`${CLAIMS}/${first.id}/payout`, { method: 'separate' }, key())).status).toBe(404)
    expect((await adminB.get(`${CLAIMS}/${first.id}/receipt`)).status).toBe(404)
    // School B's first claim starts its own numbering, under its own prefix.
    const receipt = await upload(adminB)
    const r = await adminB.post<ApiClaim>(
      CLAIMS,
      { type: 'other', amountPaise: 50_000, expenseDate: TODAY, description: 'Printer ink', receipt },
      key(),
    )
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    expect(r.body.number).toBe('CLM-0001')
    const { rows } = await p.h.db.pool.query<{ receipt_key: string }>(
      `SELECT receipt_key FROM staff_claims WHERE id = $1`,
      [r.body.id],
    )
    expect(rows[0]!.receipt_key.startsWith(`schools/${p.h.b.id}/claims/`)).toBe(true)
    // School A's admin can't name school B's upload: the key is rebuilt under A.
    await submit('admin', { receipt }, 409)
    expect((await (await p.as('admin')).get(`${CLAIMS}/${r.body.id}/receipt`)).status).toBe(404)
  })
})
