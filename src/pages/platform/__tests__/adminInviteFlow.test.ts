// The platform console's "Invite admin" dialog (adminInviteFlow.ts): "Copy a link" posts to the copy route with a
// fresh key per click and returns the one-time link to show once; a send the server can't deliver here
// (channel_not_configured) lands under the delivery choice; the card says when a link was copied, not sent.
import { describe, expect, it } from 'vitest'
import type { AdminInviteLinkResponse } from '@shared/onboarding'
import { ApiError } from '@/lib/api'
import { adminInviteErrors, adminInviteSummary, submitAdminInvite, type AdminInviteApi } from '../adminInviteFlow'

const LINKED: AdminInviteLinkResponse = {
  staffId: 's1',
  channel: 'email',
  expiresAt: '2026-12-19T12:45:00.000Z',
  name: 'Anil Kumar',
  link: 'https://pilot-one.zocampus.in/sign-in/invite?school=pilot-one#token=abc',
}

function stub(fail?: ApiError) {
  const calls: unknown[] = []
  let keys = 0
  const api: AdminInviteApi = {
    inviteAdmin: (id, body) => {
      calls.push({ route: 'send', id, body })
      return fail ? Promise.reject(fail) : Promise.resolve({ staffId: 's1', channel: body.channel, expiresAt: LINKED.expiresAt })
    },
    copyAdminInviteLink: (id, body, key) => {
      calls.push({ route: 'link', id, body, key })
      return fail ? Promise.reject(fail) : Promise.resolve(LINKED)
    },
    newKey: () => `key-${++keys}`,
  }
  return { api, calls }
}

const form = { name: ' Anil Kumar ', channel: 'email' as const, address: 'anil@pilotone.in ', delivery: 'link' as const }

describe('submitAdminInvite', () => {
  it('Copy a link: posts to the copy route with a fresh key each time and returns the link to show once', async () => {
    const { api, calls } = stub()
    expect(await submitAdminInvite('sch', form, api)).toEqual({ kind: 'link', invite: LINKED })
    await submitAdminInvite('sch', form, api)
    expect(calls).toEqual([
      { route: 'link', id: 'sch', body: { name: 'Anil Kumar', channel: 'email', email: 'anil@pilotone.in' }, key: 'key-1' },
      { route: 'link', id: 'sch', body: { name: 'Anil Kumar', channel: 'email', email: 'anil@pilotone.in' }, key: 'key-2' },
    ])
  })

  it('Send: posts to the send route and never returns a link', async () => {
    const { api, calls } = stub()
    const out = await submitAdminInvite('sch', { ...form, channel: 'phone', address: '98412 34567', delivery: 'send' }, api)
    expect(out).toEqual({ kind: 'sent', name: 'Anil Kumar', channel: 'phone' })
    expect(calls).toEqual([{ route: 'send', id: 'sch', body: { name: 'Anil Kumar', channel: 'phone', phone: '98412 34567' } }])
  })

  it('a send nothing can deliver here is reported under the delivery choice', async () => {
    const refused = new ApiError({ code: 'channel_not_configured', status: 409, message: 'Nothing can send email here yet.' })
    const { api } = stub(refused)
    expect(await submitAdminInvite('sch', { ...form, delivery: 'send' }, api)).toEqual({
      kind: 'failed',
      field: 'delivery',
      message: 'Nothing can send email here yet.',
    })
  })

  it('a refusal for a Draft school is shown as it comes', async () => {
    const { api } = stub(new ApiError({ code: 'conflict', status: 409, message: 'Invites go out once the school is in Setup.' }))
    expect(await submitAdminInvite('sch', form, api)).toEqual({ kind: 'failed', message: 'Invites go out once the school is in Setup.' })
  })
})

describe('adminInviteErrors', () => {
  it('needs a name and an address that fits the channel', () => {
    expect(adminInviteErrors({ ...form, name: ' ', address: 'nope' })).toEqual({
      name: 'Enter the admin’s name.',
      address: 'Enter an email address.',
    })
    expect(adminInviteErrors({ ...form, channel: 'phone', address: '12345' })).toEqual({ address: 'Enter a 10-digit mobile number.' })
    expect(adminInviteErrors({ ...form, channel: 'phone', address: '+91 98412 34567' })).toEqual({})
  })
})

describe('adminInviteSummary', () => {
  const at = (iso: string) => iso.slice(0, 10)
  const invite = { name: 'Anil Kumar', channel: 'email' as const, sentAt: '2026-12-12T05:00:00.000Z', expiresAt: '2026-12-19T05:00:00.000Z', status: 'pending' as const }
  it('says a copied link was made, not sent', () => {
    expect(adminInviteSummary({ ...invite, delivery: 'link' }, at)).toBe(
      'Anil Kumar · link copied, nothing sent (signs in with email) · made 2026-12-12 · expires 2026-12-19',
    )
  })
  it('keeps the sent wording for a sent invite', () => {
    expect(adminInviteSummary({ ...invite, delivery: 'sent', channel: 'phone', status: 'accepted' }, at)).toBe(
      'Anil Kumar · by SMS · sent 2026-12-12',
    )
  })
})
