// Messaging provider configuration (Prompt 21): an adapter is wired only in production, configured AND approved; no
// real message can be configured from development or tests; staging always has an allowlist.
import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from '../config'

const base = { DATABASE_URL: 'postgres://app_user:x@localhost:5432/school_os' }
const prod = {
  ...base,
  NODE_ENV: 'production',
  APP_ENV: 'production',
  AUTH_SECRET: 'a-production-secret-of-at-least-32-bytes!!',
  IP_HASH_SECRET: 'an-ip-hash-secret-of-at-least-32-bytes!!!',
  TRUSTED_PROXY_HOPS: '2',
  SCHOOL_BASE_DOMAIN: 'zocampus.in',
  TRUST_FORWARDED_HOST: 'true',
  AWS_REGION: 'ap-south-1',
}
const ses = {
  EMAIL_PROVIDER: 'ses',
  EMAIL_PROVIDER_APPROVED: 'true',
  SES_FROM_ADDRESS: 'ZoCampus <no-reply@zocampus.in>',
}

const problems = (env: Record<string, string>) => {
  try {
    loadConfig(env)
    return ''
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError)
    return (error as Error).message
  }
}

describe('messaging configuration', () => {
  it('logs every channel by default, everywhere', () => {
    expect(loadConfig(base).messaging).toEqual({
      sms: undefined,
      whatsapp: undefined,
      email: undefined,
      outboundAllowlist: undefined,
    })
    expect(loadConfig(prod).messaging.email).toBeUndefined()
  })

  it('refuses any approved provider outside production: no real message from a laptop or a test', () => {
    for (const NODE_ENV of ['development', 'test']) {
      expect(problems({ ...base, NODE_ENV, SMS_PROVIDER_APPROVED: 'true' })).toContain('SMS_PROVIDER_APPROVED')
      expect(problems({ ...base, NODE_ENV, WHATSAPP_PROVIDER_APPROVED: 'true' })).toContain(
        'WHATSAPP_PROVIDER_APPROVED',
      )
      expect(problems({ ...base, NODE_ENV, ...ses })).toContain('EMAIL_PROVIDER')
    }
  })

  it('wires SES only when it is configured and approved', () => {
    expect(loadConfig({ ...prod, ...ses }).messaging.email).toEqual({
      from: 'ZoCampus <no-reply@zocampus.in>',
      region: 'ap-south-1',
      configurationSet: undefined,
    })
    expect(loadConfig({ ...prod, ...ses, EMAIL_PROVIDER_APPROVED: 'false' }).messaging.email).toBeUndefined()
    expect(loadConfig({ ...prod, ...ses, EMAIL_PROVIDER_APPROVED: '' }).messaging.email).toBeUndefined()
    expect(problems({ ...prod, ...ses, SES_FROM_ADDRESS: '' })).toContain('SES_FROM_ADDRESS')
    expect(problems({ ...prod, ...ses, SES_FROM_ADDRESS: 'not an address' })).toContain('SES_FROM_ADDRESS')
  })

  it('refuses an approved SMS or WhatsApp provider no adapter exists for (only meta is built)', () => {
    const sms = {
      SMS_PROVIDER_APPROVED: 'true',
      SMS_PROVIDER: 'some-gateway',
      SMS_API_KEY: 'k',
      SMS_SENDER_ID: 'ZOCMPS',
      SMS_DLT_ENTITY_ID: '1201160000000000000',
      SMS_CALLBACK_SECRET: 's',
    }
    expect(problems({ ...prod, ...sms })).toContain('no adapter is built for "some-gateway" yet')
    expect(problems({ ...prod, SMS_PROVIDER_APPROVED: 'true' })).toContain('SMS_PROVIDER: is required')
    const wa = { WHATSAPP_PROVIDER_APPROVED: 'true', WHATSAPP_PROVIDER: 'gupshup' }
    expect(problems({ ...prod, ...wa })).toContain('no adapter is built for "gupshup" yet')
    // Configured but not approved: no error, and nothing is wired.
    const { SMS_PROVIDER_APPROVED: _, ...unapproved } = sms
    expect(loadConfig({ ...prod, ...unapproved }).messaging.sms).toBeUndefined()
  })

  it('gives staging an allowlist (empty when unset: nothing real goes out), and refuses one in production', () => {
    const staging = { ...prod, APP_ENV: 'staging' }
    expect(loadConfig(staging).messaging.outboundAllowlist).toEqual({ phones: [], emails: [] })
    expect(
      loadConfig({ ...staging, OUTBOUND_ALLOWLIST: '+919845022187, QA@ZoCampus.in' }).messaging.outboundAllowlist,
    ).toEqual({ phones: ['+919845022187'], emails: ['qa@zocampus.in'] })
    expect(problems({ ...staging, OUTBOUND_ALLOWLIST: '+919845022187,98450' })).toContain('OUTBOUND_ALLOWLIST')
    expect(problems({ ...prod, OUTBOUND_ALLOWLIST: '+919845022187' })).toContain('staging only')
    expect(loadConfig({ ...base, OUTBOUND_ALLOWLIST: '+919845022187' }).messaging.outboundAllowlist).toBeUndefined()
  })

  it('never puts a secret in a configuration error', () => {
    const message = problems({
      ...prod,
      SMS_PROVIDER_APPROVED: 'true',
      SMS_PROVIDER: 'x-gateway',
      SMS_API_KEY: 'super-secret-api-key-value',
    })
    expect(message).not.toContain('super-secret-api-key-value')
  })
})
