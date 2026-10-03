// Amazon SES email (Prompt 21; PRD COM-9): invites, reset codes and school email, from the verified zocampus.in domain
// (SPF, DKIM, DMARC: docs/backend/email.md). Wired only on staging and production with EMAIL_PROVIDER=ses and
// EMAIL_PROVIDER_APPROVED=true (messaging-config.ts); everywhere else email goes to the logging stub. Only the gateway
// reaches it (messaging-boundary.test.ts), so the UAT whitelist and staging's OUTBOUND_ALLOWLIST apply before any send.
//
// No AWS SDK client: one SESv2 SendEmail call (POST https://email.<region>.amazonaws.com/v2/email/outbound-emails),
// signed with SigV4 by @smithy/signature-v4 and the default credential chain (the instance role on EC2), exactly as
// storage/s3.ts signs S3 requests. Those packages already ship with @aws-sdk/rds-signer, so SES adds no dependency.
// The instance role needs ses:SendEmail on the domain identity (and the configuration set, when one is named).
import { HttpRequest } from '@smithy/core/protocols'
import { Sha256 } from '@smithy/core/checksum'
import { SignatureV4 } from '@smithy/signature-v4'
import { fromNodeProviderChain } from '@aws-sdk/credential-providers'
import type { SesSettings } from './messaging-config'
import { DeliveryRefusedError, type TransmitReceipt, type Transmission, type Transport } from './transports'

export interface SesTransportOptions {
  settings: SesSettings
  now: () => Date
  /** Tests pass fixed credentials and a fake fetch; production uses the default provider chain and fetch. */
  credentials?: ConstructorParameters<typeof SignatureV4>[0]['credentials']
  fetch?: typeof fetch
}

const SES_TIMEOUT_MS = 10_000

/** The subject and plain-text body for a message, by what it is for. No HTML: nothing to sanitise, nothing to track. */
export function renderEmail(message: Transmission): { subject: string; body: string } {
  const school = message.schoolName ? ` (${message.schoolName})` : ''
  switch (message.purpose) {
    case 'sign_in_code':
    case 'reset_code':
      return {
        subject: `Your Zocampus code${school}`,
        body: `Your code is ${message.code ?? ''}.\n\nIt works once and expires soon. Never share it: Zocampus will never ask you for it.\n\nIf you didn't ask for a code, you can ignore this email.`,
      }
    case 'invite':
      return {
        subject: `You're invited to ${message.schoolName ?? 'your school'} on Zocampus`,
        body: `You have been invited to ${message.schoolName ?? 'your school'} on Zocampus.\n\nSet your password here: ${message.link ?? ''}\n\nThe link works once. If you weren't expecting it, you can ignore this email.`,
      }
    default: {
      const lines = [message.text ?? message.template?.text ?? '']
      if (message.link) lines.push('', message.link)
      return { subject: message.title ?? message.schoolName ?? 'Zocampus', body: lines.join('\n') }
    }
  }
}

export class SesEmailTransport implements Transport {
  readonly live = true
  private readonly signer: SignatureV4
  private readonly hostname: string

  constructor(private readonly options: SesTransportOptions) {
    this.hostname = `email.${options.settings.region}.amazonaws.com`
    this.signer = new SignatureV4({
      service: 'ses',
      region: options.settings.region,
      credentials: options.credentials ?? fromNodeProviderChain(),
      sha256: Sha256,
    })
  }

  quotePaise(): number {
    // $0.10 per 1,000 emails: well under a paise each. Email is never billed to a school.
    return 0
  }

  async transmit(message: Transmission): Promise<TransmitReceipt> {
    if (message.channel !== 'email') throw new Error('ses: not an email')
    const { subject, body } = renderEmail(message)
    const payload = JSON.stringify({
      FromEmailAddress: this.options.settings.from,
      Destination: { ToAddresses: [message.to] },
      Content: {
        Simple: {
          Subject: { Data: [...subject].slice(0, 200).join(''), Charset: 'UTF-8' },
          Body: { Text: { Data: body, Charset: 'UTF-8' } },
        },
      },
      ...(this.options.settings.configurationSet
        ? { ConfigurationSetName: this.options.settings.configurationSet }
        : {}),
    })
    const request = new HttpRequest({
      method: 'POST',
      protocol: 'https:',
      hostname: this.hostname,
      path: '/v2/email/outbound-emails',
      headers: { host: this.hostname, 'content-type': 'application/json' },
      body: payload,
    })
    const signed = await this.signer.sign(request, { signingDate: this.options.now() })
    const doFetch = this.options.fetch ?? fetch
    // fetch sets Host itself (from the URL, the same name that was signed).
    const headers = Object.fromEntries(Object.entries(signed.headers).filter(([name]) => name !== 'host'))
    let response: Response
    try {
      response = await doFetch(`https://${this.hostname}${signed.path}`, {
        method: 'POST',
        headers,
        body: payload,
        signal: AbortSignal.timeout(SES_TIMEOUT_MS),
      })
    } catch (error) {
      // A network failure or the timeout: transient. Never the address or the body in the error.
      throw new Error(`ses: request failed (${(error as { name?: string }).name ?? 'network'})`)
    }
    if (!response.ok) {
      // The error's type only (e.g. MessageRejected, AccountSendingPausedException): never the body, which can echo
      // the address.
      const type = (response.headers.get('x-amzn-errortype') ?? '').split(':')[0]!.replace(/[^A-Za-z]/g, '')
      const detail = `ses: ${response.status}${type ? ` ${type}` : ''}`
      // A 403 from an expired instance-role token or clock skew clears itself; any other 403 (AccessDenied, an
      // unverified identity) would fail the same way again.
      const transient =
        (response.status === 403 && ['ExpiredToken', 'SignatureDoesNotMatch', 'RequestExpired'].includes(type)) ||
        response.status === 429 ||
        response.status >= 500 ||
        type === 'TooManyRequestsException'
      if (transient) throw new Error(detail)
      throw new DeliveryRefusedError(detail)
    }
    const answer = (await response.json().catch(() => ({}))) as { MessageId?: unknown }
    const id = typeof answer.MessageId === 'string' && answer.MessageId ? answer.MessageId.slice(0, 200) : undefined
    return { provider: 'ses', providerMessageId: id, costPaise: 0 }
  }
}
