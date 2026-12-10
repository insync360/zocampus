// WhatsApp sign-in codes (Dec 2026): when WhatsApp refuses a known parent's NUMBER and no SMS can carry the code, the
// web and app code requests answer 422 code_undeliverable. Every other case keeps today's 202: an unknown number (no
// enumeration), a send the UAT guard suppressed, a transient failure, and the platform's own faults (a bad token, no
// approved template), which say nothing about the person. With WhatsApp wired, every request answers at exactly
// CODE_ANSWER_MS, known number or not: the tests hold that moment with an injected wait and release it themselves.
// The app's sender is swapped for one over a gateway whose WhatsApp transport is a fake: nothing reaches Meta.
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, type App } from '../../app'
import type { AuthDeps } from '../../auth/deps'
import { GatewayOtpSender, type OtpSender } from '../../auth/otp-sender'
import { CODE_ANSWER_MS } from '../../auth/parent'
import { MessageGateway } from '../../messaging/gateway'
import { messagingKeys } from '../../messaging/mask'
import { MetaWhatsAppTransport } from '../../messaging/meta-whatsapp'
import { DeliveryRefusedError, type Transmission, type Transport } from '../../messaging/transports'
import { TEST_NOW } from '../helpers'
import { API_HOST, appCall } from './app-client'
import { Browser, createAuthHarness, DAY_MS, type Harness } from './auth-harness'
import { setState, setWhitelist } from './platform-harness'

let h: Harness
/** The app without the harness's "wait for sends" wrapper: a response arrives when the server answers. */
let raw: App
let original: { sender: OtpSender; wait: AuthDeps['wait'] }
let gateway: MessageGateway
const handed: Transmission[] = []
/** Every wait the code request asked for (ms). */
const waited: number[] = []

const auth = () => h.runtime.deps.auth as { sender: OtpSender; wait: AuthDeps['wait'] }

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/** Holds every code request's answer moment until the test releases it. */
function holdAnswers(): () => void {
  const gate = deferred()
  auth().wait = (ms) => {
    waited.push(ms)
    return gate.promise
  }
  return gate.resolve
}

const recording = (answer: () => Promise<unknown>): Transport => ({
  live: true,
  transmit: async (m) => {
    handed.push(m)
    await answer()
    return { provider: 'meta', providerMessageId: `wamid.${randomUUID()}`, costPaise: 0 }
  },
})
const refusingNumber = recording(async () => {
  throw new DeliveryRefusedError('whatsapp (meta) refused: undeliverable (400 code 131026)', 'recipient')
})
const flaky = recording(async () => {
  throw new Error('whatsapp (meta) failed (503)')
})
const taking = recording(async () => undefined)

/** The app's sign-in sender, over a gateway whose WhatsApp is `whatsapp` and with no SMS provider. */
function useWhatsApp(whatsapp: Transport): void {
  gateway = new MessageGateway({
    db: h.appDb,
    transport: { transmit: async () => ({ provider: 'log', costPaise: 0 }) },
    channelTransports: { whatsapp },
    log: h.runtime.deps.log,
    now: () => h.runtime.clock.now(),
    recipientKey: messagingKeys('otp-undeliverable-test-secret-32-bytes!!').recipient,
  })
  auth().sender = new GatewayOtpSender(gateway)
}

beforeAll(async () => {
  h = await createAuthHarness({ env: { APP_API_HOST: API_HOST } })
  raw = createApp(h.runtime.deps)
  original = { sender: auth().sender, wait: auth().wait }
}, 120_000)

afterAll(async () => {
  await h?.close()
}, 30_000)

let era = 0
beforeEach(() => {
  era += 1
  h.runtime.clock.set(Date.parse(TEST_NOW) + era * 1000 * DAY_MS)
  handed.length = 0
  waited.length = 0
  // Unless a test holds it, the answer moment is a short real wait standing in for CODE_ANSWER_MS (the fake sends
  // take a few milliseconds), so a refusal arrives "before T" as it would in production.
  auth().wait = async (ms) => {
    waited.push(ms)
    await new Promise((r) => setTimeout(r, 500))
  }
})

afterEach(async () => {
  await gateway?.idle()
  auth().sender = original.sender
  auth().wait = original.wait
  vi.restoreAllMocks()
  await setState(h, h.a.id, 'live')
})

async function webRequest(phone: string, school: string | undefined = h.a.subdomain, app: App = h.app) {
  const browser = new Browser(app, school)
  await browser.open()
  return browser.post('/api/v1/auth/otp/request', { phone })
}

/** Starts a request and tracks whether it has answered. */
function started<T>(request: Promise<T>): { answered: () => boolean; response: Promise<T> } {
  let done = false
  const response = request.finally(() => {
    done = true
  })
  return { answered: () => done, response }
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setTimeout(r, 10))
  expect(condition()).toBe(true)
}

