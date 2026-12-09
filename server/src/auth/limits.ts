// Request limits for sign-in (AUTH-6). All fail closed: a counter store that can't be reached refuses the request.
//   Codes: 3 per number per 15 minutes and 10 a day; per IP (an HMAC, never the address) 20 per 15 minutes and 100 a
//   day, looser because a school or an office shares one address. Verifying parent codes (and invite and enrolment
//   links): 30 per IP per 15 minutes, on top of the per-number lockout (lockout.ts).
//   Staff passwords and authenticator codes are limited per person (owner decision, 9 Dec 2026): a school's 60 staff
//   share one office router at 8 am. The lockout counts failed attempts per sign-in name and per account (10 for
//   passwords, 5 for authenticator codes). Per IP, FAILED checks are limited to 300 per 15 minutes as a backstop
//   against spraying many names: a success hands back the hit it took itself (so the count is exactly the failed
//   guesses), and only for the first 3 successes per account per window, as belt and braces. Every check, success or not, also
//   counts toward 1,000 per IP per 15 minutes, which bounds the scrypt work and session rows one address can cause.
//   The platform console (the most privileged sign-in, a handful of people) keeps limitVerify and 5 failures.
import type { Context } from 'hono'
import { clientIp } from '../http/client-ip'
import { countHit, reserveHit, type LimitRule } from '../http/rate-limit'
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
  passwordFailPerIp15m: { name: 'auth-password-fail-ip-15m', limit: 300, windowSeconds: MIN15, by: 'ip' },
  passwordFailPerDevice15m: { name: 'auth-password-fail-device-15m', limit: 30, windowSeconds: MIN15, by: 'device' },
  passwordChecksPerIp15m: { name: 'auth-password-checks-ip-15m', limit: 1000, windowSeconds: MIN15, by: 'ip' },
  passwordRefundsPerAccount15m: {
    name: 'auth-password-refunds-account-15m',
    limit: 3,
    windowSeconds: MIN15,
    by: 'subject',
  },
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

/**
 * A staff password (or authenticator code) check. Before the check: one hit on the per-IP ceiling for all checks
 * (never handed back), and one on the failures-only backstop and the device's allowance, reserved first so parallel
 * guesses can't all slip under them. Call `succeeded(account)` when the check passes: it hands the backstop hits back,
 * but only for the account's first few successes in the window, so successes don't count toward the backstop for a
 * staff room. A success only ever returns its own hit, so guesses can't be refunded; the per-account cap is belt and
 * braces.
 * The per-person limit is the lockout (lockout.ts), reserved separately.
 */
export async function limitPasswordAttempt(
  c: Context<AppEnv>,
): Promise<{ succeeded: (account: string) => Promise<void> }> {
  const ip = clientIp(c, c.var.deps.config.trustedProxyHops)
  await countHit(c, LIMITS.passwordChecksPerIp15m, ip, { failClosed: true })
  const releases = [await reserveHit(c, LIMITS.passwordFailPerIp15m, ip, { failClosed: true })]
  const device = deviceIdOf(c)
  if (device) releases.push(await reserveHit(c, LIMITS.passwordFailPerDevice15m, device, { failClosed: true }))
  return {
    succeeded: async (account) => {
      try {
        // Over the account's refunds (or the counter unreachable): the success keeps counting as a check.
        await reserveHit(c, LIMITS.passwordRefundsPerAccount15m, account, { failClosed: true })
      } catch {
        return
      }
      for (const release of releases) await release()
    },
  }
}
