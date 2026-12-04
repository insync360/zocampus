// The channel a fee reminder goes on (the principal's Money: "Send in app" or "Send on WhatsApp"). The body names it
// ('app' | 'whatsapp'), checked with zod; 'whatsapp' is refused with channel_not_configured unless a WhatsApp provider
// is wired and the school has WhatsApp switched on. The older `paid` flag (the console's Defaulters tab) still works,
// but not together with a channel.
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { reminderChannelPlan, whatsappReminderState } from '../fees/reminder-channel'
import { AppError, ERROR_STATUS } from '../lib/errors'
import { reminderBody } from '../routes/fees-reports-schemas'

const ids = [randomUUID()]

describe('reminderBody: the channel', () => {
  it('takes "app" or "whatsapp", or no channel at all', () => {
    expect(reminderBody.safeParse({ studentIds: ids, channel: 'app' }).success).toBe(true)
    expect(reminderBody.safeParse({ studentIds: ids, channel: 'whatsapp' }).success).toBe(true)
    expect(reminderBody.safeParse({ studentIds: ids }).success).toBe(true)
    expect(reminderBody.safeParse({ studentIds: ids, paid: true }).success).toBe(true)
  })

  it('refuses any other channel, a channel that is not a string, and a channel with the old paid flag', () => {
    for (const channel of ['sms', 'email', 'push', 'WHATSAPP', '', 1, null, true]) {
      expect(reminderBody.safeParse({ studentIds: ids, channel }).success, String(channel)).toBe(false)
    }
    expect(reminderBody.safeParse({ studentIds: ids, channel: 'app', paid: true }).success).toBe(false)
    expect(reminderBody.safeParse({ studentIds: ids, channel: 'whatsapp', paid: false }).success).toBe(false)
  })
})

describe('whatsappReminderState', () => {
  it('is not_connected while no WhatsApp provider is wired, whatever the school has on', () => {
    expect(whatsappReminderState(false, ['whatsapp', 'sms'])).toBe('not_connected')
    expect(whatsappReminderState(false, [])).toBe('not_connected')
  })

  it('with a provider wired: available when the school has WhatsApp on, else off_for_school', () => {
    expect(whatsappReminderState(true, ['whatsapp'])).toBe('available')
    expect(whatsappReminderState(true, ['sms'])).toBe('off_for_school')
    expect(whatsappReminderState(true, [])).toBe('off_for_school')
  })
})

describe('reminderChannelPlan', () => {
  it('"app" is push and in-app only: never a paid message', () => {
    for (const state of ['available', 'not_connected', 'off_for_school'] as const) {
      expect(reminderChannelPlan({ channel: 'app' }, state)).toEqual({ paid: false, whatsappOnly: false })
    }
  })

  it('"whatsapp" is refused with channel_not_configured (409) unless WhatsApp is available', () => {
    expect(ERROR_STATUS.channel_not_configured).toBe(409)
    for (const state of ['not_connected', 'off_for_school'] as const) {
      let thrown: unknown
      try {
        reminderChannelPlan({ channel: 'whatsapp' }, state)
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(AppError)
      expect((thrown as AppError).code).toBe('channel_not_configured')
      expect((thrown as AppError).details).toEqual({ channel: 'whatsapp', state })
    }
  })

  it('"whatsapp" when available: the app plus WhatsApp, and never SMS', () => {
    expect(reminderChannelPlan({ channel: 'whatsapp' }, 'available')).toEqual({ paid: true, whatsappOnly: true })
  })

  it('no channel: the paid flag as before (the console’s Defaulters tab)', () => {
    expect(reminderChannelPlan({}, 'not_connected')).toEqual({ paid: false, whatsappOnly: false })
    expect(reminderChannelPlan({ paid: true }, 'not_connected')).toEqual({ paid: true, whatsappOnly: false })
    expect(reminderChannelPlan({ paid: false }, 'available')).toEqual({ paid: false, whatsappOnly: false })
  })
})
