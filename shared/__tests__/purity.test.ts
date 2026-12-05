// shared/ is pure TypeScript for the web app, the server and the native app: no React, no DOM, no Node, no src/ or
// server/. The compiler already refuses DOM and Node types there; this test also refuses imports of platform code.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SHARED_ROOT = fileURLToPath(new URL('..', import.meta.url))
const FORBIDDEN =
  /^(react($|[-/])|react-native|react-dom|expo($|[-/])|@\/|(\.\.\/)+(src|server)(\/|$)|node:|(fs|path|os|crypto|child_process|http|https|url|util|stream|buffer)(\/|$))/

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : tsFiles(path)
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : []
  })
}

function specifiers(source: string): string[] {
  const found: string[] = []
  const pattern =
    /(?:^|\n)\s*(?:import|export)\b[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const m of source.matchAll(pattern)) found.push((m[1] ?? m[2] ?? m[3])!)
  return found
}

describe('shared purity', () => {
  it('the scan catches nested relative, bare Node and platform imports, and lets shared code through', () => {
    const source = [
      "import a from '../../src/x'",
      "import b from '../../server/y'",
      "import { c } from 'fs'",
      "import d from 'react-native'",
      "export * from 'node:path'",
      "import e from './x'",
      "import f from '../format'",
      "import type { g } from '../locales/types'",
    ].join('\n')
    const specs = specifiers(source)
    expect(specs).toHaveLength(8)
    expect(specs.filter((spec) => FORBIDDEN.test(spec))).toEqual([
      '../../src/x',
      '../../server/y',
      'fs',
      'react-native',
      'node:path',
    ])
  })

  it('shared never imports platform code', () => {
    const offenders: string[] = []
    for (const file of tsFiles(SHARED_ROOT)) {
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        if (FORBIDDEN.test(spec)) offenders.push(`${file}: ${spec}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('shared/locales exists', () => {
    expect(existsSync(join(SHARED_ROOT, 'locales/en/common.ts'))).toBe(true)
  })
})
