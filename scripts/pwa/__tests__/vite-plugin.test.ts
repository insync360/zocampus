// The Vite plugin's hooks (Prompt 38), run on a throwaway project: the build emits the manifest and
// /.well-known/assetlinks.json, fills sw.js in with this build's facts, and fails on a bad fingerprint or a missing
// shell file instead of shipping them.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { SHELL_FILES } from '../../../shared/installApp.ts'
import { installFiles } from '../vite-plugin.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const FINGERPRINT = Array.from({ length: 32 }, () => 'AB').join(':')
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

function project(fingerprints: string[], { skipShellFile }: { skipShellFile?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'p38-plugin-'))
  dirs.push(root)
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  write('apps/android-twa/signing-fingerprints.json', JSON.stringify({ sha256: fingerprints }))
  write('public/sw.js', readFileSync(join(ROOT, 'public/sw.js'), 'utf8'))
  // What `vite build` leaves in dist before closeBundle: index.html, the hashed entry, and public/ copied over.
  write('dist/index.html', '<div id="root"></div><script type="module" src="/assets/index-abc.js"></script>')
  write('dist/assets/index-abc.js', 'console.log(1)')
  write('dist/sw.js', 'copied from public')
  for (const file of SHELL_FILES) if (file !== skipShellFile) write(`dist${file}`, 'x')
  return root
}

function run(root: string) {
  const plugin = installFiles()
  const emitted = new Map<string, string>()
  const hook = <T extends (...args: never[]) => unknown>(h: unknown) => h as T
  hook<(c: unknown) => void>(plugin.configResolved)({ root, build: { outDir: 'dist' }, command: 'build' })
  hook<(this: unknown) => void>(plugin.generateBundle).call({
    emitFile: ({ fileName, source }: { fileName: string; source: string }) => emitted.set(fileName, source),
  })
  hook<() => void>(plugin.closeBundle)()
  return emitted
}

describe('the install-files plugin', () => {
  it('emits the manifest and Digital Asset Links, and fills the worker in', () => {
    const root = project([FINGERPRINT])
    const emitted = run(root)
    expect(JSON.parse(emitted.get('manifest.webmanifest')!).name).toBe('ZoCampus')
    const links = JSON.parse(emitted.get('.well-known/assetlinks.json')!)
    expect(links[0].target).toEqual({
      namespace: 'android_app',
      package_name: 'in.zocampus.app',
      sha256_cert_fingerprints: [FINGERPRINT],
    })
    const apple = JSON.parse(emitted.get('.well-known/apple-app-site-association')!)
    expect(apple.applinks.details[0].appIDs).toEqual(['APPLE_TEAM_ID.in.zocampus.app'])
    const sw = readFileSync(join(root, 'dist/sw.js'), 'utf8')
    const build = JSON.parse(/const BUILD = (.*)\n/.exec(sw)![1]!)
    expect(build.entry).toEqual(['/assets/index-abc.js'])
    expect(build.precache).toEqual([...SHELL_FILES, '/assets/index-abc.js'])
    expect(build.version).toMatch(/^[0-9a-f]{16}$/)
    expect(sw).toContain("self.addEventListener('fetch'")
  })

  it('emits an empty Digital Asset Links list while there is no signing key', () => {
    expect(run(project([])).get('.well-known/assetlinks.json')!.trim()).toBe('[]')
  })

  it('fails the build on a malformed fingerprint', () => {
    expect(() => run(project(['REPLACE_ME']))).toThrow(/fingerprints/)
  })

  it('fails the build when a file the worker keeps is missing', () => {
    expect(() => run(project([], { skipShellFile: '/offline.html' }))).toThrow(/offline\.html/)
  })
})
