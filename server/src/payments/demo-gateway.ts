// The demo school pays through the simulated gateway (Prompt 19): `npm run db:seed` and the platform's demo reset
// connect it as the school's test account, so the parent's "Pay" works out of the box with no real gateway and no real
// money. Only where the simulated gateway is allowed (payments-config.ts: never real production), and only when the
// school has no test account yet: one the school connected itself is left as it is. Test School B gets none: its
// parents see "pay at the fee counter".
import type { AuthSecrets } from '../auth/crypto'
import type { Database } from '../db/pool'
import { withSchool } from '../db/school-scope'
import { accountOfMode, saveAccount } from './accounts'

export const DEMO_GATEWAY_ACTOR = { userId: null, name: 'Demo data (seed)' } as const

/** Connects the simulated gateway as the school's test account. True when it made one. */
export function connectDemoGateway(app: Database, schoolId: string, secrets: AuthSecrets): Promise<boolean> {
  return withSchool(app, schoolId, async (scope) => {
    if (await accountOfMode(scope, 'test')) return false
    await saveAccount(scope, {
      mode: 'test',
      body: { provider: 'simulated', enabled: true },
      providers: ['simulated'],
      secrets,
      actor: DEMO_GATEWAY_ACTOR,
    })
    return true
  })
}
