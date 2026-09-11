import { useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'

/** One query param, read and written with replace so filters don't pile up in history. null removes it. */
export function useQueryParam(name: string): [string | null, (value: string | null) => void] {
  const [params, setParams] = useSearchParams()
  const set = useCallback(
    (value: string | null) =>
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev)
          if (value == null) p.delete(name)
          else p.set(name, value)
          return p
        },
        { replace: true },
      ),
    [setParams, name],
  )
  return [params.get(name), set]
}
