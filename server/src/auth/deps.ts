// What sign-in needs at runtime, built once per process (createRuntime) and injectable in tests.
import type { Config } from '../config'
import type { Messaging } from '../messaging'
import type { DevOutbox } from '../messaging/outbox'
import { AuthSecrets } from './crypto'
import { GatewayOtpSender, type OtpSender } from './otp-sender'
import { PasswordHasher, type HasherOptions } from './password'
import { SchoolDirectory } from './school-context'

export interface AuthDeps {
  secrets: AuthSecrets
  hasher: PasswordHasher
  /** Codes and invite links, always through the outbound message gateway (src/messaging). */
  sender: OtpSender
  /** Development and tests only: the messages the log transport "delivered" (GET /api/dev/outbox). */
  outbox: DevOutbox | undefined
  schools: SchoolDirectory
  /**
   * Waits `ms` (setTimeout). Injectable so tests can hold a parent's code request at its fixed answer time
   * (parent.ts CODE_ANSWER_MS) and release it, instead of sleeping.
   */
  wait: (ms: number) => Promise<void>
  /** Set by the startup TOTP key check (totp-keys.ts): key ids enrolled secrets need but this process lacks. */
  keyState: { missingTotpKeyIds: string[] }
}

export function createAuthDeps(
  config: Config,
  messaging: Messaging,
  options: { hasher?: HasherOptions } = {},
): AuthDeps {
  return {
    secrets: new AuthSecrets(config.auth.secret, config.auth.previousSecrets),
    hasher: new PasswordHasher(options.hasher),
    sender: new GatewayOtpSender(messaging.gateway),
    outbox: messaging.outbox,
    schools: new SchoolDirectory(),
    keyState: { missingTotpKeyIds: [] },
    wait: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  }
}
