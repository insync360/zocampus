// Migration 0049 (Telugu) on a database that already has schools: every school's six templates gain the Telugu body
// (a Telugu body the school already wrote is kept; one whose English the school changed, and a template that isn't one
// of the six, are left alone), every
// language CHECK takes 'te', and the platform's templates have their Telugu rows.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DEFAULT_MESSAGE_TEMPLATES } from '@shared/message-templates'
import { readMigrationFiles } from '../../db/migration-files'
import { migrate, parseMigrations } from '../../db/migrator'
import { createTestSchema, type TestDatabase } from './test-db'

const SCHOOL = '0192f3a4-5b6c-7d8e-9f01-23456789ab49'
const absent = DEFAULT_MESSAGE_TEMPLATES.find((t) => t.id === 'tpl-absent')!
const ptm = DEFAULT_MESSAGE_TEMPLATES.find((t) => t.id === 'tpl-ptm-invite')!
const receipt = DEFAULT_MESSAGE_TEMPLATES.find((t) => t.id === 'tpl-fee-receipt')!
const CHANGED = {
  en: 'Thanks! {due_amount} received for {student_name}.',
  hi: receipt.bodies.hi,
  kn: receipt.bodies.kn,
}

let fresh: TestDatabase
beforeAll(async () => {
  fresh = await createTestSchema({ migrated: false })
  const all = parseMigrations(readMigrationFiles())
  await migrate(
    fresh.pool,
    all.filter((m) => m.name < '0049'),
    () => {},
  )
  await fresh.pool.query(`INSERT INTO schools (id, name, subdomain) VALUES ($1, 'Old', 'old-telugu')`, [SCHOOL])
  const template = (key: string, bodies: Record<string, string>) =>
    fresh.pool.query(
      `INSERT INTO message_templates (id, school_id, key, name, title, variables, bodies)
       VALUES (gen_random_uuid(), $1, $2, $2, $2, '{}', $3::jsonb)`,
      [SCHOOL, key, JSON.stringify(bodies)],
    )
  const { te: _absentTe, ...absentBefore } = absent.bodies
  const { te: _ptmTe, ...ptmBefore } = ptm.bodies
  await template('tpl-absent', absentBefore)
  await template('tpl-ptm-invite', { ...ptmBefore, te: 'పాఠశాల స్వంత తెలుగు {date}' })
  await template('tpl-own', { en: 'Our own template' })
  await template('tpl-fee-receipt', CHANGED)
  await migrate(fresh.pool, all, () => {})
}, 60_000)
afterAll(async () => {
  await fresh?.drop()
}, 30_000)

const bodiesOf = async (key: string) =>
  (
    await fresh.pool.query<{ bodies: Record<string, string> }>(
      `SELECT bodies FROM message_templates WHERE school_id = $1 AND key = $2`,
      [SCHOOL, key],
    )
  ).rows[0]!.bodies

describe('0049_telugu on a database with schools', () => {
  it('gives an existing school’s templates the Telugu body, keeping what was there', async () => {
    expect(await bodiesOf('tpl-absent')).toEqual(absent.bodies)
  })

  it('keeps a Telugu body the school already wrote, and leaves its own templates alone', async () => {
    expect((await bodiesOf('tpl-ptm-invite')).te).toBe('పాఠశాల స్వంత తెలుగు {date}')
    expect(await bodiesOf('tpl-own')).toEqual({ en: 'Our own template' })
  })

  it('gives no Telugu to a template whose English the school changed (the stock Telugu would say something else)', async () => {
    expect(await bodiesOf('tpl-fee-receipt')).toEqual(CHANGED)
  })

  it('lets a school offer Telugu, and refuses a language the app doesn’t have', async () => {
    const set = (languages: string) =>
      fresh.pool.query(`UPDATE schools SET languages = $2::text[] WHERE id = $1`, [SCHOOL, languages]).then(
        () => 'ok',
        (e: { code?: string }) => e.code,
      )
    expect(await set('{en,te}')).toBe('ok')
    expect(await set('{en,hi,kn,te}')).toBe('ok')
    expect(await set('{en,ta}')).toBe('23514')
    expect(await set('{te}')).toBe('23514')
  })

  it('widens the notification, template and consent language checks to te only', async () => {
    const { rows } = await fresh.pool.query<{ conname: string; def: string }>(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname IN ('notifications_language_check', 'platform_message_templates_language_check',
                          'admission_visits_consent_lang_check')
          AND connamespace = to_regnamespace($1)
        ORDER BY conname`,
      [fresh.schema],
    )
    expect(rows).toHaveLength(3)
    for (const r of rows) {
      const values = [...r.def.matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort()
      expect(values, r.conname).toEqual(['en', 'hi', 'kn', 'te'])
    }
  })

  it('adds the platform’s Telugu templates, the code on zocampus_otp in Telugu', async () => {
    const { rows } = await fresh.pool.query<{
      key: string
      body: string
      whatsapp_template_name: string | null
      whatsapp_language: string | null
    }>(
      `SELECT key, body, whatsapp_template_name, whatsapp_language FROM platform_message_templates
        WHERE language = 'te' ORDER BY key`,
    )
    expect(rows.map((r) => r.key)).toEqual(['absent_alert', 'circular', 'fee_reminder', 'otp'])
    const otp = rows.find((r) => r.key === 'otp')!
    expect(otp.body).toContain('{code}')
    expect(otp.body).toContain('ZoCampus')
    expect([otp.whatsapp_template_name, otp.whatsapp_language]).toEqual(['zocampus_otp', 'te'])
    for (const r of rows.filter((x) => x.key !== 'otp')) expect(r.whatsapp_template_name).toBeNull()
  })
})
