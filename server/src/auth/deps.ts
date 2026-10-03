// What sign-in needs at runtime, built once per process (createRuntime) and injectable in tests.
import type { Config } from '../config'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'
import { AuthSecrets } from './crypto'
import { DevOutbox, LogOtpSender, type OtpSender } from './otp-sender'
import { PasswordHasher, type HasherOptions } from './password'
import { SchoolDirectory } from './school-context'

export interface AuthDeps {
  secrets: AuthSecrets
  hasher: PasswordHasher
  sender: OtpSender
  /** Development and tests only: the messages the log sender "sent" (GET /api/dev/outbox). */
  outbox: DevOutbox | undefined
  schools: SchoolDirectory
  /** Set by the startup TOTP key check (totp-keys.ts): key ids enrolled secrets need but this process lacks. */
  keyState: { missingTotpKeyIds: string[] }
}

export function createAuthDeps(
  config: Config,
  log: Logger,
  clock: Clock,
  options: { hasher?: HasherOptions; sender?: OtpSender } = {},
): AuthDeps {
  const outbox = config.nodeEnv === 'production' ? undefined : new DevOutbox()
  return {
    secrets: new AuthSecrets(config.auth.secret, config.auth.previousSecrets),
    hasher: new PasswordHasher(options.hasher),
    sender: options.sender ?? new LogOtpSender(log, outbox, () => clock.now(), config.auth.logCodes),
    outbox,
    schools: new SchoolDirectory(),
    keyState: { missingTotpKeyIds: [] },
  }
}
