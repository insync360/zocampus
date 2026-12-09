// "Copy invite link" (launch fix, 9 Dec 2026): the dialog that shows a staff member's one-time sign-in link once, for
// the office to share by hand. It says who it's for, when it expires (in India time), that it works once and is shown
// only now, and warns that anyone with it can set the person's password. Rendered to HTML with react-dom/server (no
// DOM); the data-layer call is checked against a stub client.
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ApiClient } from '@/lib/api'
import { copyStaffInviteLink } from '@/data/people/invites'
import { InviteLinkDetails } from '../InviteLinkDetails'

// The app's i18n sets <html lang> when it loads; Node has no document.
vi.hoisted(() => {
  const g = globalThis as { document?: unknown }
  g.document ??= { documentElement: {} }
})

const LINK = 'https://auth-a.zocampus.in/sign-in/invite#token=abcDEF0123456789abcDEF0123456789abcDEF01234'

const decode = (html: string) => html.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"')

describe('InviteLinkDetails', () => {
  it('shows the link with a Copy button, who it is for, when it expires, and the warning', () => {
    const html = decode(
      renderToStaticMarkup(
        <InviteLinkDetails invite={{ link: LINK, name: 'Priya Sharma', expiresAt: '2026-12-16T12:45:00.000Z', channel: 'phone' }} onCopy={() => {}} />,
      ),
    )
    expect(html).toContain(`value="${LINK}"`)
    expect(html).toContain('readOnly=""')
    expect(html).toContain('autoComplete="off"')
    expect(html).toMatch(/<button[^>]*>.*Copy link.*<\/button>/s)
    expect(html).toContain('Priya Sharma')
    // 12:45 UTC is 6:15 PM in India.
    expect(html).toContain('Expires Wed, 16 Dec 2026, 6:15 PM')
    expect(html).toContain('works once')
    expect(html).toContain("Anyone with this link can set this person's password")
    expect(html).toContain('send it only to Priya Sharma')
    expect(html).toContain('their phone number')
    expect(html).toContain('only time')
  })

  it('names the email when the invite proves an email', () => {
    const html = decode(
      renderToStaticMarkup(
        <InviteLinkDetails invite={{ link: LINK, name: 'Ravi Kumar', expiresAt: '2026-12-16T12:45:00.000Z', channel: 'email' }} onCopy={() => {}} />,
      ),
    )
    expect(html).toContain('their email address')
    expect(html).not.toContain('their phone number')
  })
})

describe('copyStaffInviteLink', () => {
  it('posts to the copy-link route with a fresh key and returns the link', async () => {
    const calls: unknown[] = []
    const client = {
      post: (path: string, body?: unknown, options?: { idempotencyKey?: string }) => (
        calls.push({ path, body, key: options?.idempotencyKey }),
        Promise.resolve({ inviteId: 'i1', expiresAt: '2026-12-16T12:45:00.000Z', link: LINK, name: 'Priya Sharma', channel: 'phone' })
      ),
    } as unknown as ApiClient
    const out = await copyStaffInviteLink({ staffId: 'S1', roles: ['teacher'] }, 'click-key', client)
    expect(out.link).toBe(LINK)
    expect(calls).toEqual([{ path: '/v1/auth/invites/link', body: { staffId: 'S1', roles: ['teacher'] }, key: 'click-key' }])
  })
})
