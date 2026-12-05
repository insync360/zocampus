// Web push (Prompt 15): the transport that hands a push to a browser's push service, and its configuration. The
// web-push library's send is replaced by a recording function, so nothing here reaches a push service.
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config'
import { toPushConfig } from '../messaging/push-config'
import {
  DeliveryGoneError,
  DeliveryRefusedError,
  WebPushTransport,
  type Transmission,
  type WebPushSend,
} from '../messaging/transports'

const VAPID = {
  publicKey: `B${'A'.repeat(86)}`,
  privateKey: 'p'.repeat(43),
  subject: 'mailto:push@school.test',
}

const push = (over: Partial<Transmission> = {}): Transmission => ({
  channel: 'push',
  to: '019d4657-0000-79ad-8e97-6931839fbec2',
  purpose: 'absent_alert',
  title: 'Attendance alert',
  text: 'Ananya was marked absent on 10 Sep',
  link: '/parent/attendance?child=s1',
  tag: 'n1',
  push: { endpoint: 'https://fcm.googleapis.com/fcm/send/device', p256dh: 'k'.repeat(87), auth: 'a'.repeat(22) },
  ...over,
})

function recording(answer: () => Promise<{ statusCode: number }> = async () => ({ statusCode: 201 })) {
  const calls: Parameters<WebPushSend>[] = []
  const send: WebPushSend = async (...args) => {
    calls.push(args)
    return answer()
  }
  return { calls, send }
}

describe('WebPushTransport', () => {
  it('sends the title, one sentence, the app path and the tag, signed with the VAPID keys', async () => {
    const { calls, send } = recording()
    await new WebPushTransport(VAPID, send).transmit(push({ code: '123456' }))
    expect(calls).toHaveLength(1)
    const [subscription, payload, options] = calls[0]!
    expect(subscription).toEqual({
      endpoint: 'https://fcm.googleapis.com/fcm/send/device',
      keys: { p256dh: 'k'.repeat(87), auth: 'a'.repeat(22) },
    })
    // Exactly these four fields: never a code, a phone, an email or the school's name.
    expect(JSON.parse(payload)).toEqual({
      title: 'Attendance alert',
      body: 'Ananya was marked absent on 10 Sep',
      url: '/parent/attendance?child=s1',
      tag: 'n1',
    })
    expect(payload).not.toContain('123456')
    expect(options).toMatchObject({ vapidDetails: VAPID, contentEncoding: 'aes128gcm', urgency: 'high' })
    expect(options.TTL).toBeGreaterThan(0)
  })

  it.each([404, 410])('reports a subscription the push service no longer has (%i) as gone', async (statusCode) => {
    const { send } = recording(() =>
      Promise.reject(Object.assign(new Error('Received unexpected response'), { statusCode })),
    )
    await expect(new WebPushTransport(VAPID, send).transmit(push())).rejects.toBeInstanceOf(DeliveryGoneError)
  })

  it('fails other errors without the device’s address in the message', async () => {
    const { send } = recording(() =>
      Promise.reject(
        Object.assign(new Error('Received unexpected response https://fcm.googleapis.com/fcm/send/device'), {
          statusCode: 500,
        }),
      ),
    )
    const error = await new WebPushTransport(VAPID, send).transmit(push()).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(DeliveryGoneError)
    expect((error as Error).message).toBe('web push failed (500)')
  })

  it('a 403 (a VAPID key mismatch after a rotation) is refused for good, not a dead subscription', async () => {
    const { send } = recording(() =>
      Promise.reject(Object.assign(new Error('Received unexpected response'), { statusCode: 403, body: 'bad jwt' })),
    )
    const error = await new WebPushTransport(VAPID, send).transmit(push()).catch((e: unknown) => e)
    expect(error).not.toBeInstanceOf(DeliveryGoneError)
    expect(error).toBeInstanceOf(DeliveryRefusedError)
    expect((error as Error).message).toBe('web push failed (403, 7-byte answer)')
  })

  it.each([408, 429, 500, 503])('a %i is transient (worth retrying)', async (statusCode) => {
    const { send } = recording(() => Promise.reject(Object.assign(new Error('x'), { statusCode })))
    const error = await new WebPushTransport(VAPID, send).transmit(push()).catch((e: unknown) => e)
    expect(error).not.toBeInstanceOf(DeliveryRefusedError)
    expect(error).not.toBeInstanceOf(DeliveryGoneError)
  })

  it('a network failure is transient; a failure before any request is not', async () => {
    const network = recording(() => Promise.reject(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })))
    const a = await new WebPushTransport(VAPID, network.send).transmit(push()).catch((e: unknown) => e)
    expect(a).not.toBeInstanceOf(DeliveryRefusedError)
    const local = recording(() => Promise.reject(new Error('Vapid private key should be 32 bytes long')))
    const b = await new WebPushTransport(VAPID, local.send).transmit(push()).catch((e: unknown) => e)
    expect(b).toBeInstanceOf(DeliveryRefusedError)
  })

  it('refuses anything but a push with its subscription', async () => {
    const { calls, send } = recording()
    const transport = new WebPushTransport(VAPID, send)
    await expect(transport.transmit(push({ channel: 'sms' }))).rejects.toThrow('not a push message')
    await expect(transport.transmit(push({ push: undefined }))).rejects.toThrow('not a push message')
    expect(calls).toEqual([])
  })
})

