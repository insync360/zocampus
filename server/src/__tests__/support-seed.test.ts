// The seed writes a generated local support sign-in into the git-ignored .env (Prompt 33): it fills in what is
// missing and never changes a value that is already there.
import { describe, expect, it } from 'vitest'
import { mergeEnvValues, newLocalPassword } from '../db/seed/support-demo'

describe('mergeEnvValues', () => {
  it('appends missing names under one comment, fills empty ones, and leaves set ones alone', () => {
    const before = 'A=1\nDEMO_SUPPORT_EMAIL=\nDEMO_SUPPORT_PASSWORD=kept\n'
    const after = mergeEnvValues(
      before,
      { DEMO_SUPPORT_EMAIL: 'support@schoolos.local', DEMO_SUPPORT_PASSWORD: 'new', DEMO_SUPPORT_TOTP_SECRET: 'ABC' },
      'generated',
    )
    expect(after).toBe(
      'A=1\nDEMO_SUPPORT_EMAIL=support@schoolos.local\nDEMO_SUPPORT_PASSWORD=kept\n\n# generated\nDEMO_SUPPORT_TOTP_SECRET=ABC\n',
    )
    // A second run changes nothing.
    expect(mergeEnvValues(after, { DEMO_SUPPORT_TOTP_SECRET: 'XYZ' }, 'generated')).toBe(after)
  })

  it('a name that only looks similar is not taken for it', () => {
    expect(mergeEnvValues('XDEMO_SUPPORT_EMAIL=a\n', { DEMO_SUPPORT_EMAIL: 'b' }, 'c')).toContain(
      '\nDEMO_SUPPORT_EMAIL=b\n',
    )
  })

  it('local passwords are long and different every time', () => {
    expect(newLocalPassword()).toMatch(/^[A-Za-z0-9_-]{24}$/)
    expect(newLocalPassword()).not.toBe(newLocalPassword())
  })
})
