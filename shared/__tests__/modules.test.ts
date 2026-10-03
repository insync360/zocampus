import { describe, expect, it } from 'vitest'
import { PERMISSION_MODULES } from '../permissions'
import { effectiveModules, moduleAvailable, refusedModules, V1_1_MODULES } from '../modules'

describe('v1.1 modules (PLAT-9)', () => {
  it('are admissions, operations (transport, library, gate) and Ask AI', () => {
    expect(V1_1_MODULES).toEqual(['adm', 'ops', 'ai'])
  })

  it('are available only in the demo school; every other module everywhere', () => {
    for (const key of PERMISSION_MODULES) {
      expect(moduleAvailable(key, true)).toBe(true)
      expect(moduleAvailable(key, false)).toBe(!V1_1_MODULES.includes(key as never))
    }
  })

  it('a real school: v1 modules are on unless switched off; v1.1 modules are off whatever is saved', () => {
    const on = effectiveModules({ fin: false, adm: true, ai: true }, false)
    expect(on).toEqual({
      adm: false,
      stu: true,
      att: true,
      aca: true,
      fin: false,
      hr: true,
      com: true,
      ops: false,
      rep: true,
      ai: false,
    })
  })

  it('the demo school: everything on unless switched off', () => {
    const on = effectiveModules({ ops: false }, true)
    expect(Object.entries(on).filter(([, v]) => !v)).toEqual([['ops', false]])
  })

  it('refuses switching a v1.1 module on in a real school, and allows switching it off', () => {
    expect(refusedModules({ adm: true, fin: true }, false)).toEqual(['adm'])
    expect(refusedModules({ adm: false, ai: false }, false)).toEqual([])
    expect(refusedModules({ adm: true, ai: true }, true)).toEqual([])
  })
})
