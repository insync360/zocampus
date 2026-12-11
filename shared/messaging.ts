// Messaging costs, caps, delivery and templates (Prompt 21; PRD COM-3, COM-4, AUTH-1). Pure rules shared by the API
// (server/src/messaging) and the app.
//
// Money is integer paise throughout. A paid school message (SMS or WhatsApp, not a sign-in code, reset code or invite)
// is billed to the school at the provider's cost plus the school's markup (schools.messaging_markup_pct, default 20):
//
//   billed = round_half_up(cost × (100 + markup) / 100)
//
// computed in integers (no floating point): floor((cost × (100 + markup) + 50) / 100). Examples: 13 paise at 20% →
// 15.6 → 16; 25 paise at 20% → 30 exactly; 1 paise at 50% → 1.5 → 2 (a half paise rounds up); 0 → 0. Rounding is per
// message, because each message_log row carries its own billed amount and the month's spend is their sum.
//
// The monthly cap (schools.messaging_cap_paise) is on the billed amount of the IST calendar month. A paid school message
// goes only while it fits: spent < cap AND spent + its billed estimate <= cap, so a batch never overshoots the cap. At
// 80% of the cap (spent × 100 >= cap × 80, again in integers) the school's admins get one in-app warning per month; at
// 100% paid channels stop and only push and in-app go ("push-only fallback"). Sign-in codes, reset codes and invites
// are the platform's cost: never billed, never capped (shared/uat.ts SYSTEM_PURPOSES).

// ── Billing ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function assertPaise(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a whole number of paise ≥ 0`)
}

/** What the school is billed for one message: cost plus markup, rounded half up to the paise (see the header). */
export function billedPaise(costPaise: number, markupPct: number): number {
  assertPaise(costPaise, 'cost')
  if (!Number.isSafeInteger(markupPct) || markupPct < 0 || markupPct > 100) {
    throw new RangeError('markup must be a whole percentage from 0 to 100')
  }
  return Math.floor((costPaise * (100 + markupPct) + 50) / 100)
}

// ── The cap ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The share of the cap at which the admins are warned, in percent. */
export const CAP_WARNING_PCT = 80

/**
 * Whether one more paid message, billed `nextBilledPaise`, may go: the cap is set (0 means no paid messaging), the
 * month hasn't reached it, and this message doesn't take it past it.
 */
export function capAllowsSend(capPaise: number, spentPaise: number, nextBilledPaise: number): boolean {
  return capPaise > 0 && spentPaise < capPaise && spentPaise + nextBilledPaise <= capPaise
}

/** Whether the month's spend has reached the warning threshold (80% of the cap). Integer maths: exact at the edge. */
export function capWarningDue(capPaise: number, spentPaise: number): boolean {
  return capPaise > 0 && spentPaise * 100 >= capPaise * CAP_WARNING_PCT
}

/** The share of the cap used, in whole percent, rounded down (79.99% is 79), capped at 100 for display. */
export function capUsedPct(capPaise: number, spentPaise: number): number {
  if (capPaise <= 0) return spentPaise > 0 ? 100 : 0
  return Math.min(100, Math.floor((spentPaise * 100) / capPaise))
}

// ── The IST month ───────────────────────────────────────────────────────────────────────────────────────────────────

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000

/** The calendar month in India (UTC+05:30, no daylight saving) an instant falls in, as YYYY-MM. */
export function istMonthOf(instant: Date): string {
  return new Date(instant.getTime() + IST_OFFSET_MS).toISOString().slice(0, 7)
}

/** The instants the IST month of `instant` starts at (inclusive) and ends at (exclusive). */
export function istMonthBounds(instant: Date): { start: Date; end: Date } {
  const ist = new Date(instant.getTime() + IST_OFFSET_MS)
  const y = ist.getUTCFullYear()
  const m = ist.getUTCMonth()
  return {
    start: new Date(Date.UTC(y, m, 1) - IST_OFFSET_MS),
    end: new Date(Date.UTC(y, m + 1, 1) - IST_OFFSET_MS),
  }
}

