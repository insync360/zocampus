// The handover (Prompt 11; PRD PLAT-6) against Postgres: the platform team ticks the go-live checklist (owner only,
// audited, UAT or Handover only); the school's admin alone signs off once it is complete, which records the date and
// the signer, moves the school to Live through the lifecycle move and sets the billing start date; the database checks
// all of it again (sign_off_handover).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { HANDOVER_ITEMS, type HandoverView, type SignOffResponse } from '@shared/handover'
import type { PlatformSchoolDetail } from '@shared/platform'
import { withSchool } from '../../db/school-scope'
import { pgCode } from './leak/leak-checks'
import { createAuthHarness, type Harness } from './auth-harness'
import { idem, platformPeople, setState, staffSignIn, type PlatformPeople } from './platform-harness'

let h: Harness
let p: PlatformPeople
let admin: Awaited<ReturnType<typeof staffSignIn>>
let principal: Awaited<ReturnType<typeof staffSignIn>>
let teacher: Awaited<ReturnType<typeof staffSignIn>>

beforeAll(async () => {
  h = await createAuthHarness()
  p = await platformPeople(h)
  admin = await staffSignIn(h, h.a, 'N-001', ['admin'])
  principal = await staffSignIn(h, h.a, 'P-001', ['principal'])
  teacher = await staffSignIn(h, h.a, 'T-001', ['teacher'])
  await setState(h, h.a.id, 'handover')
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

const tick = (item: string, ticked = true, who = p.owner, school = h.a.id, note?: string) =>
  who.request<HandoverView>('PUT', `/api/platform/schools/${school}/handover/items/${item}`, { ticked, note }, idem())
const signOff = (who = admin.browser, confirmName = 'Auth School A') =>
  who.post<SignOffResponse>('/api/v1/handover/sign-off', { confirmName }, idem())

describe('the SQL mirror', () => {
  it('handover_items() lists the same items as shared/handover.ts', async () => {
    const { rows } = await h.db.pool.query('SELECT handover_items() AS items')
    expect(rows[0].items).toEqual([...HANDOVER_ITEMS])
  })
})

describe('the go-live checklist (platform)', () => {
  it('only an owner ticks it; each change is audited without the note', async () => {
    expect((await tick('data_verified', true, p.support)).status).toBe(403)
    const r = await tick('data_verified', true, p.owner, h.a.id, 'Checked with Ramesh (98450 22187)')
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.items[0]).toMatchObject({
      item: 'data_verified',
      ticked: true,
      tickedBy: { id: p.ownerId, name: 'Platform Owner' },
      note: 'Checked with Ramesh (98450 22187)',
    })
    expect(r.body.complete).toBe(false)
    const { rows } = await h.db.pool.query(
      `SELECT actor_id::text, before, after FROM platform_audit
        WHERE school_id = $1 AND action = 'school.handover_item_changed'`,
      [h.a.id],
    )
    expect(rows).toEqual([
      {
        actor_id: p.ownerId,
        before: { item: 'data_verified', ticked: false },
        after: { item: 'data_verified', ticked: true, hasNote: true },
      },
    ])
    expect(JSON.stringify(rows)).not.toContain('98450')
  })

  it('refuses an unknown item, a school outside UAT and Handover, and school sessions', async () => {
    expect((await tick('coffee_ordered')).status).toBe(400)
    expect((await tick('data_verified', true, p.owner, h.b.id)).status).toBe(409) // B is live
    expect((await tick('data_verified', true, admin.browser)).status).toBe(401)
  })
})

describe('the sign-off (school)', () => {
  it('the admin and the principal see the checklist and why they can’t sign yet; a teacher can’t see it', async () => {
    const asAdmin = await admin.browser.get<HandoverView>('/api/v1/handover')
    expect(asAdmin.status).toBe(200)
    expect(asAdmin.body).toMatchObject({ state: 'handover', complete: false })
    expect(asAdmin.body.problems).toEqual(['The platform team hasn’t ticked every item on the go-live checklist yet.'])
    // The school doesn't learn which platform team member ticked an item.
    expect(asAdmin.body.items[0]).toMatchObject({ ticked: true, tickedBy: null })
    const asPrincipal = await principal.browser.get<HandoverView>('/api/v1/handover')
    expect(asPrincipal.body.problems).toContain('Only the school’s admin can sign the handover.')
    expect((await teacher.browser.get('/api/v1/handover')).status).toBe(403)
  })

  it('is refused before the checklist is complete, and the platform can’t skip it with a transition', async () => {
    const early = await signOff()
    expect(early.status).toBe(409)
    expect(early.body).toMatchObject({ error: { code: 'conflict' } })
    const skip = await p.owner.post(`/api/platform/schools/${h.a.id}/transitions`, { to: 'live' }, idem())
    expect(skip.status).toBe(409)
    expect(skip.body).toMatchObject({ error: { code: 'transition_blocked' } })
    const { rows } = await h.db.pool.query('SELECT lifecycle_state FROM schools WHERE id = $1', [h.a.id])
    expect(rows[0].lifecycle_state).toBe('handover')
  })

  it('only the admin signs: the principal and the teacher get 403; the database refuses a non-admin too', async () => {
    for (const item of HANDOVER_ITEMS) expect((await tick(item)).status).toBe(200)
    expect((await signOff(principal.browser)).status).toBe(403)
    expect((await signOff(teacher.browser)).status).toBe(403)
    // Below the API: the principal's user id, as app_user in the school's own transaction.
    const refused = await withSchool(h.appDb, h.a.id, ({ tx }) =>
      tx.execute(`SELECT * FROM sign_off_handover('${h.a.id}', '${principal.userId}', 'r', now())` as never),
    ).catch((e: unknown) => e)
    expect(pgCode(refused)).toBe('42501')
    // And only as the transaction's own actor (Prompt 36, migration 0036): the admin's id while the principal acts.
    const asSomeoneElse = await withSchool(
      h.appDb,
      h.a.id,
      ({ tx }) => tx.execute(`SELECT * FROM sign_off_handover('${h.a.id}', '${admin.userId}', 'r', now())` as never),
      { userId: principal.userId, role: 'principal' },
    ).catch((e: unknown) => e)
    expect(pgCode(asSomeoneElse)).toBe('42501')
    // And never for another school than the transaction's.
    const elsewhere = await withSchool(h.appDb, h.b.id, ({ tx }) =>
      tx.execute(`SELECT * FROM sign_off_handover('${h.a.id}', '${admin.userId}', 'r', now())` as never),
    ).catch((e: unknown) => e)
    expect(pgCode(elsewhere)).toBe('42501')
  })

  it('a step back to UAT clears the checklist, so a sign-off never rests on ticks from before a data fix', async () => {
    await h.db.pool.query(`UPDATE schools SET lifecycle_state = 'handover' WHERE id = $1`, [h.c.id])
    for (const item of HANDOVER_ITEMS) expect((await tick(item, true, p.owner, h.c.id)).status).toBe(200)
    const back = await p.owner.post(`/api/platform/schools/${h.c.id}/transitions`, { to: 'uat' }, idem())
    expect(back.status, JSON.stringify(back.body)).toBe(200)
    const { rows } = await h.db.pool.query('SELECT count(*)::int AS n FROM handover_checklist WHERE school_id = $1', [
      h.c.id,
    ])
    expect(rows[0].n).toBe(0)
    const { rows: audit } = await h.db.pool.query(
      `SELECT before FROM platform_audit WHERE school_id = $1 AND action = 'school.handover_checklist_cleared'`,
      [h.c.id],
    )
    expect(audit).toEqual([{ before: { items: 6 } }])
  })

  it('the admin confirms with the school’s name, and the school goes live with the date, signer and billing start', async () => {
    expect((await signOff(admin.browser, 'Some Other School')).status).toBe(400)
    // 2 October 2026, 10:00 IST in the harness clock (+ the TOTP steps the sign-ins advanced).
    const r = await signOff()
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const today = new Date(h.runtime.clock.now().getTime() + 5.5 * 3600_000).toISOString().slice(0, 10)
    expect(r.body).toEqual({ signedAt: h.runtime.clock.now().toISOString(), goLiveOn: today, billingStartsOn: today })

    const { rows } = await h.db.pool.query(
      `SELECT lifecycle_state, handover_signed_by::text AS by, billing_starts_on::text AS billing, go_live_on::text AS live
         FROM schools WHERE id = $1`,
      [h.a.id],
    )
    expect(rows[0]).toEqual({ lifecycle_state: 'live', by: admin.userId, billing: today, live: today })
    // Audited: the school's own log, and the platform's (the sign-off and the move, both by the admin).
    const { rows: school } = await h.db.pool.query(
      `SELECT actor_id::text FROM audit_log WHERE school_id = $1 AND action = 'handover.signed'`,
      [h.a.id],
    )
    expect(school).toEqual([{ actor_id: admin.userId }])
    const { rows: platform } = await h.db.pool.query(
      `SELECT action, actor_type, actor_id::text, after FROM platform_audit
        WHERE school_id = $1 AND action IN ('school.handover_signed', 'school.lifecycle_changed') ORDER BY occurred_at, id`,
      [h.a.id],
    )
    // One transaction: the same time, so compared as a set.
    expect(platform).toHaveLength(2)
    expect(platform).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'school.handover_signed', actor_type: 'user', actor_id: admin.userId }),
        { action: 'school.lifecycle_changed', actor_type: 'user', actor_id: admin.userId, after: { state: 'live' } },
      ]),
    )
    // The console's timeline names the signer; the handover view shows them.
    const detail = await p.owner.get<PlatformSchoolDetail>(`/api/platform/schools/${h.a.id}`)
    expect(detail.body.timeline[0]).toMatchObject({ from: 'handover', to: 'live', actor: { name: expect.any(String) } })
    expect(detail.body.handover.signedBy).toMatchObject({ id: admin.userId })
    expect(detail.body.billingStartsOn).toBe(today)
  })

  it('happens once: a second sign-off and a later tick are refused', async () => {
    expect((await signOff()).status).toBe(409)
    expect((await tick('data_verified', false)).status).toBe(409)
    const view = await admin.browser.get<HandoverView>('/api/v1/handover')
    expect(view.body.problems).toEqual(['The handover is already signed.'])
  })

  it('isolation: school B sees only its own (empty) checklist, and can’t sign A’s', async () => {
    await setState(h, h.b.id, 'handover')
    const bAdmin = await staffSignIn(h, h.b, 'N-001', ['admin'])
    const view = await bAdmin.browser.get<HandoverView>('/api/v1/handover')
    expect(view.body.items.every((i) => !i.ticked)).toBe(true)
    expect(view.body.signedAt).toBeNull()
    const r = await signOff(bAdmin.browser, 'Auth School A')
    expect(r.status).toBe(400) // the name is checked against its own school; it never reaches A
    const { rows } = await h.db.pool.query('SELECT lifecycle_state FROM schools WHERE id = $1', [h.b.id])
    expect(rows[0].lifecycle_state).toBe('handover')
  })
})
