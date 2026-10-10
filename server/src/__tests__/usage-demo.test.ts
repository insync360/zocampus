// The local Usage & cost demo (Prompt 31, src/db/seed/usage-demo.ts): where it may run, and that its made-up messages
// are repeatable and obey message_log's billing rules.
import { describe, expect, it } from 'vitest'
import { billedPaise } from '@shared/messaging'
import { istDayOf } from '@shared/usage'
import { demoMessages, usageDemoAllowed } from '../db/seed/usage-demo'

describe('usageDemoAllowed', () => {
  it('is a developer’s machine only: never on RDS, never through a tunnel, never in production', () => {
    expect(usageDemoAllowed({ nodeEnv: 'development', onRds: false, remote: false })).toBe(true)
    expect(usageDemoAllowed({ nodeEnv: 'test', onRds: false, remote: false })).toBe(true)
    expect(usageDemoAllowed({ nodeEnv: 'production', onRds: false, remote: false })).toBe(false)
    expect(usageDemoAllowed({ nodeEnv: undefined, onRds: false, remote: false })).toBe(false)
    expect(usageDemoAllowed({ nodeEnv: 'development', onRds: true, remote: false })).toBe(false)
    expect(usageDemoAllowed({ nodeEnv: 'development', onRds: false, remote: true })).toBe(false)
  })
})

describe('demoMessages', () => {
  const end = new Date('2026-10-11T06:00:00.000Z')
  const messages = demoMessages('pilot-one', '2026-09-01', '2026-10-11', 1, end)

  it('makes the same messages every time, with keys that never repeat', () => {
    expect(demoMessages('pilot-one', '2026-09-01', '2026-10-11', 1, end)).toEqual(messages)
    expect(new Set(messages.map((m) => m.key)).size).toBe(messages.length)
    expect(messages.length).toBeGreaterThan(100)
  })

  it('stays inside the range and never in the future', () => {
    for (const m of messages) {
      expect(m.at.getTime()).toBeLessThanOrEqual(end.getTime())
      expect(istDayOf(m.at) >= '2026-09-01' && istDayOf(m.at) <= '2026-10-11').toBe(true)
      expect(m.key.startsWith(istDayOf(m.at))).toBe(true)
    }
  })

  it('bills only paid school messages, at cost plus 20%; codes and pushes are never billed', () => {
    for (const m of messages) {
      if (m.purpose === 'sign_in_code' || m.channel === 'push') expect(m.billedPaise).toBe(0)
      else expect(m.billedPaise).toBe(billedPaise(m.costPaise, 20))
      if (m.channel === 'push') expect(m.costPaise).toBe(0)
    }
    expect(messages.some((m) => m.billedPaise > 0)).toBe(true)
  })
})
