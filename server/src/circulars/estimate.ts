// The live recipient count and billed estimate the console shows while a circular is composed (Prompt 22, with
// Prompt 21's billing). The audience is resolved exactly as a send would resolve it now (./audience.ts), its paid
// messages built exactly as the send builds them (./send.ts paidMessages), and the gateway plans them without sending
// (MessageGateway.estimate: the school's channels, test mode and cap, and each message's quote plus the school's
// markup). So the estimate is what the send would bill, as long as the audience and the providers' quotes hold.
import {
  audienceLabel,
  unitOf,
  type CircularAudience,
  type CircularChannel,
  type CircularReach,
} from '@shared/circulars'
import type { Database } from '../db/pool'
import { withSchool } from '../db/school-scope'
import type { MessageGateway } from '../messaging'
import { resolveAudience } from './audience'
import { paidMessages, schoolOf, type CircularDeps } from './send'

/** The number a price is quoted for when the audience has nobody on a paid channel yet (never sent to). */
const SAMPLE_PHONE = '+919000000000'

export async function estimateReach(
  deps: { db: Database; gateway: MessageGateway; config: CircularDeps['config'] },
  schoolId: string,
  input: { audience: CircularAudience; channels: readonly CircularChannel[]; title?: string },
): Promise<CircularReach> {
  const { resolved, school } = await withSchool(deps.db, schoolId, async (scope) => ({
    resolved: await resolveAudience(scope, input.audience, input.channels),
    school: await schoolOf(scope, deps.config),
  }))
  const title = input.title?.trim() || 'Circular'
  const messages = paidMessages(resolved.recipients, { title }, school)
  const [sample] = paidMessages(
    [{ paidChannel: 'sms', phone: SAMPLE_PHONE, email: null, language: 'en' }],
    { title },
    school,
  )
  const estimate = await deps.gateway.estimate(messages, schoolId, sample)
  return {
    label: audienceLabel(input.audience),
    unit: unitOf(input.audience.kind),
    recipients: resolved.recipients.length,
    inApp: resolved.recipients.filter((p) => p.userId).length,
    whatsapp: estimate.sending.whatsapp,
    sms: estimate.sending.sms,
    notReached: Object.values(estimate.held).reduce((n, x) => n + (x ?? 0), 0),
    estimatedPaise: estimate.billedPaise,
    estimatedByChannel: { whatsapp: estimate.billedByChannel.whatsapp, sms: estimate.billedByChannel.sms },
    perMessagePaise: estimate.perMessagePaise,
  }
}
