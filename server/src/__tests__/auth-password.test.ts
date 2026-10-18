import { describe, expect, it } from 'vitest'
import { AppError } from '../lib/errors'
import { newPasswordSchema, PasswordHasher, SCRYPT_PARAMS, parseHash } from '../auth/password'
import { weakPasswordReason } from '../auth/weak-passwords'

// Small parameters keep the unit tests fast; the production parameters are checked separately.
const fast = () =>
  new PasswordHasher({ params: { ln: 10, r: 8, p: 1 }, maxConcurrent: 2, maxQueue: 2, queueWaitMs: 50 })

describe('password hashing (scrypt)', () => {
  it('uses the OWASP 32 MiB setting in production: N=2^15, r=8, p=3', () => {
    expect(SCRYPT_PARAMS).toEqual({ ln: 15, r: 8, p: 3 })
  })

  it('hashes with the parameters in the string and verifies', async () => {
    const hasher = fast()
    const hash = await hasher.hash('correct horse battery')
    expect(hash).toMatch(/^\$scrypt\$ln=10,r=8,p=1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/)
    expect(parseHash(hash)?.params).toEqual({ ln: 10, r: 8, p: 1 })
    expect(await hasher.verify(hash, 'correct horse battery')).toEqual({ ok: true, needsRehash: false })
    expect(await hasher.verify(hash, 'wrong horse battery')).toEqual({ ok: false, needsRehash: false })
    // Two hashes of one password differ (random salt).
    expect(await hasher.hash('correct horse battery')).not.toBe(hash)
  })

  it('asks for a rehash when the stored parameters are older', async () => {
    const old = await new PasswordHasher({ params: { ln: 9, r: 8, p: 1 } }).hash('pw-1234567890')
    expect(await fast().verify(old, 'pw-1234567890')).toEqual({ ok: true, needsRehash: true })
  })

  it('verifies against a dummy hash for unknown users (same work, always false)', async () => {
    const hasher = fast()
    expect(await hasher.verify(null, 'anything')).toEqual({ ok: false, needsRehash: false })
  })

  it('rejects a malformed stored hash as a failure, not an error', async () => {
    expect(await fast().verify('$scrypt$nonsense', 'x')).toEqual({ ok: false, needsRehash: false })
  })

  it('caps concurrent hashes and answers 503 when the queue is full', async () => {
    const hasher = new PasswordHasher({
      params: { ln: 14, r: 8, p: 1 },
      maxConcurrent: 1,
      maxQueue: 1,
      queueWaitMs: 5_000,
    })
    const running = [hasher.hash('a-long-password-1'), hasher.hash('a-long-password-2')]
    const third = hasher.hash('a-long-password-3').catch((e: unknown) => e)
    const error = await third
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe('service_unavailable')
    expect((error as AppError).headers['retry-after']).toBe('1')
    await Promise.all(running)
  })

  it('times out a queued hash after the wait bound', async () => {
    const hasher = new PasswordHasher({ params: { ln: 15, r: 8, p: 1 }, maxConcurrent: 1, maxQueue: 5, queueWaitMs: 1 })
    const first = hasher.hash('a-long-password-1')
    const second = await hasher.hash('a-long-password-2').catch((e: unknown) => e)
    expect((second as AppError).code).toBe('service_unavailable')
    await first
  })
})

describe('new passwords that are too easy to guess (Prompt 36)', () => {
  it('refuses the common ones, with digits and symbols around them, in any case', () => {
    for (const weak of [
      'Password@123',
      'password1234',
      'P@ssw0rd2026',
      'welcome2026',
      'Qwerty!!12345',
      'zocampus123',
      'India@12345',
      'iloveyou12',
      'Admin@12345',
    ]) {
      expect(weakPasswordReason(weak), weak).toMatch(/too common/)
    }
  })

  it('refuses runs and repeats', () => {
    for (const weak of ['1234567890', '0987654321', 'qwertyuiop', 'aaaaaaaaaaaa', 'ababababab', 'asdfghjkl;']) {
      expect(weakPasswordReason(weak), weak).not.toBeNull()
    }
  })

  it('accepts ordinary long passwords, including the ones our tests and demo use', () => {
    for (const fine of [
      'correct horse battery',
      'a long enough password',
      'a brand new password',
      'demo-staff-local-only',
      'Meera teaches 10-A maths',
      'tiger-lily-42-river',
    ]) {
      expect(weakPasswordReason(fine), fine).toBeNull()
    }
  })

  it('is part of the schema for setting a password, not of sign-in', () => {
    expect(newPasswordSchema.safeParse('Password@123').success).toBe(false)
    expect(newPasswordSchema.safeParse('short').success).toBe(false)
    expect(newPasswordSchema.safeParse('correct horse battery').success).toBe(true)
  })
})
