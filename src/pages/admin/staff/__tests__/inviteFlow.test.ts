// The staff card's "Invite to sign in" (inviteFlow.ts): at the demo school, "Copy a link" calls the real server and
// shows the real link, while "Send" stays pretended (the demo never messages anyone); a dev-switcher session makes
// nothing; the office can bind a copied link to the email instead of the phone.
import { describe, expect, it } from 'vitest'
import type { StaffInviteLink } from '@/data/people/invites'
import { runStaffInvite, type InviteDeps, type InviteRequest } from '../inviteFlow'

const LINK: StaffInviteLink = {
  inviteId: 'i1',
  expiresAt: '2026-12-19T12:45:00.000Z',
  link: 'https://aarambh.zocampus.in/sign-in/invite?school=aarambh#token=abc',
  name: 'Priya Sharma',
  channel: 'phone',
}

function stub(copyResult: Promise<StaffInviteLink> = Promise.resolve(LINK)) {
  const calls = { send: [] as unknown[], copy: [] as unknown[], toasts: [] as string[] }
  let keys = 0
  const deps: InviteDeps = {
    send: (input, key) => (calls.send.push({ input, key }), Promise.resolve({ inviteId: 'i2', expiresAt: LINK.expiresAt })),
    copy: (input, key) => (calls.copy.push({ input, key }), copyResult),
    newKey: () => `key-${++keys}`,
    toast: {
      success: (m) => void calls.toasts.push(`success:${m}`),
      info: (m) => void calls.toasts.push(`info:${m}`),
      error: (m) => void calls.toasts.push(`error:${m}`),
    },
  }
  return { deps, calls }
}

const base: InviteRequest = {
  delivery: 'link',
  serverSession: true,
  real: false,
  staffId: '0192f000-0000-7000-8000-000000000001',
  roles: ['teacher'],
  name: 'Priya Sharma',
  label: 'Teacher',
  sendKey: 'form-key',
}

describe('runStaffInvite', () => {
  it('at the demo school, Copy a link calls the server and returns the real link, with a fresh key per click', async () => {
    const { deps, calls } = stub()
    const first = await runStaffInvite(base, deps)
    const second = await runStaffInvite(base, deps)
    expect(first).toEqual({ kind: 'link', invite: LINK })
    expect(second.kind).toBe('link')
    expect(calls.copy).toEqual([
      { input: { staffId: base.staffId, roles: ['teacher'] }, key: 'key-1' },
      { input: { staffId: base.staffId, roles: ['teacher'] }, key: 'key-2' },
    ])
    expect(calls.send).toEqual([])
    expect(calls.toasts).toEqual([])
  })

  it('at the demo school, Send is still pretended: nothing reaches the server', async () => {
    for (const delivery of ['phone', 'email'] as const) {
      const { deps, calls } = stub()
      expect(await runStaffInvite({ ...base, delivery }, deps)).toEqual({ kind: 'done' })
      expect(calls.send).toEqual([])
      expect(calls.copy).toEqual([])
      expect(calls.toasts).toEqual(['success:Invite sent'])
    }
  })

  it('a dev-switcher session (no server) makes no link', async () => {
    const { deps, calls } = stub()
    expect(await runStaffInvite({ ...base, serverSession: false }, deps)).toEqual({ kind: 'done' })
    expect(calls.copy).toEqual([])
    expect(calls.toasts).toEqual(['info:Invite link not made'])
  })

  it('binds a copied link to the email when the office picks it', async () => {
    const { deps, calls } = stub()
    await runStaffInvite({ ...base, real: true, signInWith: 'email' }, deps)
    expect(calls.copy).toEqual([{ input: { staffId: base.staffId, roles: ['teacher'], channel: 'email' }, key: 'key-1' }])
  })

  it('at a real school, Send calls the server with the form key', async () => {
    const { deps, calls } = stub()
    expect(await runStaffInvite({ ...base, real: true, delivery: 'phone' }, deps)).toEqual({ kind: 'done' })
    expect(calls.send).toEqual([{ input: { staffId: base.staffId, roles: ['teacher'], channel: 'phone' }, key: 'form-key' }])
  })

  it('a failed copy keeps the panel open and shows why; a person with no server id is refused', async () => {
    const failing = stub(Promise.reject(new Error('This staff member has no email on record.')))
    expect(await runStaffInvite(base, failing.deps)).toEqual({ kind: 'failed' })
    expect(failing.calls.toasts).toEqual(['error:Invite link not made'])
    const { deps, calls } = stub()
    expect(await runStaffInvite({ ...base, staffId: undefined }, deps)).toEqual({ kind: 'failed' })
    expect(calls.copy).toEqual([])
  })
})
