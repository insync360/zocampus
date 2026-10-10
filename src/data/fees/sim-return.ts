// Where the simulated gateway's pay page (/sim-gateway/pay, Prompt 19) sends the browser back to. The page is public
// and its `return` parameter comes from the link, so it is never followed as given: only the parent's fee screen in
// this app is a valid way back.
import { isAppPath } from '@shared/notifications'

export const FEES_PATH = '/parent/fees'

/** The given return path when it is the parent's fee screen (with any query); the bare fee screen otherwise. */
export function safeReturnPath(given: string | null | undefined): string {
  return given && isAppPath(given) && /^\/parent\/fees(?:\?[^#]*)?$/.test(given) ? given : FEES_PATH
}

/** A path with more query parameters added (values encoded). */
export function withParams(path: string, params: Record<string, string>): string {
  return `${path}${path.includes('?') ? '&' : '?'}${new URLSearchParams(params).toString()}`
}
