// This device's web push subscription (Prompt 15; COM-2). The service worker (public/sw.js) shows the pushes; it is
// registered only in production builds (staging included), so in `npm run dev` push is simply unavailable here.
//
// - After a sign-in (never on a plain page load) the shell offers notifications once (PushPrompt). Only the person's
//   click asks the browser for permission. A device that already has permission is quietly re-subscribed on each app
//   load in a signed-in session (no prompt): after a sign-in it is tied to the new session, and after a VAPID key
//   rotation it moves to the new key (the old subscription fails with 403 until then).
// - Signing out unsubscribes the device here and on the server (the server also drops the session's devices itself).
import { create } from 'zustand'
import { notificationsApi, type NotificationsApi } from './api'

/**
 * `pending`: set by a successful sign-in, cleared once the shell has offered (or synced) notifications.
 * `signedInThisLoad` (Prompt 38) stays set for the page's life: the install banner may appear right after a sign-in.
 * `offerOpen`: the "Get alerts on this device" offer is on screen, so the install banner waits its turn.
 */
export const usePushPrompt = create<{
  pending: boolean
  signedInThisLoad: boolean
  offerOpen: boolean
  markSignedIn(): void
  clear(): void
  setOfferOpen(open: boolean): void
}>()((set) => ({
  pending: false,
  signedInThisLoad: false,
  offerOpen: false,
  markSignedIn: () => set({ pending: true, signedInThisLoad: true }),
  clear: () => set({ pending: false }),
  setOfferOpen: (offerOpen) => set({ offerOpen }),
}))

/** The browser can do web push (on iOS only once the app is installed to the home screen). */
export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  )
}

/** The VAPID public key (base64url) as the bytes pushManager.subscribe takes. */
export function urlBase64ToUint8Array(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = base64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64url.length % 4)) % 4)
  const raw = atob(padded)
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!pushSupported()) return undefined
  return navigator.serviceWorker.getRegistration().catch(() => undefined)
}

/** Whether to offer notifications now: push works here, the worker runs, and the server sends push. */
export async function canOfferPush(api: NotificationsApi = notificationsApi): Promise<boolean> {
  if (!pushSupported() || Notification.permission !== 'default') return false
  if (!(await registration())) return false
  const { publicKey } = await api.pushConfig().catch(() => ({ publicKey: null }))
  return publicKey !== null
}

export type EnableResult = 'enabled' | 'blocked' | 'dismissed' | 'unavailable' | 'failed'

/**
 * Asks for permission if needed (call it from a click), subscribes this device and tells the server. With
 * `ask: false` it never prompts: it only re-subscribes a device that already has permission.
 */
export async function enableDevicePush(
  {
    ask = true,
    onlyIfChanged = false,
  }: {
    ask?: boolean
    /** Skip telling the server when this tab already did for the same subscription (a reload of the same session). */
    onlyIfChanged?: boolean
  } = {},
  api: NotificationsApi = notificationsApi,
): Promise<EnableResult> {
  if (!pushSupported()) return 'unavailable'
  // Safari (iOS home-screen apps included) and Firefox honour a permission request only straight from the click, so
  // it is made before anything else is awaited.
  const asking = ask && Notification.permission === 'default' ? Notification.requestPermission() : null
  try {
    const permission = asking ? await asking : Notification.permission
    if (permission === 'denied') return 'blocked'
    if (permission !== 'granted') return 'dismissed'
    const reg = await registration()
    if (!reg) return 'unavailable'
    const { publicKey } = await api.pushConfig()
    if (!publicKey) return 'unavailable'
    const key = urlBase64ToUint8Array(publicKey)
    let subscription = await reg.pushManager.getSubscription()
    if (subscription && !sameKey(subscription, key)) {
      // Made with another server key (keys rotated): replace it.
      await subscription.unsubscribe().catch(() => false)
      subscription = null
    }
    subscription ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
    const json = subscription.toJSON()
    if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) return 'failed'
    // A reload of the same tab skips the re-send; if the server dropped this device meanwhile (the 10-device cap, a
    // training reset, the same browser taken over), it is sent again at the next sign-in.
    if (onlyIfChanged && lastSynced() === json.endpoint) return 'enabled'
    await api.subscribe({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } })
    rememberSynced(json.endpoint)
    return 'enabled'
  } catch {
    return 'failed'
  }
}

// The subscription this tab last sent to the server in this session (cleared at sign-out), so reloads don't re-send it.
const SYNCED = 'school-os-push-synced'

function lastSynced(): string | null {
  try {
    return sessionStorage.getItem(SYNCED)
  } catch {
    return null
  }
}

function rememberSynced(endpoint: string | null): void {
  try {
    if (endpoint) sessionStorage.setItem(SYNCED, endpoint)
    else sessionStorage.removeItem(SYNCED)
  } catch {
    // Private mode: the next load just sends it again.
  }
}

function sameKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const current = subscription.options?.applicationServerKey
  if (!current) return true
  const bytes = new Uint8Array(current)
  return bytes.length === key.length && bytes.every((b, i) => b === key[i])
}

/** Stops pushes to this device: tells the server, then drops the browser's subscription. Never throws. */
export async function disableDevicePush(api: NotificationsApi = notificationsApi): Promise<void> {
  rememberSynced(null)
  try {
    const subscription = await (await registration())?.pushManager.getSubscription()
    if (!subscription) return
    await api.unsubscribe(subscription.endpoint).catch(() => undefined)
    await subscription.unsubscribe().catch(() => false)
  } catch {
    // Sign-out goes on; the server drops this session's devices anyway.
  }
}

// "Not now" is remembered per person on this device, so the offer doesn't come back at every sign-in.
const askedKey = (userId: string) => `school-os-push-asked:${userId}`

export function pushOfferDismissed(userId: string): boolean {
  try {
    return localStorage.getItem(askedKey(userId)) === '1'
  } catch {
    return false
  }
}

export function dismissPushOffer(userId: string): void {
  try {
    localStorage.setItem(askedKey(userId), '1')
  } catch {
    // Private mode: the offer may come back next time.
  }
}
