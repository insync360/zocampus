// The FCM push transport (native app Phase 0, lane 0c): hands an app device's push to Firebase Cloud Messaging through
// the HTTP v1 API. It sits next to WebPushTransport: the gateway picks it for the push channel when the message
// carries an FCM token (Transmission.fcm), and the web push transport otherwise. ONLY the gateway may use it
// (messaging-boundary.test.ts).
//
// What a device is told is the same as on the web (shared/notifications.ts PushPayload): a title, one line, the app
// path (`link`) and the item id (`tag`), nothing else. The OAuth access token for FCM comes from google-auth-library
// (a signed service-account JWT exchanged for a token and cached until it expires); there is no Firebase Admin SDK.
//
// FcmTransport is built over an injected `FcmSend`, so tests never reach Firebase. makeFcmSend is the live sender; it
// is only ever built by messaging/index.ts, for PUSH_DELIVERY=fcm, and never in a test.
//
// Errors, as for web push: UNREGISTERED (or a 404) means the install is gone, so the device row is deleted
// (DeliveryGoneError); a 400 INVALID_ARGUMENT or any other 4xx but 408 and 429 is a refusal that retrying can't fix
// (DeliveryRefusedError); a 429, 408, a 5xx or a network failure is transient and the item is pushed again.
import { GoogleAuth } from 'google-auth-library'
import type { FcmServiceAccount } from './push-config'
import {
  DeliveryGoneError,
  DeliveryRefusedError,
  type TransmitReceipt,
  type Transmission,
  type Transport,
} from './transports'

export interface FcmPayload {
  title: string
  body: string
  link: string
  tag: string
}

/** Sends one push to one registration token; resolves with FCM's message name, or throws an FcmSendError. */
export type FcmSend = (token: string, payload: FcmPayload) => Promise<{ name: string }>

/** FCM answered with an error. `code` is FCM's own error code (UNREGISTERED, INVALID_ARGUMENT ...) when it gave one. */
export class FcmSendError extends Error {
  override name = 'FcmSendError'
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    /** A 400 whose error names the registration token itself (the token is malformed or was never valid). */
    readonly namesToken = false,
  ) {
    super(message)
  }
}

export class FcmTransport implements Transport {
  readonly live = true

  constructor(private readonly sendOne: FcmSend) {}

  async transmit(message: Transmission): Promise<TransmitReceipt> {
    if (message.channel !== 'push' || !message.fcm) throw new Error('fcm: not an app push message')
    const payload: FcmPayload = {
      title: message.title ?? '',
      body: message.text ?? '',
      link: message.link ?? '/',
      tag: message.tag ?? '',
    }
    try {
      const sent = await this.sendOne(message.fcm.token, payload)
      return { provider: 'fcm', providerMessageId: sent.name, costPaise: 0 }
    } catch (error) {
      throw mapFcmError(error)
    }
  }
}

/** Never the registration token or FCM's body in the error: the status and code say what went wrong. */
function mapFcmError(error: unknown): Error {
  if (!(error instanceof FcmSendError)) {
    // No answer from FCM (a timeout, a network failure, a token that could not be fetched): try again later.
    return new Error('fcm push failed (no answer)')
  }
  const detail = `${error.status}${error.code ? ` ${error.code}` : ''}`
  // The install is gone or the token can never work: UNREGISTERED or a 404; a token minted for another Firebase project
  // (403 SENDER_ID_MISMATCH); a 400 INVALID_ARGUMENT that names the registration token. The row is deleted.
  if (
    error.code === 'UNREGISTERED' ||
    error.status === 404 ||
    (error.status === 403 && error.code === 'SENDER_ID_MISMATCH') ||
    (error.status === 400 && error.code === 'INVALID_ARGUMENT' && error.namesToken)
  ) {
    return new DeliveryGoneError(`fcm token gone (${detail})`)
  }
  if (error.status === 429 || error.status === 408 || error.status >= 500)
    return new Error(`fcm push failed (${detail})`)
  return new DeliveryRefusedError(`fcm push refused (${detail})`)
}

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const FCM_TIMEOUT_MS = 10_000

/** The live sender: POST https://fcm.googleapis.com/v1/projects/{projectId}/messages:send as the service account. */
export function makeFcmSend(projectId: string, serviceAccount: FcmServiceAccount): FcmSend {
  const auth = new GoogleAuth({
    credentials: { client_email: serviceAccount.client_email, private_key: serviceAccount.private_key },
    projectId,
    scopes: [FCM_SCOPE],
  })
  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`
  return async (token, payload) => {
    const accessToken = await auth.getAccessToken()
    if (!accessToken) throw new Error('fcm: no access token')
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: {
          token,
          notification: { title: payload.title, body: payload.body },
          data: { link: payload.link, tag: payload.tag },
          android: { priority: 'high' },
        },
      }),
      signal: AbortSignal.timeout(FCM_TIMEOUT_MS),
    })
    const text = await res.text()
    if (!res.ok) {
      throw new FcmSendError(`fcm answered ${res.status}`, res.status, fcmErrorCode(text), fcmNamesToken(text))
    }
    // A 200 is a delivery: a body we can't read costs only the message name, never a retry (which would push twice).
    try {
      const name = (JSON.parse(text) as { name?: unknown }).name
      return { name: typeof name === 'string' ? name : '' }
    } catch {
      return { name: '' }
    }
  }
}

/** Whether an error body says the registration token itself is invalid (a field violation on message.token). */
export function fcmNamesToken(body: string): boolean {
  return /message\.token|registration token/i.test(body)
}

/** FCM's error code from an error body: details[].errorCode (UNREGISTERED ...), else error.status (INVALID_ARGUMENT). */
export function fcmErrorCode(body: string): string | undefined {
  try {
    const error = (JSON.parse(body) as { error?: { status?: unknown; details?: unknown } }).error
    const details = Array.isArray(error?.details) ? (error.details as { errorCode?: unknown }[]) : []
    const detailed = details.find((d) => typeof d?.errorCode === 'string')?.errorCode
    if (typeof detailed === 'string') return detailed
    return typeof error?.status === 'string' ? error.status : undefined
  } catch {
    return undefined
  }
}
