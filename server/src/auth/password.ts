// Password hashing with scrypt from node:crypto (Node 22 has no built-in Argon2id; OWASP lists scrypt as the
// alternative). Parameters: N=2^15, r=8, p=3, OWASP's 32 MiB setting (memory is 128·N·r bytes per hash; N=2^17 would
// need 128 MiB each and exhaust a 2 GB t4g.small under concurrent sign-ins).
//
// - The parameters travel in the hash ('$scrypt$ln=15,r=8,p=3$<salt>$<hash>'), so they can be raised later: verify()
//   says needsRehash when a stored hash uses other parameters, and the caller rehashes after a successful sign-in.
// - At most `maxConcurrent` hashes run at once per process (scrypt runs on libuv's 4-thread pool, and each needs
//   32 MiB); up to `maxQueue` more wait at most `queueWaitMs`, and anything beyond that gets 503 with Retry-After.
// - Comparison is constant-time, and an unknown user is checked against a dummy hash, so the time taken doesn't say
//   whether an account exists.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { AppError } from '../lib/errors'
import { z } from 'zod'
import { CONTEXT_REASON, weakPasswordReason } from './weak-passwords'

export interface ScryptParams {
  /** log2 of N */
  ln: number
  r: number
  p: number
}

export const SCRYPT_PARAMS: ScryptParams = { ln: 15, r: 8, p: 3 }
const KEY_LENGTH = 32
const SALT_LENGTH = 16

export const MIN_PASSWORD_LENGTH = 10
export const MAX_PASSWORD_LENGTH = 200

/**
 * A new password checked against what is known about the account as well (the person's name and address, the
 * school's name and subdomain): 400 validation_failed on the password field, which the sign-in screens show as
 * "too easy to guess". For the routes whose schema can't know that context (an invite: whether the person already
 * has a password decides whether this is a NEW password at all).
 */
export function assertNewPassword(password: string, context: readonly (string | null | undefined)[]): void {
  const problem =
    password.length < MIN_PASSWORD_LENGTH
      ? `Use at least ${MIN_PASSWORD_LENGTH} characters.`
      : password.length > MAX_PASSWORD_LENGTH
        ? `Use at most ${MAX_PASSWORD_LENGTH} characters.`
        : weakPasswordReason(password, context)
  if (problem) {
    throw new AppError('validation_failed', 'Some fields are missing or invalid.', {
      // Its own code when it is about the person's or the school's name, so the screen can say so.
      details: [
        { path: 'password', message: problem, code: problem === CONTEXT_REASON ? 'context_password' : 'weak_password' },
      ],
    })
  }
}

/**
 * A password someone is SETTING (an invite, a reset, platform enrolment): the length rules and, since Prompt 36, not
 * one of the passwords attackers try first (auth/weak-passwords.ts). Sign-in takes any stored password.
 */
export const newPasswordSchema = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters.`)
  .max(MAX_PASSWORD_LENGTH)
  .superRefine((value, ctx) => {
    const reason = weakPasswordReason(value)
    if (reason) ctx.addIssue({ code: 'custom', message: reason })
  })

const HASH = /^\$scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/

export function parseHash(stored: string): { params: ScryptParams; salt: Buffer; hash: Buffer } | null {
  const m = HASH.exec(stored)
  if (!m) return null
  const params = { ln: Number(m[1]), r: Number(m[2]), p: Number(m[3]) }
  if (params.ln < 1 || params.ln > 20 || params.r < 1 || params.p < 1 || params.p > 16) return null
  return { params, salt: Buffer.from(m[4]!, 'base64url'), hash: Buffer.from(m[5]!, 'base64url') }
}

function derive(password: string, salt: Buffer, { ln, r, p }: ScryptParams): Promise<Buffer> {
  const N = 2 ** ln
  return new Promise((resolve, reject) => {
    // maxmem: 128·N·r with headroom (Node's default of 32 MiB is exactly one hash at our setting, too tight).
    scrypt(password, salt, KEY_LENGTH, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 }, (error, key) =>
      error ? reject(error) : resolve(key),
    )
  })
}

export interface HasherOptions {
  params?: ScryptParams
  maxConcurrent?: number
  maxQueue?: number
  queueWaitMs?: number
}

export class PasswordHasher {
  readonly params: ScryptParams
  private readonly maxConcurrent: number
  private readonly maxQueue: number
  private readonly queueWaitMs: number
  private running = 0
  private readonly queue: { start: () => void; timer: NodeJS.Timeout }[] = []
  private dummy: Promise<string> | undefined

  constructor({ params = SCRYPT_PARAMS, maxConcurrent = 4, maxQueue = 32, queueWaitMs = 2_000 }: HasherOptions = {}) {
    this.params = params
    this.maxConcurrent = maxConcurrent
    this.maxQueue = maxQueue
    this.queueWaitMs = queueWaitMs
  }

  async hash(password: string): Promise<string> {
    const salt = randomBytes(SALT_LENGTH)
    const key = await this.limited(() => derive(password, salt, this.params))
    const { ln, r, p } = this.params
    return `$scrypt$ln=${ln},r=${r},p=${p}$${salt.toString('base64url')}$${key.toString('base64url')}`
  }

  /** Checks a password. `stored` null (no such user, or no password yet) still does the work, against a dummy. */
  async verify(stored: string | null, password: string): Promise<{ ok: boolean; needsRehash: boolean }> {
    const parsed = stored ? parseHash(stored) : null
    const target = parsed ?? parseHash(await this.dummyHash())!
    const key = await this.limited(() => derive(password, target.salt, target.params))
    const ok = parsed !== null && key.length === target.hash.length && timingSafeEqual(key, target.hash)
    const { ln, r, p } = this.params
    const needsRehash = ok && (target.params.ln !== ln || target.params.r !== r || target.params.p !== p)
    return { ok, needsRehash }
  }

  private dummyHash(): Promise<string> {
    this.dummy ??= this.hash(randomBytes(16).toString('hex'))
    return this.dummy
  }

  private async limited<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= this.maxConcurrent) {
      if (this.queue.length >= this.maxQueue) throw busy()
      await new Promise<void>((resolve, reject) => {
        const entry = {
          start: () => {
            clearTimeout(entry.timer)
            resolve()
          },
          timer: setTimeout(() => {
            const index = this.queue.indexOf(entry)
            if (index >= 0) this.queue.splice(index, 1)
            reject(busy())
          }, this.queueWaitMs),
        }
        this.queue.push(entry)
      })
    } else {
      this.running += 1
    }
    try {
      return await work()
    } finally {
      // Hand the slot straight to the next in line, or free it.
      const next = this.queue.shift()
      if (next) next.start()
      else this.running -= 1
    }
  }
}

function busy() {
  return new AppError('service_unavailable', 'Sign-in is busy. Please try again in a moment.', {
    headers: { 'retry-after': '1' },
  })
}
