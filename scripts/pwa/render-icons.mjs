// Draws the raster icons the installed app needs (Prompt 38) from the two vector logos in public/, in headless
// Chromium. Run by hand when the logo changes; the PNGs it writes are committed:
//
//   PLAYWRIGHT_DIR=<a folder whose node_modules has playwright> [CHROMIUM_PATH=<chrome.exe>] node scripts/pwa/render-icons.mjs
//
// Playwright is not a dependency of this repo (the end-to-end suite is still to come), so the script takes it from
// wherever it is installed. scripts/pwa/__tests__/install-files.test.ts checks every file's real pixel size.
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const from = process.env.PLAYWRIGHT_DIR
if (!from) {
  console.error('Set PLAYWRIGHT_DIR to a folder that has playwright installed (its node_modules).')
  process.exit(2)
}
const { chromium } = createRequire(join(resolve(from), 'package.json'))('playwright')

const logo = readFileSync(join(root, 'public/logo.svg'), 'utf8')
const maskable = readFileSync(join(root, 'public/icon-maskable.svg'), 'utf8')
// The mark alone, white on nothing: Android tints it (themed icons, the status-bar badge). Drawn inside the
// maskable safe zone (the middle 80%).
const GLYPH = 'M32 19 44.4 47.5h-5.8l-2.5-6.2h-8.2l-2.5 6.2h-5.8L32 19Zm0 11.6-2.4 6.2h4.8L32 30.6Z'
const monochrome = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path fill="#fff" fill-rule="evenodd" d="${GLYPH}"/></svg>`
// The status-bar badge is tiny: the mark fills the square.
const badge = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="15 15 34 36"><path fill="#fff" fill-rule="evenodd" d="${GLYPH}"/></svg>`
// Play's feature graphic (1024 x 500): the mark and the name on the brand colour. No screenshots, no claims.
const feature = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 500"><rect width="1024" height="500" fill="#4338CA"/>
<g transform="translate(140 122) scale(4)"><path fill="#fff" fill-rule="evenodd" d="M32 13 48.5 51h-7.7l-3.4-8.2H26.6L23.2 51h-7.7L32 13Zm0 15.5-3.2 8.3h6.4L32 28.5Z"/></g>
<text x="420" y="255" font-family="'Plus Jakarta Sans','Noto Sans',Arial,sans-serif" font-weight="800" font-size="92" fill="#fff">Zocampus</text>
<text x="424" y="318" font-family="'Plus Jakarta Sans','Noto Sans',Arial,sans-serif" font-weight="500" font-size="32" fill="#E0E7FF">Your school, in one app</text></svg>`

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
