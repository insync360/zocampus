// The FCM transport (native app Phase 0, lane 0c) and its configuration. A fake FcmSend stands in for Firebase: nothing
// here reaches the network, and the test environment can never build the live sender.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('google-auth-library', () => ({
  GoogleAuth: class {
    getAccessToken = async () => 'access-token'
  },
}))
import { ConfigError, loadConfig } from '../config'
import { createLogger } from '../lib/logger'
import { fixedClock } from '../lib/clock'
import {
  FcmSendError,
  FcmTransport,
  fcmErrorCode,
  fcmNamesToken,
  makeFcmSend,
  type FcmPayload,
  type FcmSend,
} from '../messaging/fcm'
import { createMessaging } from '../messaging'
import { parseServiceAccount } from '../messaging/push-config'
import { DeliveryGoneError, DeliveryRefusedError, type Transmission } from '../messaging/transports'

const message: Transmission = {
  channel: 'push',
  to: 'device-row-id',
  purpose: 'circular',
  title: 'New circular',
  text: 'Fee reminder for Term 3',
  link: '/parent/inbox',
  tag: 'item-1',
  fcm: { token: 'token-1' },
}

const failing =
  (error: unknown): FcmSend =>
  async () => {
    throw error
  }

describe('FcmTransport', () => {
  it('maps UNREGISTERED to DeliveryGoneError', async () => {
    await expect(
      new FcmTransport(failing(new FcmSendError('x', 404, 'UNREGISTERED'))).transmit(message),
    ).rejects.toBeInstanceOf(DeliveryGoneError)
    // A bare 404 means the same.
    await expect(new FcmTransport(failing(new FcmSendError('x', 404))).transmit(message)).rejects.toBeInstanceOf(
      DeliveryGoneError,
    )
  })

  it('maps 400 to DeliveryRefusedError', async () => {
    await expect(
      new FcmTransport(failing(new FcmSendError('x', 400, 'INVALID_ARGUMENT'))).transmit(message),
    ).rejects.toBeInstanceOf(DeliveryRefusedError)
    await expect(
      new FcmTransport(failing(new FcmSendError('x', 403, 'PERMISSION_DENIED'))).transmit(message),
    ).rejects.toBeInstanceOf(DeliveryRefusedError)
  })

  it('treats SENDER_ID_MISMATCH and a 400 naming the registration token as gone', async () => {
    await expect(
      new FcmTransport(failing(new FcmSendError('x', 403, 'SENDER_ID_MISMATCH'))).transmit(message),
    ).rejects.toBeInstanceOf(DeliveryGoneError)
    await expect(
      new FcmTransport(failing(new FcmSendError('x', 400, 'INVALID_ARGUMENT', true))).transmit(message),
    ).rejects.toBeInstanceOf(DeliveryGoneError)
    expect(
      fcmNamesToken(
        JSON.stringify({
          error: {
            status: 'INVALID_ARGUMENT',
            message: 'The registration token is not a valid FCM registration token',
            details: [{ fieldViolations: [{ field: 'message.token' }] }],
          },
        }),
      ),
    ).toBe(true)
    expect(
      fcmNamesToken(JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'Invalid JSON payload' } })),
    ).toBe(false)
  })

  it('retries 429, 5xx and a network failure as plain errors', async () => {
    for (const error of [
      new FcmSendError('x', 429, 'QUOTA_EXCEEDED'),
      new FcmSendError('x', 503, 'UNAVAILABLE'),
      new TypeError('fetch failed'),
    ]) {
      const thrown = await new FcmTransport(failing(error)).transmit(message).catch((e: unknown) => e)
      expect(thrown).toBeInstanceOf(Error)
      expect(thrown).not.toBeInstanceOf(DeliveryGoneError)
      expect(thrown).not.toBeInstanceOf(DeliveryRefusedError)
    }
  })

  it('passes title, body, link and tag only', async () => {
    const seen: { token: string; payload: FcmPayload }[] = []
    const transport = new FcmTransport(async (token, payload) => {
      seen.push({ token, payload })
      return { name: 'projects/p/messages/1' }
    })
    const receipt = await transport.transmit({ ...message, code: '123456' })
    expect(receipt).toEqual({ provider: 'fcm', providerMessageId: 'projects/p/messages/1', costPaise: 0 })
    expect(seen).toHaveLength(1)
    expect(seen[0]!.token).toBe('token-1')
    expect(Object.keys(seen[0]!.payload).sort()).toEqual(['body', 'link', 'tag', 'title'])
    expect(seen[0]!.payload).toEqual({
      title: 'New circular',
      body: 'Fee reminder for Term 3',
      link: '/parent/inbox',
      tag: 'item-1',
    })
  })

  it('refuses a message with no FCM token, and never puts the token in an error', async () => {
    await expect(new FcmTransport(async () => ({ name: '' })).transmit({ ...message, fcm: undefined })).rejects.toThrow(
      'not an app push message',
    )
    const thrown = await new FcmTransport(failing(new FcmSendError('x', 400, 'INVALID_ARGUMENT')))
      .transmit(message)
      .catch((e: Error) => e)
    expect((thrown as Error).message).not.toContain('token-1')
  })

  it('reads FCM’s error code from its body', () => {
    expect(
      fcmErrorCode(
        JSON.stringify({
          error: { status: 'NOT_FOUND', details: [{ '@type': 't', errorCode: 'UNREGISTERED' }] },
        }),
      ),
    ).toBe('UNREGISTERED')
    expect(fcmErrorCode(JSON.stringify({ error: { status: 'INVALID_ARGUMENT' } }))).toBe('INVALID_ARGUMENT')
    expect(fcmErrorCode('<html>')).toBeUndefined()
  })
})

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
}
const account = JSON.stringify({ client_email: 'push@zocampus-staging.iam.gserviceaccount.com', private_key: 'KEY' })

