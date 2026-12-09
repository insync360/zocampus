// Request limits for sign-in (AUTH-6). All fail closed: a counter store that can't be reached refuses the request.
//   Codes: 3 per number per 15 minutes and 10 a day; per IP (an HMAC, never the address) 20 per 15 minutes and 100 a
//   day, looser because a school or an office shares one address. Verifying codes and passwords: 30 per IP per 15
//   minutes, on top of the per-number and per-account lockout (lockout.ts).
//   The native app also sends X-Device-Id (a UUID per install): each device gets its own, smaller allowance under the
//   same per-IP ceiling, so one phone on a school's shared Wi-Fi can't use up everyone's (codes 6 and verifies 10 per
//   device per 15 minutes). A device id is the caller's own claim: the per-IP and per-number limits stay the guard.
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
  codePerDevice15m: { name: 'auth-code-device-15m', limit: 6, windowSeconds: MIN15, by: 'device' },
  verifyPerDevice15m: { name: 'auth-verify-device-15m', limit: 10, windowSeconds: MIN15, by: 'device' },
  // Invite links (preview + accept) count apart from code and password checks: on onboarding day a whole staff room
  // opens its links over the school's one Wi-Fi address. The token is 32 random bytes (nothing to guess), so the
  // per-address ceiling is loose and each link gets its own strict allowance; an existing account's password is still
  // under its own lockout (lockout.ts).
  invitePerIp15m: { name: 'auth-invite-ip-15m', limit: 200, windowSeconds: MIN15, by: 'ip' },
  invitePerToken15m: { name: 'auth-invite-token-15m', limit: 20, windowSeconds: MIN15, by: 'subject' },
} as const satisfies Record<string, LimitRule>

const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The app's X-Device-Id, when the request carries a well-formed one (lowercase UUID). */
export function deviceIdOf(c: Context<AppEnv>): string | undefined {
  const value = c.req.header('x-device-id')?.trim().toLowerCase()
  return value && DEVICE_ID.test(value) ? value : undefined
}

/** Sending a code (sign-in or password reset) to `subject` (the HMAC of a number or sign-in name). */
export async function limitCodeRequest(c: Context<AppEnv>, subject: string): Promise<void> {
  const ip = clientIp(c, c.var.deps.config.trustedProxyHops)
  await countHit(c, LIMITS.codePerIp15m, ip, { failClosed: true })
  await countHit(c, LIMITS.codePerIpDay, ip, { failClosed: true })
  const device = deviceIdOf(c)
  if (device) await countHit(c, LIMITS.codePerDevice15m, device, { failClosed: true })
  await countHit(c, LIMITS.codePerNumber15m, subject, { failClosed: true })
  await countHit(c, LIMITS.codePerNumberDay, subject, { failClosed: true })
}

/** Checking a code, password or authenticator code. */
export async function limitVerify(c: Context<AppEnv>): Promise<void> {
  const ip = clientIp(c, c.var.deps.config.trustedProxyHops)
  await countHit(c, LIMITS.verifyPerIp15m, ip, { failClosed: true })
  const device = deviceIdOf(c)
  if (device) await countHit(c, LIMITS.verifyPerDevice15m, device, { failClosed: true })
}

/** Opening or accepting an invite link; `tokenSubject` names the link (its hash, never the token). */
export async function limitInviteCheck(c: Context<AppEnv>, tokenSubject: string): Promise<void> {
  const ip = clientIp(c, c.var.deps.config.trustedProxyHops)
  await countHit(c, LIMITS.invitePerIp15m, ip, { failClosed: true })
  await countHit(c, LIMITS.invitePerToken15m, tokenSubject, { failClosed: true })
}
