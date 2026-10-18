// Takes the install and Play listing screenshots (Prompt 38) from a running copy of the app with the demo school
// (invented people only), in headless Chromium. Run by hand when the screens change; the PNGs are committed.
//
//   APP_URL=http://localhost:5299 API_URL=http://localhost:3038 PLAYWRIGHT_DIR=<folder with playwright> \
//     [CHROMIUM_PATH=<chrome.exe>] node scripts/pwa/capture-screenshots.mjs
//
// It signs in as the demo parent (Suresh) with the code from the development outbox, so it only works against a
// local development API (the outbox does not exist in production). Phone pictures are 1080 x 1920 (Play wants 9:16),
// the laptop picture 1280 x 800. Playwright is taken from PLAYWRIGHT_DIR: it is not a dependency of this repo.
import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const APP = process.env.APP_URL ?? 'http://localhost:5299'
const API = process.env.API_URL ?? 'http://localhost:3038'
const PHONE = '9845022187' // the demo parent in server/db/seed/aarambh.json
if (!process.env.PLAYWRIGHT_DIR) {
  console.error('Set PLAYWRIGHT_DIR to a folder that has playwright installed (its node_modules).')
  process.exit(2)
}
const { chromium } = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR), 'package.json'))('playwright')

const STORE = 'apps/android-twa/store/screenshots'
/** [file, path in the app, also used by the web manifest] */
const PHONE_SHOTS = [
  ['phone-1-home.png', '/parent', true],
  ['phone-2-attendance.png', '/parent/attendance', true],
  ['phone-3-fees.png', '/parent/fees', true],
  ['phone-4-learning.png', '/parent/learning', false],
  ['phone-5-inbox.png', '/parent/inbox', false],
]

async function signIn(page) {
  await fetch(`${API}/api/dev/outbox`, { method: 'DELETE' })
  await page.goto(`${APP}/sign-in?school=aarambh`)
  await page.getByLabel('Mobile number').fill(PHONE)
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.getByLabel(/code/i).waitFor()
  // The code reaches the outbox a moment after the screen moves on.
  let code
  for (let i = 0; i < 20 && !code; i++) {
    const { messages } = await (await fetch(`${API}/api/dev/outbox?to=%2B91${PHONE}`)).json()
    code = messages.findLast((m) => m.purpose === 'sign_in_code')?.code
    if (!code) await page.waitForTimeout(250)
  }
  if (!code) throw new Error('No sign-in code in the development outbox')
  await page.getByLabel(/code/i).fill(code)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL('**/parent')
}

async function shoot(context, path, file) {
  const page = await context.newPage()
  await page.goto(`${APP}${path}`)
  // The first open of each page shows a skeleton for a moment; then the data arrives.
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(1500)
  mkdirSync(dirname(file), { recursive: true })
  await page.screenshot({ path: file })
  await page.close()
  console.log(file)
}

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})
try {
  // 360 x 640 CSS pixels at 3x: a common Android phone, and exactly 1080 x 1920.
  const phone = await browser.newContext({
    viewport: { width: 360, height: 640 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  })
  // No banners in the pictures: the install and notification offers are dismissed for this browser.
  await phone.addInitScript(() => {
    localStorage.setItem('school-os-install-alerts-dismissed', JSON.stringify({ at: Date.now(), count: 3 }))
  })
  const first = await phone.newPage()
  await signIn(first)
  await first.close()
  for (const [name, path, inManifest] of PHONE_SHOTS) {
    const file = join(root, STORE, name)
    await shoot(phone, path, file)
    if (inManifest) copyFileSync(file, join(root, 'public/screenshots', name))
  }
  const state = await phone.storageState()
  await phone.close()

  const laptop = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    storageState: state,
    serviceWorkers: 'block',
  })
  mkdirSync(join(root, 'public/screenshots'), { recursive: true })
  await shoot(laptop, '/parent', join(root, 'public/screenshots/wide-1-home.png'))
  await laptop.close()
} finally {
  await browser.close()
}
