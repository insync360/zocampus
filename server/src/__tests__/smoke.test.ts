import { describe, expect, it } from 'vitest'

describe('test tooling', () => {
  it('runs server tests in a Node environment', () => {
    expect(typeof process.versions.node).toBe('string')
    expect('window' in globalThis).toBe(false)
  })
})
