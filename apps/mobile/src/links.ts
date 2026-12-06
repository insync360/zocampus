// A notification's link (an app path from shared/notifications.ts, e.g. "/parent/fees?child=<id>") → the app's
// route. A parent session maps only parent links and a staff session only staff links (shared/notifications.ts
// circularLink, shared/hr.ts MY_LEAVE_LINK / MY_CLAIMS_LINK, shared/payroll.ts MY_PAYSLIPS_LINK, shared/threads.ts
// threadLink, shared/learning.ts nudgeLink). Anything else, a link that isn't an app path, a bad parameter, or a
// child who isn't one of the parent's opens that session's home and changes nothing.
import { isAppPath } from '@shared/notifications'

export interface LinkRoute {
  pathname: string
  params: Record<string, string>
  /** Select this child first (always one of `children`). */
  childId?: string
}

const HOME: LinkRoute = { pathname: '/(parent)', params: {} }
const STAFF_TODAY: LinkRoute = { pathname: '/(staff)', params: {} }

/** Which app the link is opened in: the signed-in session's. */
export type LinkSession = 'parent' | 'staff'

/** Ids in links are UUIDs or short codes: nothing else is passed on to a screen. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

/** "a=1&b=2" → { a: '1', b: '2' }, or null when a value can't be decoded or a name repeats. */
function parseQuery(query: string): Record<string, string> | null {
  const out: Record<string, string> = {}
  if (!query) return out
  for (const pair of query.split('&')) {
    if (!pair) continue
    const eq = pair.indexOf('=')
    const rawKey = eq < 0 ? pair : pair.slice(0, eq)
    const rawValue = eq < 0 ? '' : pair.slice(eq + 1)
    let key: string
    let value: string
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, ' '))
      value = decodeURIComponent(rawValue.replace(/\+/g, ' '))
    } catch {
      return null
    }
    if (key in out) return null
    out[key] = value
  }
  return out
}

function splitLink(link: string): { path: string; query: Record<string, string> } | null {
  if (!isAppPath(link)) return null
  const q = link.indexOf('?')
  const path = q < 0 ? link : link.slice(0, q)
  const query = parseQuery(q < 0 ? '' : link.slice(q + 1).split('#')[0]!)
  return query ? { path, query } : null
}

const ME_TABS = new Set(['leave', 'claims', 'payslips'])

/** A staff link → the staff app's tab; anything else → Today. */
function staffRouteForLink(link: string): LinkRoute {
  const parts = splitLink(link)
  if (!parts) return STAFF_TODAY
  const { path, query } = parts
  const safe = (name: string) => (query[name] !== undefined && SAFE_ID.test(query[name]) ? query[name] : null)
  switch (path) {
    case '/staff': {
      if (query.messages === 'open') return { pathname: '/(staff)/students', params: { tab: 'messages' } }
      if (query.circular !== undefined) {
        const circular = safe('circular')
        return circular ? { pathname: '/(staff)', params: { circular } } : STAFF_TODAY
      }
      return STAFF_TODAY
    }
    case '/staff/me':
      return query.tab && ME_TABS.has(query.tab) ? { pathname: '/(staff)/me', params: { tab: query.tab } } : STAFF_TODAY
    case '/staff/class': {
      const section = safe('section')
      const subject = safe('subject')
      if (query.tab !== 'syllabus' || !section || !subject) return STAFF_TODAY
      return { pathname: '/(staff)/class', params: { section, subject, tab: 'syllabus' } }
    }
    default:
      return STAFF_TODAY
  }
}

export function routeForLink(link: string, children: readonly { id: string }[], session: LinkSession = 'parent'): LinkRoute {
  if (session === 'staff') return staffRouteForLink(link)
  const parts = splitLink(link)
  if (!parts) return HOME
  const { path, query } = parts

  // Optional ids must be safe when present.
  const id = (name: string): string | null | undefined => {
    const value = query[name]
    if (value === undefined) return undefined
    return SAFE_ID.test(value) ? value : null
  }
  const child = id('child')
  if (child === null) return HOME
  if (child !== undefined && !children.some((c) => c.id === child)) return HOME
  const withChild = (route: LinkRoute): LinkRoute => (child ? { ...route, childId: child } : route)

  switch (path) {
    case '/parent/inbox': {
      if (query.tab === 'messages') return { pathname: '/(parent)/inbox', params: { tab: 'messages' } }
      if (query.tab === 'circulars') {
        const circular = id('id')
        if (circular === null) return HOME
        return { pathname: '/(parent)/inbox', params: circular ? { tab: 'circulars', id: circular } : { tab: 'circulars' } }
      }
      return HOME
    }
    case '/parent/attendance':
      return withChild({ pathname: '/(parent)/attendance', params: {} })
    case '/parent/fees':
      return withChild({ pathname: '/(parent)/fees', params: {} })
    case '/parent/learning': {
      if (query.tab === 'homework') {
        const hw = id('hw')
        if (hw === null) return HOME
        return withChild({ pathname: '/(parent)/learning', params: hw ? { tab: 'homework', hw } : { tab: 'homework' } })
      }
      if (query.tab === 'marks') {
        const exam = id('exam')
        if (exam === null) return HOME
        return withChild({ pathname: '/(parent)/learning', params: exam ? { tab: 'marks', exam } : { tab: 'marks' } })
      }
      return HOME
    }
    default:
      return HOME
  }
}
