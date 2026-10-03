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

/** Keys derived from AUTH_SECRET, one per purpose, plus the previous secrets for decrypting during a rotation. */
export class AuthSecrets {
  readonly keyId: string
  private readonly codeKey: Buffer
  private readonly subjectKey: Buffer
  private readonly encryptionKeys = new Map<string, Buffer>()

  constructor(secret: string, previous: string[] = []) {
    if (Buffer.byteLength(secret) < 32) throw new Error('AUTH_SECRET must be at least 32 bytes')
    this.codeKey = derive(secret, 'otp-code')
    this.subjectKey = derive(secret, 'subject')
    this.keyId = keyIdOf(secret)
    this.encryptionKeys.set(this.keyId, derive(secret, 'totp-encryption'))
    for (const old of previous) this.encryptionKeys.set(keyIdOf(old), derive(old, 'totp-encryption'))
  }

  /** HMAC of a one-time code. */
  codeHash(code: string): string {
    return createHmac('sha256', this.codeKey).update(code).digest('hex')
  }

  /** HMAC of a subject ("phone:+91...", "login:priya@...", "totp:<user id>"), for lockouts and challenges. */
  subjectHash(subject: string): string {
    return createHmac('sha256', this.subjectKey).update(subject).digest('hex')
  }

  encryptionKey(id: string): Buffer | undefined {
    return this.encryptionKeys.get(id)
  }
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
