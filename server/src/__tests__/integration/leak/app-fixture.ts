// The native app's bearer sessions for the leak suite: the real app on the leak schema, served on an API host, and
// an app session (client 'app', activeRole teacher) for each school's fixture person (who also holds admin, which an
// app session never carries).
import { createApp, type App } from '../../../app'
import { issueAppSession } from '../../../auth/app-sessions'
import type { Database } from '../../../db/pool'
import { API_HOST, TEST_DEVICE } from '../app-client'
import { createTestRuntime, type TestDatabase, type TestRuntime } from '../test-db'

export interface AppFixture {
  app: App
  runtime: TestRuntime
  /** An app access token for school A's fixture person, and one for school B's. */
  tokenA: string
  tokenB: string
  close(): Promise<void>
}

export async function loadAppFixture(
  db: TestDatabase,
  appDb: Database,
  a: { schoolId: string; userId: string },
  b: { schoolId: string; userId: string },
): Promise<AppFixture> {
  const runtime = createTestRuntime(db, { env: { APP_API_HOST: API_HOST } })
  const app = createApp(runtime.deps)
  const issue = async (s: { schoolId: string; userId: string }) =>
    (
      await issueAppSession(appDb, {
        userId: s.userId,
        schoolId: s.schoolId,
        method: 'password',
        activeRole: 'teacher',
        deviceId: TEST_DEVICE,
        now: runtime.clock.now(),
      })
    ).accessToken
  return {
    app,
    runtime,
    tokenA: await issue(a),
    tokenB: await issue(b),
    close: () => runtime.close(),
  }
}
