// Draws the icons the installed app needs (Prompt 38) from the owner's logo (brand/*.svg, traced from the PNGs the owner
// supplied in Dec 2026): the two vector icons in public/, and in headless Chromium every PNG. Run by hand when the logo
// changes; what it writes is committed:
//
//   PLAYWRIGHT_DIR=<a folder whose node_modules has playwright> [CHROMIUM_PATH=<chrome.exe>] node scripts/pwa/render-icons.mjs
//
// Playwright is not a dependency of this repo (the end-to-end suite is still to come), so the script takes it from
// wherever it is installed. scripts/pwa/__tests__/install-files.test.ts checks every file's real pixel size.
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const from = process.env.PLAYWRIGHT_DIR
if (!from) {
  console.error('Set PLAYWRIGHT_DIR to a folder that has playwright installed (its node_modules).')
  process.exit(2)
}
const { chromium } = createRequire(join(resolve(from), 'package.json'))('playwright')

const BLUE = '#261CC1'
/** A brand file's path and size. */
function art(name) {
  const svg = readFileSync(join(root, `scripts/pwa/brand/${name}.svg`), 'utf8')
  const [, w, h] = /viewBox="0 0 (\d+) (\d+)"/.exec(svg)
  return { d: / d="([^"]+)"/.exec(svg)[1], w: Number(w), h: Number(h) }
}
/** White artwork, `height` tall, centred in a box. */
function centred({ d, w, h }, boxW, boxH, height) {
  const k = height / h
  const x = ((boxW - w * k) / 2).toFixed(3)
  const y = ((boxH - height) / 2).toFixed(3)
  return `<path fill="#fff" fill-rule="evenodd" transform="translate(${x} ${y}) scale(${k.toFixed(6)})" d="${d}"/>`
}
const SVG = 'xmlns="http://www.w3.org/2000/svg"'
const mark = art('mark')
const wordmark = art('wordmark')
const logo = `<svg ${SVG} viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${BLUE}"/>${centred(mark, 64, 64, 47)}</svg>`
// Maskable: the mark stays inside the safe circle (radius 40% of the side), whatever shape the launcher cuts.
const maskable = `<svg ${SVG} viewBox="0 0 64 64"><rect width="64" height="64" fill="${BLUE}"/>${centred(mark, 64, 64, 38)}</svg>`
// The mark alone, white on nothing: Android tints it (themed icons, the status-bar badge).
const monochrome = `<svg ${SVG} viewBox="0 0 64 64">${centred(mark, 64, 64, 38)}</svg>`
// The status-bar badge is tiny: the mark fills the square.
const badge = `<svg ${SVG} viewBox="0 0 64 64">${centred(mark, 64, 64, 62)}</svg>`
// Play's feature graphic (1024 x 500): the full logo on its blue. No screenshots, no claims.
const feature = `<svg ${SVG} viewBox="0 0 1024 500"><rect width="1024" height="500" fill="${BLUE}"/>${centred(wordmark, 1024, 500, 200)}</svg>`
writeFileSync(join(root, 'public/logo.svg'), `${logo}\n`)
writeFileSync(join(root, 'public/icon-maskable.svg'), `${maskable}\n`)

/** [file under the repo, svg, width, height, transparent background] */
const OUTPUT = [
  ['public/icons/icon-192.png', logo, 192, 192, true],
  ['public/icons/icon-512.png', logo, 512, 512, true],
  ['public/icons/maskable-192.png', maskable, 192, 192, false],
  ['public/icons/maskable-512.png', maskable, 512, 512, false],
  ['public/icons/monochrome-192.png', monochrome, 192, 192, true],
  ['public/icons/monochrome-512.png', monochrome, 512, 512, true],
  ['public/icons/badge-96.png', badge, 96, 96, true],
  // iOS ignores SVG and transparency for the home-screen icon: the full-bleed square, which iOS rounds itself.
  ['public/icons/apple-touch-icon.png', maskable, 180, 180, false],
  // Play Console: the 512 x 512 store icon (full square, Play rounds it) and the feature graphic.
  ['apps/android-twa/store/icon-512.png', maskable, 512, 512, false],
  ['apps/android-twa/store/feature-graphic-1024x500.png', feature, 1024, 500, false],
]

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})
try {
  for (const [file, svg, width, height, transparent] of OUTPUT) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
    const sized = svg.replace('<svg ', `<svg width="${width}" height="${height}" `)
    await page.setContent(`<body style="margin:0;background:transparent">${sized}</body>`)
    const out = join(root, file)
    mkdirSync(dirname(out), { recursive: true })
    await page.screenshot({ path: out, omitBackground: transparent, clip: { x: 0, y: 0, width, height } })
    await page.close()
    console.log(`${file} ${width}x${height}`)
  }
} finally {
  await browser.close()
}
