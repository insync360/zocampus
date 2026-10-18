// Small pieces shared by the Settings → Privacy panels (Prompt 35).
import { useCallback, useEffect, useState } from 'react'
import { CONSENT_PURPOSE_LABEL, type ConsentPurpose, type ConsentState } from '@shared/privacy'
import { ApiError } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { StatusPill } from '@/components/app'

export const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback)

export const day = (iso: string) => formatDate(new Date(iso), { year: true })
export const dateOnly = (isoDate: string) => day(`${isoDate}T00:00:00`)

export function megabytes(bytes: number): string {
  return `${(Math.max(bytes, 1024) / (1024 * 1024)).toFixed(bytes < 104_858 ? 2 : 1)} MB`
}

/** Loads once and on demand; `data` stays while a reload runs. */
export function useLoad<T>(fetcher: () => Promise<T>): { data: T | null; error: string | null; reload: () => void; set: (v: T) => void } {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reload = useCallback(() => {
    fetcher()
      .then((v) => {
        setData(v)
        setError(null)
      })
      .catch((e: unknown) => setError(message(e, 'This could not be loaded.')))
    // The fetcher is the caller's own stable function.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => reload(), [reload])
  return { data, error, reload, set: setData }
}

/** A consent answer as a pill: the words carry the meaning, the colour only repeats it. */
export function ConsentPill({ state, purpose }: { state: ConsentState | undefined; purpose?: ConsentPurpose }) {
  const decision = state?.decision ?? null
  const label =
    decision === 'granted' ? 'Agreed' : decision === 'declined' ? 'Declined' : decision === 'withdrawn' ? 'Withdrawn' : 'No answer'
  return (
    <StatusPill size="sm" variant={decision === 'granted' ? 'good' : decision === null ? 'warn' : 'neutral'}>
      {purpose ? `${CONSENT_PURPOSE_LABEL[purpose]}: ${label}` : label}
      {state?.method === 'paper' ? ' (paper)' : ''}
    </StatusPill>
  )
}
