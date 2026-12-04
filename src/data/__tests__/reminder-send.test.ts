import { describe, expect, it } from 'vitest'
import { reminderKeys, reminderSentVia, whatsappBlock } from '@/data/fees/reminder-send'

const counter = () => {
  let n = 0
  return () => `key-${++n}`
}

describe('reminderKeys', () => {
  it('keeps the key for a retry of the same send (a lost response is replayed, not sent twice)', () => {
    const keys = reminderKeys(counter())
    expect(keys.keyFor('app', ['s1', 's2'])).toBe('key-1')
    expect(keys.keyFor('app', ['s1', 's2'])).toBe('key-1')
  })
  it('gives another channel its own key, and keeps each channel stable when switching back', () => {
    const keys = reminderKeys(counter())
    const app = keys.keyFor('app', ['s1'])
    const whatsapp = keys.keyFor('whatsapp', ['s1'])
    expect(whatsapp).not.toBe(app)
    expect(keys.keyFor('app', ['s1'])).toBe(app)
  })
  it('gives a different list of students a new key', () => {
    const keys = reminderKeys(counter())
    expect(keys.keyFor('app', ['s1'])).not.toBe(keys.keyFor('app', ['s1', 's2']))
  })
  it('starts a new send with a new key once one succeeds', () => {
    const keys = reminderKeys(counter())
    const first = keys.keyFor('whatsapp', ['s1'])
    keys.sent('whatsapp', ['s1'])
    expect(keys.keyFor('whatsapp', ['s1'])).not.toBe(first)
  })
})

describe('whatsappBlock', () => {
  it('lets the send go when WhatsApp messages would go', () => {
    expect(whatsappBlock({ accounts: 5, whatsapp: 3, notReached: 2 })).toBeNull()
  })
  it('blocks with "held back" when the messages would be held (test mode or the monthly cap)', () => {
    expect(whatsappBlock({ accounts: 5, whatsapp: 0, notReached: 5 })).toBe('held_back')
  })
  it('blocks with "no WhatsApp" when no guardian has WhatsApp', () => {
    expect(whatsappBlock({ accounts: 5, whatsapp: 0, notReached: 0 })).toBe('no_whatsapp')
  })
  it('says nothing extra when nobody would be reminded at all', () => {
    expect(whatsappBlock({ accounts: 0, whatsapp: 0, notReached: 0 })).toBeNull()
  })
})

describe('reminderSentVia', () => {
  it('says WhatsApp only when WhatsApp messages were planned', () => {
    expect(reminderSentVia('whatsapp', { paidFamilies: 2 })).toBe('whatsapp')
    expect(reminderSentVia('whatsapp', { paidFamilies: 0 })).toBe('app')
    expect(reminderSentVia('app', { paidFamilies: 0 })).toBe('app')
  })
})
