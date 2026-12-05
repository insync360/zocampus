// Push registration (Phase 0; the token refresh in Phase 1). After sign-in the app asks for notification permission
// once per install; if granted it takes the FCM device token (not an Expo push token: the server sends through FCM directly) and registers it for
// this person and session with PUT /v1/push/devices. Sign-out removes it again. Both are best effort: a phone that
// can't register still works, it just isn't notified.
import * as Notifications from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'
import type { Variant } from './config'
import type { ApiCore } from '@shared/api/client'
import type { PrefsStore } from './store/prefs'

// The registered token, so sign-out can name it. Kept with the other secrets: the server treats it as one.
const FCM_KEY = 'zocampus.fcm'

/** The platform the server records the token under (it accepts android and ios). */
export const devicePlatform = (): 'android' | 'ios' => (Platform.OS === 'ios' ? 'ios' : 'android')

export type PushResult = 'registered' | 'not_allowed' | 'failed'

export interface PushDeps {
  api: ApiCore
  prefs: PrefsStore
  /** This build's variant: the server only takes tokens minted by its own Firebase project. */
  variant: Variant
}

export async function registerPush({ api, prefs, variant }: PushDeps): Promise<PushResult> {
  try {
    // Android 13+ shows the permission prompt only once a channel exists.
    await Notifications.setNotificationChannelAsync('default', {
      name: 'ZoCampus', // i18n-ignore: the brand name
      importance: Notifications.AndroidImportance.DEFAULT,
    })
    let permission = await Notifications.getPermissionsAsync()
    if (!permission.granted && !prefs.getState().pushAsked) {
      prefs.getState().setPushAsked()
      permission = await Notifications.requestPermissionsAsync()
    }
    if (!permission.granted) return 'not_allowed'
    const token = await Notifications.getDevicePushTokenAsync()
    const fcmToken = typeof token.data === 'string' ? token.data : null
    if (!fcmToken) return 'failed'
    await api.put('/v1/push/devices', { fcmToken, platform: devicePlatform(), variant })
    await SecureStore.setItemAsync(FCM_KEY, fcmToken)
    return 'registered'
  } catch {
    return 'failed'
  }
}

/** Removes this install's registration, while the session can still say whose it is. Never throws. */
export async function unregisterPush(api: ApiCore): Promise<void> {
  try {
    const fcmToken = await SecureStore.getItemAsync(FCM_KEY)
    if (fcmToken) await api.delete('/v1/push/devices', { body: { fcmToken } })
  } catch {
    // Signing out goes ahead: the server also stops sending to a session that has ended.
  } finally {
    await SecureStore.deleteItemAsync(FCM_KEY).catch(() => undefined)
  }
}

/**
 * Keeps the registration current: FCM can replace a device token at any time (app data restored, token expired), and
 * the server would go on sending to the old one. When that happens while someone is signed in, the new token is
 * registered and the old one removed. Returns the unsubscribe. Never throws.
 */
export function watchPushToken({ api, prefs, variant }: PushDeps): () => void {
  const sub = Notifications.addPushTokenListener(async (token) => {
    try {
      const fcmToken = typeof token.data === 'string' ? token.data : null
      if (!fcmToken || !prefs.getState().role) return
      const previous = await SecureStore.getItemAsync(FCM_KEY)
      if (previous === fcmToken) return
      await api.put('/v1/push/devices', { fcmToken, platform: devicePlatform(), variant })
      await SecureStore.setItemAsync(FCM_KEY, fcmToken)
      if (previous) await api.delete('/v1/push/devices', { body: { fcmToken: previous } }).catch(() => undefined)
    } catch {
      // Best effort, like registerPush: the next sign-in registers again.
    }
  })
  return () => sub.remove()
}