/** Lets anything that could still answer early do so. */
const settle = () => new Promise((r) => setTimeout(r, 100))

const unknownPhone = '+919000012345'

describe('a code WhatsApp could not take', () => {
  it('refused whatsapp with no sms answers code_undeliverable for a known parent', async () => {
    useWhatsApp(refusingNumber)
    const web = await webRequest(h.phoneA)
    expect(web.status).toBe(422)
    expect(web.body).toMatchObject({ error: { code: 'code_undeliverable' } })
    expect(handed.map((m) => [m.channel, m.template?.key, m.template?.whatsappTemplateName])).toEqual([
      ['whatsapp', 'otp', 'zocampus_otp'],
    ])
    // The native app's request answers the same.
    const app = await appCall(h.app, 'POST', '/api/v1/auth/app/otp/request', {
      school: h.a.subdomain,
      body: { phone: h.phoneA },
    })
    expect(app.status).toBe(422)
    expect(app.body).toMatchObject({ error: { code: 'code_undeliverable' } })
    // At the root address too (the parent's schools are found from the number).
    expect((await webRequest(h.phoneA, undefined)).status).toBe(422)
    expect(waited).toEqual([CODE_ANSWER_MS, CODE_ANSWER_MS, CODE_ANSWER_MS])
    expect(CODE_ANSWER_MS).toBe(3_000)
  })

  it('unknown phone still answers 202 even when the transport refuses', async () => {
    useWhatsApp(refusingNumber)
    const web = await webRequest(unknownPhone)
    expect(web.status).toBe(202)
    expect(web.body).toEqual({ status: 'sent' })
    const app = await appCall(h.app, 'POST', '/api/v1/auth/app/otp/request', {
      school: h.a.subdomain,
      body: { phone: unknownPhone },
    })
    expect(app.status).toBe(202)
    // B's parent at A's address is no parent of A's: the same answer.
    expect((await webRequest(h.phoneB)).status).toBe(202)
    expect(handed).toEqual([])
    // Each waited for the same answer moment as a known parent's.
    expect(waited).toEqual([CODE_ANSWER_MS, CODE_ANSWER_MS, CODE_ANSWER_MS])
  })

  it('suppressed by UAT test mode still answers 202', async () => {
    useWhatsApp(refusingNumber)
    await setState(h, h.a.id, 'uat')
    await setWhitelist(h, h.a.id, [])
    expect((await webRequest(h.phoneA)).status).toBe(202)
    expect(handed).toEqual([])
  })

  it('a transient failure or a code WhatsApp took answers 202', async () => {
    useWhatsApp(flaky)
    expect((await webRequest(h.phoneA)).status).toBe(202)
    useWhatsApp(taking)
    expect((await webRequest(h.phoneA)).status).toBe(202)
    expect(handed.map((m) => m.channel)).toEqual(['whatsapp', 'whatsapp'])
  })

  it('sends the code in the parent’s language', async () => {
    useWhatsApp(taking)
    await h.db.pool.query(`UPDATE guardians SET language = 'kn' WHERE school_id = $1 AND phone = $2`, [
      h.a.id,
      h.phoneA,
    ])
    try {
      expect((await webRequest(h.phoneA)).status).toBe(202)
      expect(handed.map((m) => [m.template?.language, m.template?.whatsappLanguage])).toEqual([['kn', 'kn']])
    } finally {
      await h.db.pool.query(`UPDATE guardians SET language = 'en' WHERE school_id = $1 AND phone = $2`, [
        h.a.id,
        h.phoneA,
      ])
    }
  })

  // TODO(owner): Meta has no Telugu zocampus_otp yet (migration 0049 names it; meta-whatsapp.ts
  // WHATSAPP_LANGUAGES_PENDING). Until the owner's Telugu template is approved, a Telugu parent's code goes on WhatsApp
  // in English.
  it('a Telugu parent’s code resolves the Telugu row, and goes to Meta on the approved English template', async () => {
    const languages: string[] = []
    useWhatsApp(
      new MetaWhatsAppTransport(
        async (_url, body) => {
          languages.push((body as { template: { language: { code: string } } }).template.language.code)
          return { status: 200, json: { messages: [{ id: 'wamid.te' }] } }
        },
        { phoneNumberId: '109876543210987', accessToken: 'token' },
      ),
    )
    await h.db.pool.query(`UPDATE guardians SET language = 'te' WHERE school_id = $1 AND phone = $2`, [
      h.a.id,
      h.phoneA,
    ])
    try {
      expect((await webRequest(h.phoneA)).status).toBe(202)
      expect(languages).toEqual(['en'])
    } finally {
      await h.db.pool.query(`UPDATE guardians SET language = 'en' WHERE school_id = $1 AND phone = $2`, [
        h.a.id,
        h.phoneA,
      ])
    }
  })

  it('without WhatsApp wired (today), never waits: the send is not awaited', async () => {
    expect((await webRequest(h.phoneA)).status).toBe(202)
    expect(waited).toEqual([])
  })
})

