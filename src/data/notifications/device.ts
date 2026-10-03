// This device's web push subscription (Prompt 15; COM-2). The service worker (public/sw.js) shows the pushes; it is
// registered only in production builds (staging included), so in `npm run dev` push is simply unavailable here.
//
// - After a sign-in (never on a plain page load) the shell offers notifications once (PushPrompt). Only the person's
//   click asks the browser for permission. If permission was already given, the device is quietly subscribed again for
//   the new session.
// - Signing out unsubscribes the device here and on the server (the server also drops the session's devices itself).
import { create } from 'zustand'
import { notificationsApi, type NotificationsApi } from './api'

/** Set by a successful sign-in, cleared once the shell has offered (or synced) notifications. */
export const usePushPrompt = create<{ pending: boolean; markSignedIn(): void; clear(): void }>()((set) => ({
  pending: false,
  markSignedIn: () => set({ pending: true }),
  clear: () => set({ pending: false }),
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
  { ask = true }: { ask?: boolean } = {},
  api: NotificationsApi = notificationsApi,
): Promise<EnableResult> {
  try {
    const reg = await registration()
    if (!reg) return 'unavailable'
    const { publicKey } = await api.pushConfig()
    if (!publicKey) return 'unavailable'
    let permission = Notification.permission
    if (permission === 'default' && ask) permission = await Notification.requestPermission()
    if (permission === 'denied') return 'blocked'
    if (permission !== 'granted') return 'dismissed'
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
    await api.subscribe({ endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } })
    return 'enabled'
  } catch {
    return 'failed'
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
