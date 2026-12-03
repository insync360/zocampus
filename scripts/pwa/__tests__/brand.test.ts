// The product is ZoCampus (decided 3 Oct 2026). Nothing the app or the server can show says the old name: every tracked
// source file is checked, except merged migrations (never edited) and tests that name the old value a migration writes.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const OLD = ['School', 'OS']

it('no screen, message, file or page title uses the old product name', () => {
  const files = execFileSync('git', ['ls-files', 'src', 'shared', 'server/src', 'apps', 'public', 'index.html'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((f) => f && !/\.(png|md)$/.test(f) && !f.includes('__tests__'))
  expect(files.length).toBeGreaterThan(300)
  const old = new RegExp(OLD.join('(\\s+|%20|\\+|&nbsp;)'))
  expect(files.filter((f) => old.test(readFileSync(join(ROOT, f), 'utf8')))).toEqual([])
  // Written ZoCampus since 3 Dec 2026 (the logo's spelling); addresses stay lowercase (zocampus.in).
  expect(files.filter((f) => /Zocampus/.test(readFileSync(join(ROOT, f), 'utf8')))).toEqual([])
})

it('the page title is the product, not one school', () => {
  expect(readFileSync(join(ROOT, 'index.html'), 'utf8')).toContain('<title>ZoCampus</title>')
})