// ── Delivery status (provider callbacks) ────────────────────────────────────────────────────────────────────────────
//
// message_log.status is what the gateway did (delivered to the provider, suppressed, failed). delivery_status is what
// the provider later reports through its signed callback: sent → delivered → read, or failed. It only moves forward
// (a late "sent" never undoes "read"), and "failed" is accepted only before "delivered". Migration 0016's
// record_message_delivery applies the same rule; a test compares them.

export const DELIVERY_STATUSES = ['sent', 'delivered', 'read', 'failed'] as const
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number]

const DELIVERY_RANK: Record<Exclude<DeliveryStatus, 'failed'>, number> = { sent: 1, delivered: 2, read: 3 }

export function isDeliveryStatus(value: unknown): value is DeliveryStatus {
  return typeof value === 'string' && (DELIVERY_STATUSES as readonly string[]).includes(value)
}

/** The delivery status after a callback reports `incoming`, or null when the report changes nothing. */
export function nextDeliveryStatus(current: DeliveryStatus | null, incoming: DeliveryStatus): DeliveryStatus | null {
  if (current === incoming) return null
  if (current === 'failed') return null
  if (incoming === 'failed') return current === null || current === 'sent' ? 'failed' : null
  if (current === null) return incoming
  return DELIVERY_RANK[incoming] > DELIVERY_RANK[current] ? incoming : null
}

// ── Templates (the platform registry) ───────────────────────────────────────────────────────────────────────────────
//
// Platform-level templates (table platform_message_templates, migration 0016): one row per key and language, with the
// DLT template id an SMS must carry in India and the WhatsApp template name Meta approved. The ids stay empty until the
// templates are registered with the chosen providers; an SMS or WhatsApp adapter refuses a template without its id.
// Schools read them; only the platform changes them. Bodies use {name} placeholders; the text registered with DLT
// must match the rendered body exactly (DLT writes the variables as {#var#}).

export const TEMPLATE_KEYS = ['otp', 'absent_alert', 'circular', 'test_message', 'fee_reminder'] as const
export type TemplateKey = (typeof TEMPLATE_KEYS)[number]

export const TEMPLATE_LANGUAGES = ['en', 'hi', 'kn', 'te'] as const
export type TemplateLanguage = (typeof TEMPLATE_LANGUAGES)[number]

export interface PlatformTemplate {
  id: string
  key: TemplateKey
  language: TemplateLanguage
  body: string
  variables: string[]
  /** The DLT content template id (SMS), or null until registered. */
  dltTemplateId: string | null
  /** The WhatsApp template's name and language code as Meta approved them, or null until approved. */
  whatsappTemplateName: string | null
  whatsappLanguage: string | null
}

export function isTemplateKey(value: unknown): value is TemplateKey {
  return typeof value === 'string' && (TEMPLATE_KEYS as readonly string[]).includes(value)
}

export function templateLanguageOf(language: string | null | undefined): TemplateLanguage {
  return (TEMPLATE_LANGUAGES as readonly string[]).includes(language ?? '') ? (language as TemplateLanguage) : 'en'
}

/** The template for a key in a language, falling back to English when that language has none. */
export function findTemplate<T extends { key: string; language: string }>(
  templates: readonly T[],
  key: TemplateKey,
  language: string | null | undefined,
): T | undefined {
  const lang = templateLanguageOf(language)
  return (
    templates.find((t) => t.key === key && t.language === lang) ??
    templates.find((t) => t.key === key && t.language === 'en')
  )
}

/** Fills {placeholders} in a template body; a missing value stays as written, so a gap is visible, not blank. */
export function renderTemplate(body: string, vars: Readonly<Record<string, string>>): string {
  return body.replace(/\{(\w+)\}/g, (whole, name: string) => vars[name] ?? whole)
}
