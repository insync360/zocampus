// Settings → Integrations → Payment gateway (Prompt 19; PRD FEE-8). The contract is shared/fee-online.ts; the store
// src/payments/accounts.ts.
//
//   GET  /settings/payment-gateway              settings.gateway.view (admin, principal, accountant)   ApiGatewaySettings
//   PUT  /settings/payment-gateway/:mode        settings.gateway.edit (admin)   connect, change keys, switch on or off
//   POST /settings/payment-gateway/:mode/test   settings.gateway.edit (admin)   "test connection"
//
// The key secret and the webhook secret are write-only: they are sealed before they reach the database, and no answer,
// audit entry or log line here ever carries one (only a masked key id and that they changed). The mode a school
// actually uses is the database's (test until the school is live), shown as effectiveMode.
import { Hono, type Context } from 'hono'
import type { ApiGatewaySettings, ApiGatewayTest } from '@shared/fee-online'
import { audit, auditContextOf } from '../audit/audit'
import { findUserById } from '../auth/users'
import { feeActor } from '../fees/setup'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { permission, withSchoolFor } from '../http/permission'
import { rateLimit } from '../http/rate-limit'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import {
  accountForAudit,
  accountOfMode,
  credentialsOf,
  recordTest,
  saveAccount,
  toApiAccount,
} from '../payments/accounts'
import { paymentModeFor } from '../payments/mode'
import { gatewayModeParam, saveGatewayBody } from './fees-online-schemas'
import { readSchool } from './students'

/**
 * Where the gateway reaches this API from outside, for the webhook URL shown in Settings: the configured app address,
 * else the address the admin's own browser is on (the API is served on the app's origin).
 */
function publicOrigin(c: Context<AppEnv>): string {
  const configured = c.var.deps.config.auth.appBaseUrl
  if (configured) return configured
  const origin = c.req.header('origin')
  if (origin && /^https?:\/\/[^/\s]+$/.test(origin)) return origin
  return new URL(c.req.url).origin
}

export function settingsGatewayRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/settings/payment-gateway', permission('settings.gateway.view', { scope: 'school-only' }), async (c) => {
    const origin = publicOrigin(c)
    const { payments } = c.var.deps
    const body = await readSchool(c, async (scope): Promise<ApiGatewaySettings> => {
      const [test, live] = [await accountOfMode(scope, 'test'), await accountOfMode(scope, 'live')]
      return {
        effectiveMode: await paymentModeFor(scope, { forceTest: payments.forceTestMode }),
        test: test ? toApiAccount(test, origin) : null,
        live: live ? toApiAccount(live, origin) : null,
        providers: [...payments.providers],
      }
    })
    return c.json(body)
  })

  r.put(
    '/settings/payment-gateway/:mode',
    permission('settings.gateway.edit', { scope: 'school-only' }),
    idempotent(),
    validate('param', gatewayModeParam),
    validate('json', saveGatewayBody),
    async (c) => {
      const { mode } = c.req.valid('param')
      const input = c.req.valid('json')
      const { db, payments, auth } = c.var.deps
      const ctx = auditContextOf(c)
      const origin = publicOrigin(c)
      const accountName = (await findUserById(db, ctx.actorId))?.name ?? null
      const body = await withSchoolFor(c, async (scope) => {
        const actor = await feeActor(scope, ctx.actorId, accountName)
        const { before, after, secretsChanged } = await saveAccount(scope, {
          mode,
          body: input,
          providers: payments.providers,
          secrets: auth.secrets,
          forceTest: payments.forceTestMode,
          actor: { userId: ctx.actorId, name: actor.name },
        })
        await audit(
          scope,
          ctx,
          before ? 'gateway_account.update' : 'gateway_account.connect',
          { type: 'gateway_account', id: after.id, key: mode },
          before ? accountForAudit(before) : null,
          accountForAudit(after, secretsChanged),
        )
        const shown = toApiAccount(after, origin)
        await completeIdempotentIn(c, scope.tx, 200, shown)
        return shown
      })
      return c.json(body)
    },
  )

  r.post(
    '/settings/payment-gateway/:mode/test',
    permission('settings.gateway.edit', { scope: 'school-only' }),
    // Each test calls the gateway with the school's key.
    rateLimit({ name: 'settings.gateway.test', limit: 10, windowSeconds: 300, by: 'user' }),
    validate('param', gatewayModeParam),
    async (c) => {
      const { mode } = c.req.valid('param')
      const { payments, auth, clock } = c.var.deps
      const ctx = auditContextOf(c)
      const origin = publicOrigin(c)
      const account = await readSchool(c, (scope) => accountOfMode(scope, mode))
      if (!account) throw new AppError('not_found', 'No payment gateway is connected for that mode.')
      // Outside any transaction; the secrets are opened only for this call. testConnection never throws.
      const result = await payments.adapterOf(account.provider).testConnection(credentialsOf(auth.secrets, account))
      const body = await withSchoolFor(c, async (scope): Promise<ApiGatewayTest> => {
        const after = await recordTest(scope, account.id, result, clock.now())
        await audit(scope, ctx, 'gateway_account.test', { type: 'gateway_account', id: account.id, key: mode }, null, {
          provider: account.provider,
          ok: result.ok,
        })
        return { ok: result.ok, message: result.message, account: toApiAccount(after, origin) }
      })
      return c.json(body)
    },
  )

  return r
}
