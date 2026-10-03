// The background TOTP key check's error handling, without a database: "can't connect" stays a warning; anything else
// (a permission or a missing table) is logged at error once it keeps happening. It never exits, and keeps retrying.
import { describe, expect, it, vi } from 'vitest'
import { AuthSecrets } from '../auth/crypto'
import { checkTotpKeysInBackground, isConnectionError } from '../auth/totp-keys'
import type { AppDeps } from '../http/types'
import { createLogger } from '../lib/logger'
import { captureLogs } from './helpers'

function failingDeps(error: Error): Pick<AppDeps, 'db' | 'platformDb' | 'auth'> {
  return {
    db: { execute: () => Promise.reject(error) } as unknown as AppDeps['db'],
    platformDb: undefined,
    auth: {
      secrets: new AuthSecrets('k'.repeat(32)),
      keyState: { missingTotpKeyIds: [] },
    } as unknown as AppDeps['auth'],
  }
}

const RETRY_MSG = 'TOTP key check failed; retrying'

async function levelsOf(error: Error, errorAfter: number): Promise<string[]> {
  const logs = captureLogs()
  const log = createLogger({ level: 'debug', release: 't', destination: logs.destination })
  const check = checkTotpKeysInBackground({ deps: failingDeps(error), log, retryMs: 1, errorAfter })
  try {
    await vi.waitFor(() => expect(logs.lines.filter((l) => l.msg === RETRY_MSG).length).toBeGreaterThanOrEqual(4))
  } finally {
    check.stop()
  }
  return logs.lines.filter((l) => l.msg === RETRY_MSG).map((l) => String(l.level))
}

describe('isConnectionError', () => {
  it('tells an unreachable database from other failures', () => {
    const coded = (message: string, code: string) => Object.assign(new Error(message), { code })
    expect(isConnectionError(coded('connect ECONNREFUSED 127.0.0.1:5432', 'ECONNREFUSED'))).toBe(true)
    expect(isConnectionError(new Error('Connection terminated due to connection timeout'))).toBe(true)
    expect(isConnectionError(coded('the database system is starting up', '57P03'))).toBe(true)
    expect(isConnectionError(coded('permission denied for table user_credentials', '42501'))).toBe(false)
    expect(isConnectionError(coded('relation "user_credentials" does not exist', '42P01'))).toBe(false)
  })
})

describe('checkTotpKeysInBackground', () => {
  it('logs a lasting non-connection failure at error and keeps retrying', async () => {
    const levels = await levelsOf(Object.assign(new Error('permission denied'), { code: '42501' }), 3)
    expect(levels.slice(0, 2)).toEqual(['warn', 'warn'])
    expect(levels.slice(2)).toContain('error')
  })

  it('keeps an unreachable database at warn however long it lasts', async () => {
    const levels = await levelsOf(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }), 2)
    expect(new Set(levels)).toEqual(new Set(['warn']))
  })
})
