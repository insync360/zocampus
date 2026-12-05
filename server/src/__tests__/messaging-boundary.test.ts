// The UAT guard can't be bypassed (Prompt 11; COM-5): every outbound message goes through the one gateway
// (src/messaging/gateway.ts), which applies the school's test mode and whitelist and logs each message. This scan fails
// if anything else can reach a channel: importing the transports, calling transmit(), making a transport or a sender of
// its own, constructing the gateway or a transport elsewhere, or importing a messaging vendor's SDK (SES, SNS,
// Pinpoint, Twilio, nodemailer, Firebase, web push, Indian SMS gateways ...) outside the transports module, where
// Prompt 21's adapters will live. Tests are exempt (they build gateways over recording transports).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))

/** Each rule: what it finds, and the only files allowed to contain it. */
const RULES: { name: string; pattern: RegExp; allowed: string[] }[] = [
  {
    name: 'imports the transports',
    pattern: /(from\s+|import\(\s*|require\(\s*)['"][^'"]*\/transports(\.[cm]?[jt]s)?['"]/,
    allowed: [
      'messaging/gateway.ts',
      'messaging/index.ts',
      'messaging/providers.ts',
      'messaging/ses.ts',
      'messaging/fcm.ts', // the FCM transport (native app Phase 0) is a Transport too
      'messaging/meta-whatsapp.ts', // Meta's WhatsApp Cloud API transport (WhatsApp sign-in codes, Dec 2026)
      'messaging/outcome.ts', // types only: what a transport is handed
    ],
  },
  {
    name: 'calls transmit()',
    // .transmit(  ['transmit'](  { transmit } = (destructuring) and transmit: as a key
    pattern: /\.transmit\s*\(|\[\s*['"`]transmit['"`]\s*\]|\{[^}]*\btransmit\b[^}]*\}\s*=|\btransmit\s*:/,
    allowed: ['messaging/gateway.ts'],
  },
  {
    name: 'implements a transport or a sender',
    pattern: /\bimplements\s+[\w\s,]*\b(Transport|OtpSender)\b/,
    allowed: [
      'messaging/transports.ts',
      'messaging/providers.ts',
      'messaging/ses.ts',
      'messaging/fcm.ts',
      'messaging/meta-whatsapp.ts',
      'auth/otp-sender.ts',
    ],
  },
  {
    name: 'constructs a transport or the gateway',
    pattern:
      /\bnew\s+(LogTransport|WebPushTransport|FcmTransport|MetaWhatsAppTransport|SesEmailTransport|SmsTransport|WhatsAppTransport|MessageGateway)\b/,
    allowed: ['messaging/index.ts'],
  },
  {
    name: 'imports a messaging vendor SDK',
    pattern: new RegExp(
      String.raw`(from\s+|import\(\s*|require\(\s*)['"](` +
        [
          'nodemailer',
          'twilio',
          'firebase-admin',
          'google-auth-library',
          'web-push',
          '@sendgrid\\/[\\w-]+',
          '@aws-sdk\\/client-(ses|sesv2|sns|pinpoint[\\w-]*|pinpoint-sms-voice[\\w-]*|socialmessaging)',
          '@vonage\\/[\\w-]+',
          'plivo',
          'msg91[\\w-]*',
          'gupshup[\\w-]*',
          'exotel[\\w-]*',
          'kaleyra[\\w-]*',
          'textlocal[\\w-]*',
          'messagebird',
          'onesignal[\\w-]*',
          'expo-server-sdk',
          'node-apn',
          '@parse\\/node-apn',
          'resend',
          'postmark',
          'mailgun(\\.js)?',
          '@mailchimp\\/[\\w-]+',
          'sib-api-v3-sdk',
          '@getbrevo\\/[\\w-]+',
        ].join('|') +
        String.raw`)(\/[^'"]*)?['"]`,
    ),
    allowed: ['messaging/transports.ts', 'messaging/providers.ts', 'messaging/ses.ts', 'messaging/fcm.ts'],
  },
  {
    // A raw HTTP call to a messaging provider's API.
    name: 'calls a messaging provider’s API',
    pattern:
      /graph\.facebook\.com|api\.twilio\.com|api\.msg91\.com|control\.msg91\.com|api\.gupshup\.io|api\.sendgrid\.com|api\.mailgun\.net|api\.postmarkapp\.com|api\.resend\.com|fcm\.googleapis\.com|api\.push\.apple\.com|email\.[a-z0-9-]+\.amazonaws\.com|sns\.[a-z0-9-]+\.amazonaws\.com|api\.kaleyra\.io|api\.exotel\.com|api\.textlocal\.in/,
    allowed: [
      'messaging/transports.ts',
      'messaging/providers.ts',
      'messaging/ses.ts',
      'messaging/fcm.ts',
      'messaging/meta-whatsapp.ts',
    ],
  },
  {
    // Only a root-address password reset may go out without naming a school (the gateway checks it too).
    name: 'sends without a school',
    pattern: /\bunscoped\s*:/,
    allowed: ['auth/otp-sender.ts', 'messaging/gateway.ts'],
  },
]

export function violations(path: string, source: string): string[] {
  return RULES.filter((rule) => !rule.allowed.includes(path) && rule.pattern.test(source)).map(
    (rule) => `${path}: ${rule.name}`,
  )
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : []
  })
}

describe('the outbound message gateway is the only way out', () => {
  it('the scan recognises each way around it', () => {
    const bad = (source: string) => violations('routes/circulars.ts', source)
    expect(bad(`import { LogTransport } from '../messaging/transports'`)).toEqual([
      'routes/circulars.ts: imports the transports',
    ])
    expect(bad(`const t = await import('../messaging/transports')`)).toHaveLength(1)
    expect(bad(`transport.transmit({ channel: 'sms' })`)).toEqual(['routes/circulars.ts: calls transmit()'])
    expect(bad(`transport['transmit'](message)`)).toEqual(['routes/circulars.ts: calls transmit()'])
    expect(bad(`const { transmit } = transport`)).toEqual(['routes/circulars.ts: calls transmit()'])
    expect(bad(`class Sms implements OtpSender {}`)).toEqual([
      'routes/circulars.ts: implements a transport or a sender',
    ])
    expect(bad(`class Sms implements Foo, Transport {}`)).toHaveLength(1)
    expect(bad(`const g = new MessageGateway(deps)`)).toEqual([
      'routes/circulars.ts: constructs a transport or the gateway',
    ])
    expect(bad(`const t = new LogTransport(log)`)).toHaveLength(1)
    expect(bad(`const t = new WebPushTransport(vapid)`)).toHaveLength(1)
    // Native app Phase 0: the FCM transport is built only in messaging/index.ts, and its auth library stays inside it.
    expect(bad(`const t = new FcmTransport(send)`)).toHaveLength(1)
    expect(bad(`import { GoogleAuth } from 'google-auth-library'`)).toHaveLength(1)
    expect(bad(`await fetch('https://fcm.googleapis.com/v1/projects/p/messages:send', opts)`)).toHaveLength(1)
    // Prompt 21's adapters: built only in messaging/index.ts, imported nowhere else.
    expect(bad(`const t = new SesEmailTransport(options)`)).toHaveLength(1)
    expect(bad(`const t = new SmsTransport(provider)`)).toHaveLength(1)
    expect(bad(`const t = new WhatsAppTransport(provider)`)).toHaveLength(1)
    // WhatsApp sign-in codes: Meta's transport is built only in messaging/index.ts, and only it calls the Graph API.
    expect(bad(`const t = new MetaWhatsAppTransport(send, settings)`)).toHaveLength(1)
    expect(bad(`class Meta implements Transport {}`)).toHaveLength(1)
    expect(bad(`class Gateway implements SmsProvider, Transport {}`)).toEqual([
      'routes/circulars.ts: implements a transport or a sender',
    ])
    expect(bad(`import webpush from 'web-push'`)).toHaveLength(1)
    expect(bad(`import { SESv2Client } from '@aws-sdk/client-sesv2'`)).toEqual([
      'routes/circulars.ts: imports a messaging vendor SDK',
    ])
    expect(bad(`import twilio from 'twilio'`)).toHaveLength(1)
    expect(bad(`import nodemailer from "nodemailer"`)).toHaveLength(1)
    expect(bad(`const sns = require('@aws-sdk/client-sns')`)).toHaveLength(1)
    expect(bad(`import admin from 'firebase-admin/messaging'`)).toHaveLength(1)
    expect(bad(`import { LogTransport } from '../messaging/transports.js'`)).toHaveLength(1)
    expect(bad(`import { Resend } from 'resend'`)).toHaveLength(1)
    expect(bad(`await fetch('https://graph.facebook.com/v20.0/123/messages', opts)`)).toEqual([
      'routes/circulars.ts: calls a messaging provider’s API',
    ])
    expect(bad(`await fetch('https://control.msg91.com/api/v5/flow', opts)`)).toHaveLength(1)
    expect(bad(`gateway.dispatch(m, { scope: { unscoped: 'root_password_reset' } })`)).toEqual([
      'routes/circulars.ts: sends without a school',
    ])
  })

  it('leaves ordinary code alone', () => {
    const fine = (source: string) => violations('routes/circulars.ts', source)
    expect(fine(`await deps.messaging.gateway.dispatch(messages, { scope: { schools: [id] } })`)).toEqual([])
    expect(fine(`import { createMessaging } from '../messaging'`)).toEqual([])
    expect(fine(`// the transports module is the gateway's alone`)).toEqual([])
    expect(fine(`import { S3Client } from '@aws-sdk/client-s3'`)).toEqual([])
    expect(fine(`import { Signer } from '@aws-sdk/rds-signer'`)).toEqual([])
  })

  it('nothing in server/src reaches a channel except through the gateway', () => {
    const offenders = files(SRC)
      .map((path) => relative(SRC, path).split(sep).join('/'))
      .filter((path) => !path.startsWith('__tests__/'))
      .flatMap((path) => violations(path, readFileSync(join(SRC, path), 'utf8')))
    expect(offenders).toEqual([])
  })

  it('the gateway is the only transmitter, and the transports module exists where the rules expect it', () => {
    const gateway = readFileSync(join(SRC, 'messaging/gateway.ts'), 'utf8')
    expect(gateway).toMatch(/\.transmit\s*\(/)
    expect(readFileSync(join(SRC, 'messaging/transports.ts'), 'utf8')).toMatch(/implements Transport/)
  })
})
