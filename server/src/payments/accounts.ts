// A school's gateway accounts (Prompt 19; PRD FEE-8): one per mode (test, live), with the key secret and the webhook
// secret sealed by the application before they reach the database (encryptSecret, the helper that seals TOTP secrets:
// AES-256-GCM under a key derived from AUTH_SECRET, 'v1:<key id>:...'; AUTH_SECRET_PREVIOUS keeps old ones readable
// through a rotation). This file is the only place the sealed columns are read or written:
//
//   - what is sealed is { s: <school id>, v: <secret> }, and opening checks the school, so a sealed value copied onto
//     another school's row opens for nobody;
//   - a secret is opened only into a GatewayCredentials, in memory, for the one call that needs it;
//   - nothing here returns, logs or audits a secret (the API's shape is ApiGatewayAccount: a masked key id and "saved").
//
// Which account a school uses is the database's decision: schools.payment_mode_effective (test until the school is
// live; src/payments/mode.ts), so UAT, handover, training and every earlier state can only ever reach the test account.
import { randomBytes } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import {
  keyIdMatchesMode,
  maskKeyId,
  type ApiGatewayAccount,
  type GatewayProvider,
  type SaveGatewayBody,
} from '@shared/fee-online'
import type { PaymentMode } from '@shared/uat'
import { decryptSecret, encryptSecret, type AuthSecrets } from '../auth/crypto'
import { gatewayAccounts } from '../db/payments-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import type { GatewayCredentials } from './gateway'
import { paymentModeFor, type ModePolicy } from './mode'

export type GatewayAccountRow = typeof gatewayAccounts.$inferSelect

const seal = (secrets: AuthSecrets, schoolId: string, value: string) =>
  encryptSecret(secrets, JSON.stringify({ s: schoolId, v: value }))

function open(secrets: AuthSecrets, schoolId: string, sealed: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(decryptSecret(secrets, sealed))
  } catch {
    // The key it was sealed under isn't loaded (AUTH_SECRET rotated without AUTH_SECRET_PREVIOUS), or it was altered.
    throw new AppError('service_unavailable', 'The payment gateway’s keys can’t be read right now.')
  }
  const { s, v } = (parsed ?? {}) as { s?: unknown; v?: unknown }
  if (s !== schoolId || typeof v !== 'string' || !v) {
    throw new AppError('service_unavailable', 'The payment gateway’s keys can’t be read right now.')
  }
  return v
}

/** The account's secrets, opened. Keep the result in memory only, for the call that needs it. */
export function credentialsOf(secrets: AuthSecrets, row: GatewayAccountRow): GatewayCredentials {
  return {
    schoolId: row.schoolId,
    accountId: row.id,
    mode: row.mode,
    keyId: row.keyId,
    webhookToken: row.webhookToken,
    keySecret: open(secrets, row.schoolId, row.keySecretSealed),
    webhookSecret: open(secrets, row.schoolId, row.webhookSecretSealed),
  }
}

export async function accountOfMode({ tx }: SchoolScope, mode: PaymentMode): Promise<GatewayAccountRow | null> {
  const [row] = await tx.select().from(gatewayAccounts).where(eq(gatewayAccounts.mode, mode))
  return row ?? null
}

export async function accountById({ tx }: SchoolScope, id: string): Promise<GatewayAccountRow | null> {
  const [row] = await tx.select().from(gatewayAccounts).where(eq(gatewayAccounts.id, id))
  return row ?? null
}

/**
 * The account the school takes payments on now: the one of the mode the database says the school is in, when it is
 * switched on. Null: the school doesn't take online payments now.
 */
export async function activeAccount(
  scope: SchoolScope,
  policy: ModePolicy = {},
): Promise<{ mode: PaymentMode; row: GatewayAccountRow } | null> {
  const mode = await paymentModeFor(scope, policy)
  const row = await accountOfMode(scope, mode)
  return row?.enabled ? { mode, row } : null
}

/** Where the gateway sends this account's webhooks. `origin`: where the API is reached from outside. */
export const webhookUrlOf = (origin: string, row: Pick<GatewayAccountRow, 'provider' | 'webhookToken'>) =>
  `${origin.replace(/\/+$/, '')}/api/webhooks/payments/${row.provider}/${row.webhookToken}`

/** The account as Settings shows it: never a secret. */
export function toApiAccount(row: GatewayAccountRow, origin: string): ApiGatewayAccount {
  return {
    mode: row.mode,
    provider: row.provider,
    keyIdMasked: maskKeyId(row.keyId),
    enabled: row.enabled,
    webhookUrl: webhookUrlOf(origin, row),
    lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
    lastTestOk: row.lastTestOk,
    lastTestMessage: row.lastTestMessage,
    updatedAt: row.updatedAt.toISOString(),
    updatedByName: row.updatedByName,
  }
}

/** The account as the audit log records it: which key, never the secrets (only that they changed). */
export const accountForAudit = (row: GatewayAccountRow, secretsChanged = false) => ({
  mode: row.mode,
  provider: row.provider,
  keyId: maskKeyId(row.keyId),
  enabled: row.enabled,
  ...(secretsChanged ? { secrets: 'changed' } : {}),
})

const randomToken = (bytes: number) => randomBytes(bytes).toString('base64url')

