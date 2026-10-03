// The school's setup wizard and profile on the API (Prompt 8). The contract is shared/onboarding.ts; the server is
// server/src/routes/setup.ts. Plain fetch through src/lib/api.ts, like Settings → Roles & permissions (TanStack Query
// arrives in Prompt 9). A signed-in (server) session uses these; the dev switcher keeps the mock store.
import { useCallback, useEffect, useState } from 'react'
import type { SchoolProfileData, SetupProgress, SetupStep } from '@shared/onboarding'
import { useDataStore, useSession } from '@/store'
import { api, ApiError } from './api'

export const setupApi = {
  progress: () => api.get<SetupProgress>('/v1/setup'),
  completeStep: (step: SetupStep, data: Record<string, unknown>) =>
    api.put<SetupProgress>(`/v1/setup/steps/${step}`, { data }),
  profile: () => api.get<SchoolProfileData>('/v1/settings/profile'),
  saveProfile: (patch: Partial<Omit<SchoolProfileData, 'academicYears'>>) =>
    api.put<SchoolProfileData>('/v1/settings/profile', patch),
}

export type ServerSetup =
  | { status: 'off' }
  | { status: 'loading' }
  | { status: 'error'; message: string; retry: () => void }
  | {
      status: 'ready'
      progress: SetupProgress
      /** Saves a step; resolves true when saved (a failure shows a toast through the caller). */
      complete: (step: SetupStep, data: Record<string, unknown>) => Promise<SetupProgress>
      /** Reads the progress again (the counts after an import, Prompt 10). */
      reload: () => void
    }

/**
 * The school's real setup progress for a signed-in session ('off' for the dev switcher). Keeps the store's
 * setupStepsDone in step, so the dashboard's "Setup n of 7" banner agrees.
 */
export function useServerSetup(enabled = true): ServerSetup {
  const server = useSession((s) => s.source === 'server') && enabled
  const setDone = useDataStore((s) => s.setSetupStepsDone)
  const [progress, setProgress] = useState<SetupProgress | null>(null)
  const [error, setError] = useState<string | null>(null)

  const apply = useCallback(
    (p: SetupProgress) => {
      setProgress(p)
      setDone(p.done)
    },
    [setDone],
  )
  const load = useCallback(() => {
    setError(null)
    setupApi
      .progress()
      .then(apply)
      .catch((e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load the setup progress.'))
  }, [apply])
  useEffect(() => {
    if (server) load()
  }, [server, load])

  const complete = useCallback(
    async (step: SetupStep, data: Record<string, unknown>) => {
      const p = await setupApi.completeStep(step, data)
      apply(p)
      return p
    },
    [apply],
  )

  if (!server) return { status: 'off' }
  if (error) return { status: 'error', message: error, retry: load }
  if (!progress) return { status: 'loading' }
  return { status: 'ready', progress, complete, reload: load }
}
