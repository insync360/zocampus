// Request limits for sign-in (AUTH-6). All fail closed: a counter store that can't be reached refuses the request.
//   Codes: 3 per number per 15 minutes and 10 a day; per IP (an HMAC, never the address) 20 per 15 minutes and 100 a
//   day, looser because a school or an office shares one address. Verifying codes and passwords: 30 per IP per 15
//   minutes, on top of the per-number and per-account lockout (lockout.ts).
import type { Context } from 'hono'
import { clientIp } from '../http/client-ip'
import { countHit, type LimitRule } from '../http/rate-limit'
import type { AppEnv } from '../http/types'

const MIN15 = 15 * 60
const DAY = 24 * 3600

export const LIMITS = {
  codePerNumber15m: { name: 'auth-code-number-15m', limit: 3, windowSeconds: MIN15, by: 'subject' },
  codePerNumberDay: { name: 'auth-code-number-day', limit: 10, windowSeconds: DAY, by: 'subject' },
  codePerIp15m: { name: 'auth-code-ip-15m', limit: 20, windowSeconds: MIN15, by: 'ip' },
  codePerIpDay: { name: 'auth-code-ip-day', limit: 100, windowSeconds: DAY, by: 'ip' },
  verifyPerIp15m: { name: 'auth-verify-ip-15m', limit: 30, windowSeconds: MIN15, by: 'ip' },
} as const satisfies Record<string, LimitRule>

/** Sending a code (sign-in or password reset) to `subject` (the HMAC of a number or sign-in name). */
export async function limitCodeRequest(c: Context<AppEnv>, subject: string): Promise<void> {
  const ip = clientIp(c, c.var.deps.config.trustedProxyHops)
  await countHit(c, LIMITS.codePerIp15m, ip, { failClosed: true })
  await countHit(c, LIMITS.codePerIpDay, ip, { failClosed: true })
  await countHit(c, LIMITS.codePerNumber15m, subject, { failClosed: true })
  await countHit(c, LIMITS.codePerNumberDay, subject, { failClosed: true })
}

/** Checking a code, password or authenticator code. */
export async function limitVerify(c: Context<AppEnv>): Promise<void> {
  const ip = clientIp(c, c.var.deps.config.trustedProxyHops)
  await countHit(c, LIMITS.verifyPerIp15m, ip, { failClosed: true })
}
