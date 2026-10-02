import { describe, expect, it } from 'vitest'
import { credentialFromUrl, setLocalRolePasswords } from '../db/roles'
import type { Pool } from 'pg'
import { SeedRefusedError, seedSchools } from '../db/seed/demo'

describe('credentialFromUrl', () => {
  it('reads our roles and their passwords from connection URLs', () => {
    expect(credentialFromUrl('postgres://app_user:app_user_dev@localhost:5432/school_os')).toEqual({
      role: 'app_user',
      password: 'app_user_dev',
    })
    expect(credentialFromUrl('postgres://platform_app:p%40ss%3Aword@h/db')).toEqual({
      role: 'platform_app',
      password: 'p@ss:word',
    })
  })

  it('ignores other users, URLs without a password, and junk', () => {
    expect(credentialFromUrl('postgres://school_os:secret@localhost/school_os')).toBeUndefined()
    expect(credentialFromUrl('postgres://app_user@db.internal/school_os')).toBeUndefined()
    expect(credentialFromUrl('not a url')).toBeUndefined()
  })
})

describe('setLocalRolePasswords', () => {
  it.each(['production', undefined, ''])('never runs unless NODE_ENV is development or test (%j)', async (env) => {
    const pool = { connect: () => Promise.reject(new Error('must not connect')) } as unknown as Pool
    await expect(setLocalRolePasswords(pool, [{ role: 'app_user', password: 'x' }], env)).rejects.toThrow(
      /only set with NODE_ENV=development or test/,
    )
  })
})

describe('seedSchools', () => {
  it('loads Aarambh and Test School B for development and tests only', () => {
    expect(seedSchools({ nodeEnv: 'test', onRds: false, demoSchoolOnly: false }).map((s) => s.school.key)).toEqual([
      'aarambh',
      'test-school-b',
    ])
    for (const nodeEnv of ['production', undefined, 'staging']) {
      expect(() => seedSchools({ nodeEnv, onRds: false, demoSchoolOnly: false })).toThrow(SeedRefusedError)
    }
    expect(() => seedSchools({ nodeEnv: 'development', onRds: true, demoSchoolOnly: false })).toThrow(/RDS/)
  })

  it('--demo-school-only loads just the demo school, anywhere', () => {
    expect(seedSchools({ nodeEnv: 'production', onRds: true, demoSchoolOnly: true }).map((s) => s.school.key)).toEqual([
      'aarambh',
    ])
  })
})
