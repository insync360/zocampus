// Writes assets/*.png from the web app's PNG icons. Staging icons get an amber badge (the "warn" token,
// #D97706) in the corner so the two installed apps can be told apart at a glance.
// Run: node apps/mobile/scripts/make-icons.mjs   (uses pngjs, already in the workspace tree)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const icons = path.join(here, '../../../public/icons')
const out = path.join(here, '../assets')
fs.mkdirSync(out, { recursive: true })

const read = (name) => PNG.sync.read(fs.readFileSync(path.join(icons, name)))
const write = (name, png) => fs.writeFileSync(path.join(out, name), PNG.sync.write(png))

function badge(src, cx, cy, r) {
  const png = new PNG({ width: src.width, height: src.height })
  src.data.copy(png.data)
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const d = Math.hypot(x - cx, y - cy)
      const i = (png.width * y + x) << 2
      if (d <= r - 4) {
        png.data.set([0xd9, 0x77, 0x06, 255], i)
      } else if (d <= r) {
        png.data.set([255, 255, 255, 255], i) // white ring
      }
    }
  }
  return png
}

const icon = read('icon-512.png')
const adaptive = read('maskable-512.png')
write('icon.png', icon)
write('adaptive-icon.png', adaptive)
write('icon-staging.png', badge(icon, icon.width * 0.78, icon.height * 0.78, icon.width * 0.14))
write('adaptive-icon-staging.png', badge(adaptive, adaptive.width * 0.66, adaptive.height * 0.66, adaptive.width * 0.1))
write('splash.png', icon)
console.log('icons written to', out)
