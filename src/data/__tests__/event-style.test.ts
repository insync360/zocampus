// The web's calendar colours (EVENT_STYLE) follow the one rule in shared/ that the native app reads too.
import { describe, expect, it } from 'vitest'
import { CALENDAR_EVENT_TONE, CALENDAR_EVENT_TYPES } from '@shared/circulars'
import { EVENT_STYLE } from '@/lib/design'

const MODULE_CLASS = { academics: 'aca', communication: 'com', operations: 'ops', finance: 'fin' } as const

describe('EVENT_STYLE', () => {
  it('colours every event type as CALENDAR_EVENT_TONE says', () => {
    expect(Object.keys(EVENT_STYLE).sort()).toEqual([...CALENDAR_EVENT_TYPES].sort())
    for (const type of CALENDAR_EVENT_TYPES) {
      const tone = CALENDAR_EVENT_TONE[type]
      if (tone === 'neutral') {
        expect(EVENT_STYLE[type].dot).toContain('ink3')
        expect(EVENT_STYLE[type].chip).toContain('bg-paper2')
      } else {
        expect(EVENT_STYLE[type].dot).toBe(`bg-${MODULE_CLASS[tone]}`)
        expect(EVENT_STYLE[type].chip).toBe(`bg-${MODULE_CLASS[tone]}-tint text-${MODULE_CLASS[tone]}`)
      }
    }
  })
})