describe('push configuration', () => {
  const base = { DATABASE_URL: 'postgres://app_user:x@localhost/db' }
  const keys = {
    VAPID_PUBLIC_KEY: VAPID.publicKey,
    VAPID_PRIVATE_KEY: VAPID.privateKey,
    VAPID_SUBJECT: VAPID.subject,
  }

  it('is off without keys, and logs pushes outside production', () => {
    expect(loadConfig({ ...base, NODE_ENV: 'development' }).push).toEqual({
      delivery: 'log',
      vapid: undefined,
      fcm: undefined,
      variant: 'staging',
    })
    expect(loadConfig({ ...base, NODE_ENV: 'development', ...keys }).push).toEqual({
      delivery: 'log',
      vapid: VAPID,
      fcm: undefined,
      variant: 'staging',
    })
  })

  it('sends real pushes in production (staging included) once the keys are set, unless told to log', () => {
    expect(toPushConfig(keys, 'production')).toEqual({
      delivery: 'webpush',
      vapid: VAPID,
      fcm: undefined,
      variant: 'staging',
    })
    expect(toPushConfig({}, 'production')).toEqual({
      delivery: 'log',
      vapid: undefined,
      fcm: undefined,
      variant: 'staging',
    })
    expect(toPushConfig({ ...keys, PUSH_DELIVERY: 'log' }, 'production').delivery).toBe('log')
  })

  it('tests never send real pushes, even when asked to', () => {
    expect(loadConfig({ ...base, NODE_ENV: 'test', ...keys }).push.delivery).toBe('log')
    expect(() => loadConfig({ ...base, NODE_ENV: 'test', ...keys, PUSH_DELIVERY: 'webpush' })).toThrow(
      /PUSH_DELIVERY: must not be webpush in tests/,
    )
  })

  it('needs all three VAPID values together, well formed', () => {
    expect(() => loadConfig({ ...base, VAPID_PUBLIC_KEY: VAPID.publicKey })).toThrow(/go together/)
    expect(() => loadConfig({ ...base, ...keys, VAPID_PRIVATE_KEY: 'short' })).toThrow(/VAPID_PRIVATE_KEY/)
    expect(() => loadConfig({ ...base, ...keys, VAPID_SUBJECT: 'someone' })).toThrow(/VAPID_SUBJECT/)
    expect(() => loadConfig({ ...base, NODE_ENV: 'development', PUSH_DELIVERY: 'webpush' })).toThrow(
      /webpush needs the VAPID keys/,
    )
    expect(loadConfig({ ...base, NODE_ENV: 'development', ...keys, PUSH_DELIVERY: 'webpush' }).push.delivery).toBe(
      'webpush',
    )
  })
})
