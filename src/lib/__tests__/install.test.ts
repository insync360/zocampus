// When the app offers to be installed (Prompt 38): after sign-in and never on first paint, never inside an installed
// app, remembered when dismissed, and by the right route on each platform.
import { describe, expect, it } from 'vitest'
import {
  dismissalHolds,
  INSTALL_MAX_DISMISSALS,
  INSTALL_SETTLE_MS,
  INSTALL_SNOOZE_DAYS,
  installOffer,
  installRoute,
  nextDismissal,
  parseDismissal,
  platformOf,
  type InstallContext,
  type InstallMoment,
} from '../install'

const UA = {
  androidChrome:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
  iphoneSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  iphoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0.0.0 Mobile/15E148 Safari/604.1',
  ipadSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  desktopChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
}

const NOW = Date.UTC(2026, 9, 11)
const DAY = 24 * 60 * 60 * 1000

const context = (over: Partial<InstallContext> = {}): InstallContext => ({
  platform: 'android',
  installed: false,
  signedIn: true,
  supportView: false,
  consoleRole: false,
  canPrompt: true,
  playStoreLive: false,
  dismissal: null,
  now: NOW,
  ...over,
})
const afterSignIn: InstallMoment = { signedInThisLoad: true, shellUpMs: 0, pushOfferOpen: false }
const firstPaint: InstallMoment = { signedInThisLoad: false, shellUpMs: 0, pushOfferOpen: false }
const settled: InstallMoment = { signedInThisLoad: false, shellUpMs: INSTALL_SETTLE_MS, pushOfferOpen: false }

describe('which platform this is', () => {
  it('tells Android, iPhone Safari, other iOS browsers and the rest apart', () => {
    expect(platformOf(UA.androidChrome)).toBe('android')
    expect(platformOf(UA.iphoneSafari, 'iPhone', 5)).toBe('ios-safari')
    expect(platformOf(UA.iphoneChrome, 'iPhone', 5)).toBe('ios-other')
    expect(platformOf(UA.desktopChrome, 'Win32', 0)).toBe('other')
  })

  it('knows an iPad that calls itself a Mac by its touch screen', () => {
    expect(platformOf(UA.ipadSafari, 'MacIntel', 5)).toBe('ios-safari')
    expect(platformOf(UA.ipadSafari, 'MacIntel', 0)).toBe('other') // a real Mac
  })
})

