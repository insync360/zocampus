import type { ReactNode } from 'react'
import { ErrorFallback, PageSkeleton } from '@/components/app'
import { ROLE_PROFILES, useSession } from '@/store'
import type { Loader } from './loader'

/**
 * Shows a screen once its loader is ready: the existing PageSkeleton during the first load, and the existing
 * ErrorFallback with "Try again" when it fails (Prompt 9). The screen itself renders unchanged.
 */
export function LoadGate({ loader, children }: { loader: Loader; children: ReactNode }) {
  const role = useSession((s) => s.currentRole)
  if (loader.status === 'pending') return <PageSkeleton />
  if (loader.status === 'error') return <ErrorFallback onRetry={loader.retry} homeHref={role ? ROLE_PROFILES[role].home : undefined} />
  return <>{children}</>
}
