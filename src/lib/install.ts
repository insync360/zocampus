// When and how the app offers to be installed (Prompt 38; COM-2). Pure rules, tested in
// src/lib/__tests__/install.test.ts; the banner (components/shell/InstallPrompt) and the user menu apply them.
//
// - Never on first paint and never before sign-in: the banner belongs to the signed-in shell, and appears right after
//   a sign-in or once the screen has been up for a few seconds.
// - Never inside an installed app (the home-screen app or the Play app), in a support view, or for console roles
//   (admin and accountant install from the user menu; the console is laptop work).
// - Dismissing is remembered on the device: the offer stays away for 30 days, and after the third "no" for good.
// - Android: the Play listing once the app is public (APP_IDENTITY.playStoreLive), the browser's own install until
//   then. iPhone and iPad Safari have no install prompt, so the banner shows the "Add to Home Screen" steps.

export type InstallPlatform = 'android' | 'ios-safari' | 'ios-other' | 'other'

/** Which install route this browser has. Chrome, Firefox and Edge on iOS say so in their user agent. */
export function platformOf(userAgent: string, platform = '', maxTouchPoints = 0): InstallPlatform {
  // iPadOS Safari calls itself a Mac; a Mac with a touch screen is an iPad.
  const ios = /iPad|iPhone|iPod/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1)
  if (ios) return /Safari/.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(userAgent) ? 'ios-safari' : 'ios-other'
  if (/Android/.test(userAgent)) return 'android'
  return 'other'
}

/** What the banner offers: nothing, the browser's install prompt, the iOS steps, or the Play listing. */
export type InstallOffer = 'none' | 'browser' | 'ios' | 'play'

export interface InstallDismissal {
  /** When the person last said no (epoch ms). */
  at: number
  /** How many times they have. */
  count: number
}

export const INSTALL_SNOOZE_DAYS = 30
export const INSTALL_MAX_DISMISSALS = 3
/** How long the signed-in screen is up before the banner may appear on a visit without a sign-in. */
export const INSTALL_SETTLE_MS = 5_000
const DAY_MS = 24 * 60 * 60 * 1000

/** The stored dismissal, or null when there is none or it is unreadable (an old "1" from Prompt 15 counts as one). */
export function parseDismissal(raw: string | null, now: number): InstallDismissal | null {
  if (!raw) return null
  // Prompt 15 stored "1" with no date: treat it as one "no", said now, so it gets the normal 30 days.
  if (raw === '1') return { at: now, count: 1 }
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null) return null
    const { at, count } = value as { at?: unknown; count?: unknown }
    if (typeof at !== 'number' || !Number.isFinite(at) || typeof count !== 'number' || !Number.isInteger(count)) {
      return null
    }
    if (count < 1) return null
    return { at, count }
  } catch {
    return null
  }
}

export function nextDismissal(previous: InstallDismissal | null, now: number): InstallDismissal {
  return { at: now, count: (previous?.count ?? 0) + 1 }
}

/** Whether a past "no" still holds. A date in the future (a changed clock) holds too, rather than nagging. */
export function dismissalHolds(dismissal: InstallDismissal | null, now: number): boolean {
  if (!dismissal) return false
  if (dismissal.count >= INSTALL_MAX_DISMISSALS) return true
  return now - dismissal.at < INSTALL_SNOOZE_DAYS * DAY_MS
}

export interface InstallContext {
  platform: InstallPlatform
  /** Running as an installed app: the home-screen app or the Play app. */
  installed: boolean
  /** A real (server) session, not a demo one. */
  signedIn: boolean
  /** A platform support view: nobody at the school. */
  supportView: boolean
  /** Admin or accountant. */
  consoleRole: boolean
  /** The browser fired beforeinstallprompt and we hold it. */
  canPrompt: boolean
  playStoreLive: boolean
  dismissal: InstallDismissal | null
  now: number
}

/** The install route this person could take, ignoring timing: the user menu's "Install app" uses it as is. */
export function installRoute(c: Pick<InstallContext, 'platform' | 'installed' | 'canPrompt' | 'playStoreLive'>): InstallOffer {
  if (c.installed) return 'none'
  if (c.platform === 'android' && c.playStoreLive) return 'play'
  if (c.canPrompt) return 'browser'
  if (c.platform === 'ios-safari') return 'ios'
  return 'none'
}

export interface InstallMoment {
  /** This page load included a successful sign-in. */
  signedInThisLoad: boolean
  /** How long the signed-in shell has been on screen. */
  shellUpMs: number
  /** The "Get alerts on this device" offer is showing: one question at a time. */
  pushOfferOpen: boolean
}

/** What the banner shows now. */
export function installOffer(c: InstallContext, m: InstallMoment): InstallOffer {
  if (!c.signedIn || c.supportView || c.consoleRole) return 'none'
  if (dismissalHolds(c.dismissal, c.now)) return 'none'
  if (m.pushOfferOpen) return 'none'
  if (!m.signedInThisLoad && m.shellUpMs < INSTALL_SETTLE_MS) return 'none'
  return installRoute(c)
}