describe('the install banner', () => {
  it('never shows on first paint, and shows after a sign-in or once the screen has settled', () => {
    expect(installOffer(context(), firstPaint)).toBe('none')
    expect(installOffer(context(), { ...firstPaint, shellUpMs: INSTALL_SETTLE_MS - 1 })).toBe('none')
    expect(installOffer(context(), afterSignIn)).toBe('browser')
    expect(installOffer(context(), settled)).toBe('browser')
  })

  it('needs a real signed-in person: not signed out, not a support view, not the console roles', () => {
    expect(installOffer(context({ signedIn: false }), afterSignIn)).toBe('none')
    expect(installOffer(context({ supportView: true }), afterSignIn)).toBe('none')
    expect(installOffer(context({ consoleRole: true }), afterSignIn)).toBe('none')
  })

  it('never shows inside an installed app', () => {
    for (const platform of ['android', 'ios-safari', 'other'] as const) {
      expect(installOffer(context({ platform, installed: true }), afterSignIn)).toBe('none')
      expect(installOffer(context({ platform, installed: true, playStoreLive: true }), afterSignIn)).toBe('none')
    }
  })

  it('waits while the notifications offer is on screen', () => {
    expect(installOffer(context(), { ...afterSignIn, pushOfferOpen: true })).toBe('none')
  })

  it('uses the browser prompt where there is one, the steps on iPhone Safari, and nothing where neither works', () => {
    expect(installOffer(context({ platform: 'other', canPrompt: true }), afterSignIn)).toBe('browser')
    expect(installOffer(context({ platform: 'android', canPrompt: false }), afterSignIn)).toBe('none')
    expect(installOffer(context({ platform: 'ios-safari', canPrompt: false }), afterSignIn)).toBe('ios')
    expect(installOffer(context({ platform: 'ios-other', canPrompt: false }), afterSignIn)).toBe('none')
    expect(installOffer(context({ platform: 'other', canPrompt: false }), afterSignIn)).toBe('none')
  })

  it('points Android at Google Play once the app is live there, and only Android', () => {
    expect(installOffer(context({ playStoreLive: true, canPrompt: false }), afterSignIn)).toBe('play')
    expect(installOffer(context({ playStoreLive: true, canPrompt: true }), afterSignIn)).toBe('play')
    expect(installOffer(context({ platform: 'ios-safari', playStoreLive: true, canPrompt: false }), afterSignIn)).toBe('ios')
    expect(installOffer(context({ platform: 'other', playStoreLive: true }), afterSignIn)).toBe('browser')
  })

  it('stays away for 30 days after a dismissal, then may return', () => {
    const dismissal = nextDismissal(null, NOW)
    expect(dismissal).toEqual({ at: NOW, count: 1 })
    expect(installOffer(context({ dismissal }), afterSignIn)).toBe('none')
    expect(installOffer(context({ dismissal, now: NOW + (INSTALL_SNOOZE_DAYS - 1) * DAY }), afterSignIn)).toBe('none')
    expect(installOffer(context({ dismissal, now: NOW + INSTALL_SNOOZE_DAYS * DAY }), afterSignIn)).toBe('browser')
  })

  it('stays away for good after the third dismissal', () => {
    let dismissal = nextDismissal(null, NOW)
    for (let i = 1; i < INSTALL_MAX_DISMISSALS; i++) dismissal = nextDismissal(dismissal, NOW + i * 40 * DAY)
    expect(dismissal.count).toBe(INSTALL_MAX_DISMISSALS)
    expect(dismissalHolds(dismissal, NOW + 5 * 365 * DAY)).toBe(true)
    expect(installOffer(context({ dismissal, now: NOW + 5 * 365 * DAY }), afterSignIn)).toBe('none')
  })

  it('does not nag when the clock went backwards', () => {
    expect(dismissalHolds({ at: NOW + 10 * DAY, count: 1 }, NOW)).toBe(true)
  })
})

describe('the remembered dismissal', () => {
  it('reads what the banner stores', () => {
    const stored = JSON.stringify(nextDismissal(null, NOW))
    expect(parseDismissal(stored, NOW + DAY)).toEqual({ at: NOW, count: 1 })
  })

  it('reads the old "1" (Prompt 15) as one dismissal made now', () => {
    expect(parseDismissal('1', NOW)).toEqual({ at: NOW, count: 1 })
  })

  it('treats nothing, or anything unreadable, as never dismissed', () => {
    for (const raw of [null, '', 'yes', '{', '{}', '{"at":"x","count":1}', '{"at":1,"count":0}', '{"at":1,"count":1.5}', '[]', 'null']) {
      expect(parseDismissal(raw, NOW), String(raw)).toBeNull()
    }
  })
})

describe('the user menu’s "Install app"', () => {
  it('takes the same routes without the timing rules', () => {
    expect(installRoute({ platform: 'android', installed: false, canPrompt: true, playStoreLive: false })).toBe('browser')
    expect(installRoute({ platform: 'android', installed: false, canPrompt: false, playStoreLive: true })).toBe('play')
    expect(installRoute({ platform: 'ios-safari', installed: false, canPrompt: false, playStoreLive: false })).toBe('ios')
    expect(installRoute({ platform: 'other', installed: false, canPrompt: false, playStoreLive: false })).toBe('none')
    expect(installRoute({ platform: 'android', installed: true, canPrompt: true, playStoreLive: true })).toBe('none')
  })
})