export interface SaveAccountInput {
  mode: PaymentMode
  body: SaveGatewayBody
  /** The providers this server may connect (src/payments/index.ts): the simulated gateway never in production. */
  providers: readonly GatewayProvider[]
  secrets: AuthSecrets
  actor: { userId: string | null; name: string }
  /** Staging: no live account can be connected (payments-config.ts). */
  forceTest?: boolean
}

/**
 * Connects or changes a mode's account. A first save (or a change of provider or key id) needs the secrets; any other
 * save keeps the ones already sealed. The simulated gateway makes its own key and secrets, and exists in test mode
 * only. Serialised per school.
 */
export async function saveAccount(
  scope: SchoolScope,
  input: SaveAccountInput,
): Promise<{ before: GatewayAccountRow | null; after: GatewayAccountRow; secretsChanged: boolean }> {
  const { tx, schoolId } = scope
  const { mode, body, secrets, actor } = input
  if (!input.providers.includes(body.provider)) {
    throw new AppError(
      'bad_request',
      body.provider === 'simulated'
        ? 'The simulated gateway is not available here.'
        : 'Razorpay can be connected on staging and production only; this environment uses the simulated gateway.',
    )
  }
  if (input.forceTest && mode === 'live') {
    throw new AppError(
      'bad_request',
      'This is the staging environment: it takes no real money, so no live account can be connected here.',
    )
  }
  if (body.provider === 'simulated' && mode !== 'test') {
    throw new AppError('bad_request', 'The simulated gateway takes no real money: it can only be the test account.')
  }
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('payments.gateway-account'), hashtext(${schoolId}))`)
  const before = await accountOfMode(scope, mode)

  let keyId: string
  let keySecret: string | undefined
  let webhookSecret: string | undefined
  if (body.provider === 'simulated') {
    // Its own key and secrets, made here; kept while the account stays simulated.
    const fresh = before?.provider !== 'simulated'
    keyId = fresh ? `sim_${randomBytes(9).toString('hex')}` : before!.keyId
    keySecret = fresh ? randomToken(32) : undefined
    webhookSecret = fresh ? randomToken(32) : undefined
  } else {
    keyId = body.keyId?.trim() || (before?.provider === 'razorpay' ? before.keyId : '')
    if (!keyId) throw new AppError('bad_request', 'Enter the key ID.')
    if (!keyIdMatchesMode('razorpay', mode, keyId)) {
      throw new AppError(
        'bad_request',
        mode === 'test'
          ? 'The test account takes a Razorpay test key (it starts with rzp_test_).'
          : 'The live account takes a Razorpay live key (it starts with rzp_live_).',
      )
    }
    keySecret = body.keySecret?.trim() || undefined
    webhookSecret = body.webhookSecret?.trim() || undefined
    const sameKey = before?.provider === 'razorpay' && before.keyId === keyId
    // A different key's secret is a different secret: never keep the old one beside a new key id.
    // A different key's secrets are different secrets: never keep the old ones beside a new key id.
    if (!sameKey && !keySecret) throw new AppError('bad_request', 'Enter the key secret.')
    if (!sameKey && !webhookSecret) throw new AppError('bad_request', 'Enter the webhook secret.')
  }
  const secretsChanged = Boolean(keySecret || webhookSecret)
  const sealed = {
    ...(keySecret ? { keySecretSealed: seal(secrets, schoolId, keySecret) } : {}),
    ...(webhookSecret ? { webhookSecretSealed: seal(secrets, schoolId, webhookSecret) } : {}),
  }
  if (!before) {
    if (!sealed.keySecretSealed || !sealed.webhookSecretSealed) {
      throw new AppError('bad_request', 'Enter the key secret and the webhook secret.')
    }
    const [after] = await tx
      .insert(gatewayAccounts)
      .values({
        id: uuidv7(),
        schoolId,
        mode,
        provider: body.provider,
        keyId,
        keySecretSealed: sealed.keySecretSealed,
        webhookSecretSealed: sealed.webhookSecretSealed,
        webhookToken: randomToken(32),
        enabled: body.enabled,
        updatedBy: actor.userId,
        updatedByName: actor.name,
      })
      .returning()
    return { before: null, after: after!, secretsChanged: true }
  }
  // New keys haven't been tested: the last test's answer was about the old ones.
  const untested = secretsChanged || before.keyId !== keyId || before.provider !== body.provider
  const [after] = await tx
    .update(gatewayAccounts)
    .set({
      provider: body.provider,
      keyId,
      ...sealed,
      enabled: body.enabled,
      ...(untested ? { lastTestedAt: null, lastTestOk: null, lastTestMessage: null } : {}),
      updatedBy: actor.userId,
      updatedByName: actor.name,
    })
    .where(and(eq(gatewayAccounts.id, before.id), eq(gatewayAccounts.mode, mode)))
    .returning()
  return { before, after: after!, secretsChanged }
}

/** Records what "test connection" answered. */
export async function recordTest(
  { tx }: SchoolScope,
  accountId: string,
  result: { ok: boolean; message: string },
  now: Date,
): Promise<GatewayAccountRow> {
  const [after] = await tx
    .update(gatewayAccounts)
    .set({ lastTestedAt: now, lastTestOk: result.ok, lastTestMessage: result.message.slice(0, 200) })
    .where(eq(gatewayAccounts.id, accountId))
    .returning()
  if (!after) throw new AppError('not_found', 'No payment gateway is connected for that mode.')
  return after
}
