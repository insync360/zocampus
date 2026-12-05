// The threads calls now live in shared/api/endpoints/threads.ts (used by the web and the native app). This file keeps
// the web's singleton on the browser client, so the screens' imports don't change.
import { createThreadsApi as createShared, type ThreadsApi } from '@shared/api/endpoints/threads'
import { api, type ApiClient } from '@/lib/api'

export type { ThreadsApi } from '@shared/api/endpoints/threads'

export function createThreadsApi(client: ApiClient = api): ThreadsApi {
  return createShared(client)
}

export const threadsApi: ThreadsApi = createThreadsApi()