describe('FCM configuration', () => {
  it('config requires project id and key when PUSH_DELIVERY=fcm', () => {
    const problems = (env: Record<string, string>) => {
      try {
        loadConfig({ ...base, NODE_ENV: 'development', ...env })
        return []
      } catch (e) {
        expect(e).toBeInstanceOf(ConfigError)
        return (e as Error).message
      }
    }
    expect(problems({ PUSH_DELIVERY: 'fcm' })).toContain('FCM_PROJECT_ID')
    expect(problems({ PUSH_DELIVERY: 'fcm' })).toContain('FCM_SERVICE_ACCOUNT_JSON')
    expect(problems({ PUSH_DELIVERY: 'fcm', FCM_PROJECT_ID: 'zocampus-staging' })).toContain('FCM_SERVICE_ACCOUNT_JSON')
    expect(problems({ PUSH_DELIVERY: 'fcm', FCM_SERVICE_ACCOUNT_JSON: account })).toContain('FCM_PROJECT_ID')
    expect(
      problems({ PUSH_DELIVERY: 'fcm', FCM_PROJECT_ID: 'zocampus-staging', FCM_SERVICE_ACCOUNT_JSON: account }),
    ).toEqual([])
    // The key must be JSON with the two fields the signer needs.
    expect(problems({ PUSH_DELIVERY: 'fcm', FCM_PROJECT_ID: 'p', FCM_SERVICE_ACCOUNT_JSON: 'not json' })).toContain(
      'FCM_SERVICE_ACCOUNT_JSON',
    )
    expect(
      problems({ PUSH_DELIVERY: 'fcm', FCM_PROJECT_ID: 'p', FCM_SERVICE_ACCOUNT_JSON: '{"client_email":"a@b.c"}' }),
    ).toContain('private_key')
    // Without PUSH_DELIVERY=fcm, neither is needed.
    expect(problems({})).toEqual([])
    const config = loadConfig({
      ...base,
      NODE_ENV: 'development',
      PUSH_DELIVERY: 'fcm',
      FCM_PROJECT_ID: 'zocampus-staging',
      FCM_SERVICE_ACCOUNT_JSON: account,
    })
    expect(config.push.delivery).toBe('fcm')
    expect(config.push.fcm).toEqual({
      projectId: 'zocampus-staging',
      serviceAccount: { client_email: 'push@zocampus-staging.iam.gserviceaccount.com', private_key: 'KEY' },
    })
  })

  it('the app variant follows APP_ENV, and is staging anywhere else', () => {
    const variant = (env: Record<string, string>) =>
      loadConfig({ ...base, NODE_ENV: 'development', ...env }).push.variant
    expect(variant({})).toBe('staging')
    expect(variant({ APP_ENV: 'staging' })).toBe('staging')
    expect(variant({ APP_ENV: 'production' })).toBe('production')
  })

  it('test env never builds a live FCM transport', () => {
    // PUSH_DELIVERY=fcm is refused in tests, like webpush, and createMessaging wires nothing for push there.
    expect(() =>
      loadConfig({
        ...base,
        NODE_ENV: 'test',
        PUSH_DELIVERY: 'fcm',
        FCM_PROJECT_ID: 'p',
        FCM_SERVICE_ACCOUNT_JSON: account,
      }),
    ).toThrow(/PUSH_DELIVERY/)
    const config = loadConfig({ ...base, NODE_ENV: 'test' })
    expect(config.push.delivery).toBe('log')
    const log = createLogger({ level: 'silent', release: 'test' })
    // Even a config that somehow says fcm builds no live transport under NODE_ENV=test.
    const forced = {
      ...config,
      push: {
        ...config.push,
        delivery: 'fcm' as const,
        fcm: { projectId: 'p', serviceAccount: { client_email: 'a@b.c', private_key: 'k' } },
      },
    }
    const messaging = createMessaging(forced, log, fixedClock(new Date('2026-12-05T00:00:00Z')), {} as never)
    expect(messaging.livePush).toEqual({ webpush: false, fcm: false })
  })
})

