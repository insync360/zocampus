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
    pattern:
      /from\s+['"][^'"]*\/transports['"]|import\(\s*['"][^'"]*\/transports['"]\s*\)|require\(\s*['"][^'"]*\/transports['"]/,
    allowed: ['messaging/gateway.ts', 'messaging/index.ts'],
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
    allowed: ['messaging/transports.ts', 'auth/otp-sender.ts'],
  },
  {
    name: 'constructs a transport or the gateway',
    pattern: /\bnew\s+(LogTransport|MessageGateway)\b/,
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
        ].join('|') +
        String.raw`)(\/[^'"]*)?['"]`,
    ),
    allowed: ['messaging/transports.ts'],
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
    expect(bad(`import { SESv2Client } from '@aws-sdk/client-sesv2'`)).toEqual([
      'routes/circulars.ts: imports a messaging vendor SDK',
    ])
    expect(bad(`import twilio from 'twilio'`)).toHaveLength(1)
    expect(bad(`import nodemailer from "nodemailer"`)).toHaveLength(1)
    expect(bad(`const sns = require('@aws-sdk/client-sns')`)).toHaveLength(1)
    expect(bad(`import admin from 'firebase-admin/messaging'`)).toHaveLength(1)
  })

  it('leaves ordinary code alone', () => {
    const fine = (source: string) => violations('routes/circulars.ts', source)
    expect(fine(`await deps.messaging.gateway.dispatch(messages, { schoolIds: [id] })`)).toEqual([])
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
