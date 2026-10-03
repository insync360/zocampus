import { describe, expect, it } from 'vitest'
import {
  AuthSecrets,
  decryptSecret,
  encryptSecret,
  hashToken,
  newToken,
  sameHash,
  totpAt,
  verifyTotp,
  base32Decode,
  base32Encode,
  newTotpSecret,
  totpUri,
} from '../auth/crypto'
import { maskPhone, normalizeIdentifier, normalizePhone } from '../auth/phone'

const SECRET = 'a'.repeat(32)
const OTHER = 'b'.repeat(32)

describe('tokens', () => {
  it('are 32 random bytes as base64url, hashed with sha256 for storage', () => {
    const token = newToken()
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(newToken()).not.toBe(token)
    const hash = hashToken(token)
    expect(hash).toHaveLength(32)
    expect(sameHash(hash, hashToken(token))).toBe(true)
    expect(sameHash(hash, hashToken(newToken()))).toBe(false)
  })
})

describe('AuthSecrets', () => {
  it('requires at least 32 bytes', () => {
    expect(() => new AuthSecrets('short')).toThrow(/32 bytes/)
  })

  it('HMACs codes and subjects with keys derived for each purpose', () => {
    const s = new AuthSecrets(SECRET)
    expect(s.codeHash('123456')).toMatch(/^[0-9a-f]{64}$/)
    expect(s.codeHash('123456')).toBe(new AuthSecrets(SECRET).codeHash('123456'))
    expect(s.codeHash('123456')).not.toBe(new AuthSecrets(OTHER).codeHash('123456'))
    // Different purposes never share a key: the same input hashes differently.
    expect(s.subjectHash('123456')).not.toBe(s.codeHash('123456'))
  })

  it('encrypts TOTP secrets with AES-256-GCM, tagged with the key id, and decrypts with an older key', () => {
    const old = new AuthSecrets(OTHER)
    const sealed = encryptSecret(old, 'JBSWY3DPEHPK3PXP')
    expect(sealed).toMatch(/^v1:[0-9a-f]{8}:/)
    expect(sealed).not.toContain('JBSWY3DPEHPK3PXP')
    expect(decryptSecret(old, sealed)).toBe('JBSWY3DPEHPK3PXP')
    // Rotated: the new secret is current, the old one is kept as previous.
    const rotated = new AuthSecrets(SECRET, [OTHER])
    expect(decryptSecret(rotated, sealed)).toBe('JBSWY3DPEHPK3PXP')
    expect(encryptSecret(rotated, 'x').split(':')[1]).toBe(rotated.keyId)
    // A tampered ciphertext or an unknown key fails.
    const parts = sealed.split(':')
    parts[3] = Buffer.from('tampered!').toString('base64url')
    expect(() => decryptSecret(old, parts.join(':'))).toThrow()
    expect(() => decryptSecret(new AuthSecrets(SECRET), sealed)).toThrow(/key/)
  })
})

describe('TOTP (RFC 6238)', () => {
  // RFC 6238 appendix B, SHA-1, secret "12345678901234567890", 8 digits; we use the last 6.
  const rfcSecret = Buffer.from('12345678901234567890')
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('matches the RFC test vector at T=%i', (seconds, expected) => {
    expect(totpAt(rfcSecret, Math.floor(seconds / 30), 8)).toBe(expected)
    expect(totpAt(rfcSecret, Math.floor(seconds / 30))).toBe(expected.slice(2))
  })

  it('base32 round-trips (RFC 4648)', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI')
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar')
    expect(base32Decode('mzxw 6ytb oi').toString()).toBe('foobar')
    const secret = newTotpSecret()
    expect(base32Decode(secret)).toHaveLength(20)
  })

  it('accepts the current step and one either side, returns the step, and rejects reuse', () => {
    const secret = base32Encode(rfcSecret)
    const now = new Date(1111111111 * 1000)
    const step = Math.floor(1111111111 / 30)
    const code = totpAt(rfcSecret, step)
    expect(verifyTotp(secret, code, now, null)).toBe(step)
    expect(verifyTotp(secret, totpAt(rfcSecret, step - 1), now, null)).toBe(step - 1)
    expect(verifyTotp(secret, totpAt(rfcSecret, step + 1), now, null)).toBe(step + 1)
    expect(verifyTotp(secret, totpAt(rfcSecret, step + 2), now, null)).toBeNull()
    expect(verifyTotp(secret, totpAt(rfcSecret, step - 2), now, null)).toBeNull()
    // Used already (the last accepted step is this one or later).
    expect(verifyTotp(secret, code, now, step)).toBeNull()
    expect(verifyTotp(secret, totpAt(rfcSecret, step + 1), now, step)).toBe(step + 1)
    expect(verifyTotp(secret, 'abcdef', now, null)).toBeNull()
    expect(verifyTotp(secret, '12345', now, null)).toBeNull()
  })

  it('builds an otpauth URI', () => {
    expect(totpUri('JBSWY3DP', 'priya@aarambh.edu.in', 'School OS')).toBe(
      'otpauth://totp/School%20OS:priya%40aarambh.edu.in?secret=JBSWY3DP&issuer=School%20OS&algorithm=SHA1&digits=6&period=30',
    )
  })
})

describe('phones and sign-in names', () => {
  it.each([
    ['+91 98450 22187', '+919845022187'],
    ['98450 22187', '+919845022187'],
    ['09845022187', '+919845022187'],
    ['919845022187', '+919845022187'],
    ['(+91) 98450-22187', '+919845022187'],
    ['+44 20 7946 0958', '+442079460958'],
  ])('normalises %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected)
  })

  it.each(['12345', '5845022187', 'not a phone', '+0123', ''])('rejects %j', (input) => {
    expect(normalizePhone(input)).toBeNull()
  })

  it('masks a phone for logs', () => {
    expect(maskPhone('+919845022187')).toBe('+91******2187')
  })

  it('tells emails from phones', () => {
    expect(normalizeIdentifier(' Priya.Sharma@Aarambh.edu.in ')).toEqual({
      kind: 'email',
      value: 'priya.sharma@aarambh.edu.in',
    })
    expect(normalizeIdentifier('98451 30742')).toEqual({ kind: 'phone', value: '+919845130742' })
    expect(normalizeIdentifier('nobody')).toBeNull()
  })
})