describe('makeFcmSend', () => {
  afterEach(() => vi.unstubAllGlobals())
  const send = () => makeFcmSend('zocampus-staging', { client_email: 'a@b.c', private_key: 'k' })
  const payload = { title: 't', body: 'b', link: '/x', tag: 'i' }

  it('a 200 with a body that is not JSON is a delivery, not an error', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>ok</html>', { status: 200 }))
    expect(await send()('tok', payload)).toEqual({ name: '' })
  })

  it('reads the message name, and turns an error answer into an FcmSendError with FCM’s code', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ name: 'projects/p/messages/9' }), { status: 200 }))
    expect(await send()('tok', payload)).toEqual({ name: 'projects/p/messages/9' })
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }), {
          status: 404,
        }),
    )
    await expect(send()('tok', payload)).rejects.toMatchObject({ status: 404, code: 'UNREGISTERED' })
  })
})

describe('FCM_SERVICE_ACCOUNT_JSON encodings', () => {
  const key = {
    client_email: 'push@zocampus-staging.iam.gserviceaccount.com',
    private_key: '-----BEGIN\nKEY\n-----END\n',
  }
  it('reads the key as JSON, pretty-printed JSON, or base64 of either', () => {
    const expected = { client_email: key.client_email, private_key: key.private_key }
    expect(parseServiceAccount(JSON.stringify(key))).toEqual(expected)
    expect(parseServiceAccount(JSON.stringify(key, null, 2))).toEqual(expected)
    expect(parseServiceAccount(Buffer.from(JSON.stringify(key, null, 2)).toString('base64'))).toEqual(expected)
    expect(parseServiceAccount(`  ${Buffer.from(JSON.stringify(key)).toString('base64')}\n`)).toEqual(expected)
  })
  it('refuses base64 of something that is not the key', () => {
    expect(parseServiceAccount(Buffer.from('hello').toString('base64'))).toBeUndefined()
    expect(parseServiceAccount('{')).toBeUndefined()
  })
})