describe('the platform’s own faults never tell a parent anything', () => {
  it('a token error (190) for a known parent answers 202 and logs an error', async () => {
    const errors = vi.spyOn(h.runtime.deps.log, 'error')
    useWhatsApp(
      new MetaWhatsAppTransport(
        async (_url, _body, _token) => ({
          status: 401,
          json: { error: { code: 190, message: 'Error validating access token' } },
        }),
        { phoneNumberId: '109876543210987', accessToken: 'secret-token-value', log: h.runtime.deps.log },
      ),
    )
    expect((await webRequest(h.phoneA)).status).toBe(202)
    const logged = JSON.stringify(errors.mock.calls)
    expect(logged).toContain('config')
    expect(logged).not.toContain('secret-token-value')
  })

  it('no approved template answers 202 and logs an error', async () => {
    const errors = vi.spyOn(h.runtime.deps.log, 'error')
    useWhatsApp(taking)
    await h.db.pool.query(
      `UPDATE platform_message_templates SET whatsapp_template_name = NULL, whatsapp_language = NULL WHERE key = 'otp'`,
    )
    try {
      expect((await webRequest(h.phoneA)).status).toBe(202)
      expect(handed).toEqual([])
      expect(JSON.stringify(errors.mock.calls)).toContain('no registered template')
    } finally {
      await h.db.pool.query(
        `UPDATE platform_message_templates SET whatsapp_template_name = 'zocampus_otp', whatsapp_language = language
          WHERE key = 'otp'`,
      )
    }
  })

  it('a recipient refusal from Meta still answers 422', async () => {
    useWhatsApp(
      new MetaWhatsAppTransport(
        async () => ({ status: 400, json: { error: { code: 131026, message: 'Message undeliverable' } } }),
        { phoneNumberId: '109876543210987', accessToken: 'token' },
      ),
    )
    expect((await webRequest(h.phoneA)).status).toBe(422)
  })
})

describe('every code request answers at the same moment (CODE_ANSWER_MS)', () => {
  it('unknown answers at T', async () => {
    useWhatsApp(taking)
    const release = holdAnswers()
    const req = started(webRequest(unknownPhone, h.a.subdomain, raw))
    await until(() => waited.length === 1)
    await settle()
    expect(req.answered()).toBe(false)
    release()
    expect((await req.response).status).toBe(202)
  })

  it('known fast success answers at T with 202', async () => {
    useWhatsApp(taking)
    const release = holdAnswers()
    const req = started(webRequest(h.phoneA, h.a.subdomain, raw))
    await until(() => handed.length === 1)
    await settle()
    expect(req.answered()).toBe(false)
    release()
    expect((await req.response).status).toBe(202)
  })

  it('known slow send (> T) answers at T with 202, and the send carries on', async () => {
    const meta = deferred()
    let finished = false
    useWhatsApp(
      recording(async () => {
        await meta.promise
        finished = true
      }),
    )
    const release = holdAnswers()
    const req = started(webRequest(h.phoneA, h.a.subdomain, raw))
    await until(() => handed.length === 1)
    await settle()
    expect(req.answered()).toBe(false)
    release()
    expect((await req.response).status).toBe(202)
    expect(finished).toBe(false)
    meta.resolve()
    await gateway.idle()
    expect(finished).toBe(true)
  })

  it('known fast recipient-refusal answers at T with 422', async () => {
    useWhatsApp(refusingNumber)
    const release = holdAnswers()
    const req = started(webRequest(h.phoneA, h.a.subdomain, raw))
    await until(() => handed.length === 1)
    await settle()
    expect(req.answered()).toBe(false)
    release()
    const res = await req.response
    expect(res.status).toBe(422)
    expect(res.body).toMatchObject({ error: { code: 'code_undeliverable' } })
  })

  it('a recipient refusal arriving after T answers 202', async () => {
    const meta = deferred()
    useWhatsApp(
      recording(async () => {
        await meta.promise
        throw new DeliveryRefusedError('whatsapp (meta) refused: undeliverable (400 code 131026)', 'recipient')
      }),
    )
    const release = holdAnswers()
    const req = started(webRequest(h.phoneA, h.a.subdomain, raw))
    await until(() => handed.length === 1)
    release()
    expect((await req.response).status).toBe(202)
    meta.resolve()
  })
})
