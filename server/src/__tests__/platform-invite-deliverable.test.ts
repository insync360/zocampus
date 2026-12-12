// "Invite admin" is honest about sending (Dec 2026): a sent invite is allowed only when a real provider is wired for
// its channel, or the logging stub shows the link (dev outbox, tests, staging with AUTH_LOG_CODES). Production with
// neither would drop the link while the console said "Invite pending", so the route refuses it (channel_not_configured).
import { describe, expect, it } from 'vitest'
import type { MessageChannel } from '@shared/uat'
import { inviteDeliverable } from '../auth/platform-invites'

const deps = (wired: MessageChannel[], logCodes: boolean) => ({
  config: { auth: { logCodes } } as never,
  messaging: { gateway: { wired: (c: MessageChannel) => wired.includes(c) } },
})

describe('inviteDeliverable', () => {
  it('production with no provider and no logged codes: neither email nor SMS can deliver', () => {
    expect(inviteDeliverable(deps([], false), 'email')).toBe(false)
    expect(inviteDeliverable(deps([], false), 'phone')).toBe(false)
  })

  it('a wired provider delivers its own channel only (an invite to a phone goes by SMS, never WhatsApp)', () => {
    expect(inviteDeliverable(deps(['email'], false), 'email')).toBe(true)
    expect(inviteDeliverable(deps(['email'], false), 'phone')).toBe(false)
    expect(inviteDeliverable(deps(['whatsapp'], false), 'phone')).toBe(false)
    expect(inviteDeliverable(deps(['sms'], false), 'phone')).toBe(true)
  })

  it('development, tests and staging with AUTH_LOG_CODES show the link, so sending stays allowed', () => {
    expect(inviteDeliverable(deps([], true), 'email')).toBe(true)
    expect(inviteDeliverable(deps([], true), 'phone')).toBe(true)
  })
})
