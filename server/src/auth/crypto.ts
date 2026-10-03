// The small pieces of cryptography sign-in needs, all from node:crypto (no new dependency):
// - session, invite and picker tokens: 32 random bytes; the cookie or link carries the token, the database only its
//   sha256 (a 256-bit random value needs no salt or slow hash);
// - one-time codes and subjects (a phone, a sign-in name): HMAC-SHA256 under keys derived from AUTH_SECRET, because a
//   6-digit code or a phone number hashed without a key is found by trying them all;
// - TOTP secrets: AES-256-GCM under a key derived from AUTH_SECRET, tagged with the key's id so AUTH_SECRET can be
//   rotated (the old one stays in AUTH_SECRET_PREVIOUS until every secret has been re-encrypted);
// - TOTP itself (RFC 6238: HMAC-SHA1, 30-second steps, 6 digits), tested against the RFC's vectors.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

/** A new random token (32 bytes, base64url, 43 characters). */
export function newToken(): string {
  return randomBytes(32).toString('base64url')
}

/** The sha256 of a token, as stored. */
export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest()
}

/** Constant-time comparison of two hashes (or HMACs) of equal length. */
export function sameHash(a: Buffer | string, b: Buffer | string): boolean {
  const x = typeof a === 'string' ? Buffer.from(a, 'utf8') : a
  const y = typeof b === 'string' ? Buffer.from(b, 'utf8') : b
  return x.length === y.length && timingSafeEqual(x, y)
}

function derive(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), `school-os:${purpose}`, 32))
}

/** A subject's HMAC under the current key (for writing) and under every loaded key (for finding and checking). */
export interface SubjectKey {
  hash: string
  hashes: string[]
}

/**
 * Keys derived from AUTH_SECRET, one per purpose, and from AUTH_SECRET_PREVIOUS during a rotation. New HMACs and
 * encryptions use the current key; checks accept the current and every previous one, so codes, lockouts and invites
 * issued just before a rotation still work.
 */
export class AuthSecrets {
  readonly keyId: string
  private readonly codeKeys: Buffer[]
  private readonly subjectKeys: Buffer[]
  private readonly encryptionKeys = new Map<string, Buffer>()

  constructor(secret: string, previous: string[] = []) {
    if (Buffer.byteLength(secret) < 32) throw new Error('AUTH_SECRET must be at least 32 bytes')
    const all = [secret, ...previous]
    this.codeKeys = all.map((s) => derive(s, 'otp-code'))
    this.subjectKeys = all.map((s) => derive(s, 'subject'))
    this.keyId = keyIdOf(secret)
    for (const s of all)
      if (!this.encryptionKeys.has(keyIdOf(s))) this.encryptionKeys.set(keyIdOf(s), derive(s, 'totp-encryption'))
  }

  /** HMAC of a one-time code under the current key (what is stored). */
  codeHash(code: string): string {
    return createHmac('sha256', this.codeKeys[0]!).update(code).digest('hex')
  }

  /** Does `code` match a stored code HMAC made under the current or a previous key? (Constant time per key.) */
  codeMatches(code: string, stored: string): boolean {
    let match = false
    for (const key of this.codeKeys) {
      if (sameHash(createHmac('sha256', key).update(code).digest('hex'), stored)) match = true
    }
    return match
  }

  /** HMAC of a subject ("phone:+91...", "login:priya@...", "totp:<user id>") under the current key. */
  subjectHash(subject: string): string {
    return this.subject(subject).hash
  }

  /** The subject's HMAC under the current key and under every loaded key. */
  subject(subject: string): SubjectKey {
    const hashes = this.subjectKeys.map((key) => createHmac('sha256', key).update(subject).digest('hex'))
    return { hash: hashes[0]!, hashes }
  }

  encryptionKey(id: string): Buffer | undefined {
    return this.encryptionKeys.get(id)
  }

  hasKey(id: string): boolean {
    return this.encryptionKeys.has(id)
  }
}

/** The key id an encrypted secret was sealed under ('v1:<key id>:...'). */
export function keyIdOfSealed(sealed: string): string {
  return sealed.split(':')[1] ?? ''
}

function keyIdOf(secret: string): string {
  return createHash('sha256').update(`school-os:key-id:${secret}`).digest('hex').slice(0, 8)
}

/** 'v1:<key id>:<iv>:<ciphertext>:<tag>' (base64url parts). */
export function encryptSecret(secrets: AuthSecrets, plaintext: string): string {
  const key = secrets.encryptionKey(secrets.keyId)!
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return ['v1', secrets.keyId, iv.toString('base64url'), body.toString('base64url'), tag.toString('base64url')].join(
    ':',
  )
}

export function decryptSecret(secrets: AuthSecrets, sealed: string): string {
  const [version, keyId, iv, body, tag] = sealed.split(':')
  if (version !== 'v1' || !keyId || !iv || !body || !tag) throw new Error('Not an encrypted secret')
  const key = secrets.encryptionKey(keyId)
  if (!key) throw new Error(`No key ${keyId} to decrypt with (AUTH_SECRET_PREVIOUS?)`)
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8')
}

// ── TOTP ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export const TOTP_STEP_SECONDS = 30

export function base32Encode(bytes: Buffer): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31]
  return out
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=]/g, '')
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const char of clean) {
    const index = BASE32.indexOf(char)
    if (index < 0) throw new Error('Not base32')
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

/** A new TOTP secret: 20 random bytes (160 bits, as RFC 4226 recommends), base32. */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20))
}

/** The HOTP value for one step (RFC 4226 dynamic truncation). */
export function totpAt(secret: Buffer, step: number, digits = 6): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = createHmac('sha1', secret).update(counter).digest()
  const offset = mac[mac.length - 1]! & 0x0f
  const binary = mac.readUInt32BE(offset) & 0x7fffffff
  return String(binary % 10 ** digits).padStart(digits, '0')
}

/**
 * Checks a 6-digit code against the current step and one either side (clock drift). Returns the step it matched, or
 * null. A step at or before `lastUsedStep` is refused, so a code can't be used twice.
 */
export function verifyTotp(secretBase32: string, code: string, now: Date, lastUsedStep: number | null): number | null {
  if (!/^\d{6}$/.test(code)) return null
  const secret = base32Decode(secretBase32)
  const current = Math.floor(now.getTime() / 1000 / TOTP_STEP_SECONDS)
  let matched: number | null = null
  // Check every candidate (no early exit), so the time taken doesn't say which step matched.
  for (const step of [current - 1, current, current + 1]) {
    if (sameHash(totpAt(secret, step), code) && matched === null) matched = step
  }
  if (matched === null) return null
  if (lastUsedStep !== null && matched <= lastUsedStep) return null
  return matched
}

/** The otpauth:// URI authenticator apps read (shown as text; no QR library). */
export function totpUri(secretBase32: string, account: string, issuer: string): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`
  const query = `secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`
  return `otpauth://totp/${label}?${query}`
}
