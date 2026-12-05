# Messaging: channels, costs, caps and providers

Prompt 21 covers PRD COM-3, COM-4, COM-5 and AUTH-1. Every outbound message goes through one gateway, `server/src/messaging/gateway.ts`. This page covers what the gateway does, how messages are billed and capped, and what is needed to wire a real SMS or WhatsApp provider. Email (SES and domain authentication) is in `docs/backend/email.md`.

## Channels today

| Channel | Wired adapter | Otherwise |
|---|---|---|
| Push | Web push (VAPID), when `PUSH_DELIVERY=webpush` (Prompt 15) | Logging stub |
| Email | Amazon SES, on staging or production with `EMAIL_PROVIDER=ses` and `EMAIL_PROVIDER_APPROVED=true` | Logging stub |
| SMS | **None.** No provider is chosen or approved, so no adapter is built. | Logging stub |
| WhatsApp | **Meta Cloud API** (`meta`, `server/src/messaging/meta-whatsapp.ts`, Dec 2026): sign-in and reset codes only, as the `zocampus_otp` Authentication template. Wired only when `WHATSAPP_PROVIDER=meta` is configured and approved (not yet switched on). | Logging stub |

The logging stub (`LogTransport`) writes the message to the server log with the recipient masked. Outside production it also writes to the dev outbox (`GET /api/dev/outbox`). The code itself is logged only where `AUTH_LOG_CODES` allows. It sends nothing and costs nothing. Sign-in works locally exactly as before: the code is in the outbox.

## The gateway, in order

1. **Channel.** A school message on a paid channel the school has switched off falls back to email if the person has one. Otherwise it is `suppressed_channel_off`.
2. **UAT guard.** A school in UAT, in Handover, or in a training sandbox delivers only to its whitelist. Everything else is `suppressed_uat`. This applies to every channel, wired or not; `server/src/__tests__/integration/messaging.test.ts` proves it per channel.
3. **Staging guard.** On staging (`APP_ENV=staging`), a live adapter (SES, or a wired SMS or WhatsApp provider) delivers only to `OUTBOUND_ALLOWLIST`. Everything else is `suppressed_staging`, whatever the school's state. The guards check the address the message really goes to (for push, the person behind the device). The logging stub is not affected. **Push is not held to the staging allowlist** (open question for the owner): it reaches only devices that subscribed while signed in to staging, and Prompt 15's staging check pushes to a demo parent whose number must never be on an allowlist a real SMS could use.
4. **Monthly cap,** for paid school messages (SMS and WhatsApp). Sign-in codes, reset codes and invites are exempt and never billed.
5. **Send,** then write one `message_log` row per message.

`MessageGateway.estimate` (Prompt 22) runs steps 1 to 4 without sending or writing, so the console's cost estimate for a circular is exactly what its dispatch bills while the quotes hold. Circulars go as purpose `circular` (the platform's `circular` template), in one `message_log` batch per circular (and one per "Resend to failed"), which the delivered figures are read back from.

## Billing

```
billed = round_half_up(cost × (100 + markup) / 100)  =  floor((cost × (100 + markup) + 50) / 100)
```

- **Integer paise,** and rounding is per message. The markup is `schools.messaging_markup_pct`: 20 by default, 0 to 100.
- **Examples:** 13 paise at 20% bills 16 (15.6). 25 at 20% bills 30. 1 at 50% bills 2 (a half rounds up). 0 bills 0.
- **The cost** is the provider's reported price, or its quote when it reports none. A reported cost above ₹10 a message is not believed: the quote is recorded and a warning logged. A quote above ₹10 is refused (the message fails) rather than sent unpriced. A code or invite on a wired channel without its registered template fails (so the WhatsApp → SMS fallback takes over); a school message falls back to email.
- **Never billed more than the cap approved:** the school is billed `min(billed(cost), billed(quote))`. When a provider charges over its quote, the platform absorbs the difference and a warning is logged, so the cap is never overshot.
- **What is billed:**
  - Only a paid school message the provider accepted is billed (`billed_paise > 0` requires it; a CHECK enforces this).
  - Codes and invites record their cost as the platform's, and are billed 0.
  - A code logged at several schools carries the cost on the first school's row only.
  - A later "failed" delivery callback does not refund. Providers charge for submitted messages. Revisit this per provider.

## The cap (COM-4)

- **What it caps:** `schools.messaging_cap_paise`, against the IST month's `SUM(billed_paise)` from `message_log`. A cap of 0 means no paid messaging.
- **When a message may go:** a paid message goes only while `spent < cap` and `spent + its billed estimate <= cap`. So a batch never overshoots the cap.
- **Reserve, then send:** a dispatch with paid messages takes a per-school advisory lock in a short transaction (lock timeout 5 s). It reads the month's spend (billed rows plus live holds), decides every message, writes one hold (`messaging_spend_holds`) for its billed estimates and commits. It then sends outside any transaction, each hand-over with a 20 s timeout. A second short transaction writes the `message_log` rows and releases the hold. Concurrent dispatches see each other's holds, and no connection waits on a provider. A dispatch that dies in between leaves a hold that expires (its longest possible run, sends × 20 s, plus an hour), so the cap errs towards stopping. If the logging transaction fails after the sends, it is retried, then logged as an error; the dispatch never throws, so callers do not send twice.
- **80% warning:** when `spent × 100 >= cap × 80`, each admin of the school gets one in-app notification per IST month (`notice.messagingCap`, dedupe key `messaging-cap-80:<YYYY-MM>`). It links to Settings and is never pushed.
- **100%:** paid messages are `suppressed_cap`. Push and in-app still go. That is the push-only fallback.

## message_log (migration 0016)

New columns:

- `template_id`
- `recipient_hash`: HMAC-SHA256 under a key derived from `AUTH_SECRET`. `recipient_masked` stays for display.
- `provider`, `provider_message_id`
- `provider_cost_paise`, `markup_pct`, `billed_paise`
- `delivery_status`, `delivery_updated_at`

`status` gains `suppressed_staging`. The table stays append-only for `app_user`.

## Templates

A wired SMS or WhatsApp adapter sends only registered templates. A message without one (for example a substitution notice, which has no template yet) goes by email when the person has one, else `suppressed_channel_off`. The platform's test message is a paid school message like any other (capped and billed in UAT). On SMS and WhatsApp it goes as the `test_message` template, so the platform's custom text is used only by email and the log.

`platform_message_templates` holds one row per key and language (`en`, `hi`, `kn`), with:

- `dlt_template_id`: SMS in India needs it.
- `whatsapp_template_name` and `whatsapp_language`: Meta-approved, for business-initiated WhatsApp.

Seeded keys are `otp`, `absent_alert`, `circular`, `test_message` and `fee_reminder` (Prompt 20: one message per family, naming the children and the total overdue), with the ids empty until they are registered. Schools read the table; only the platform changes it, through migrations for now. A message names a template plus its variables. The gateway picks the person's language, falling back to English. The SMS and WhatsApp adapters send the template and refuse a message without its registered id.

## The sign-in code (AUTH-1)

Known gap, for when WhatsApp is wired: WhatsApp often reports "not on WhatsApp" later, through the delivery callback, not at send time. The fallback here covers only send-time failures. The code isn't stored in plain text, so a later SMS must be a fresh code, either a "Send by SMS instead" on the sign-in screen or a job on a `failed` callback. Since the WhatsApp sign-in codes work (Dec 2026) the code goes in the guardian's language (en, hi, kn); a language Meta hasn't approved yet (error 132001) is retried once in English. A failed status from Meta's webhook marks the message_log row failed. With WhatsApp wired and no SMS, a known parent whose number WhatsApp refused (131026, 131047, 131051, 133010) gets `422 code_undeliverable` ("We couldn't send the code on WhatsApp. Check the number, or contact your school."). The platform's own faults (token, permissions, a missing template) answer 202 and are logged at error level. Unknown numbers keep the 202, and in that mode every code request answers at exactly 3 s (`CODE_ANSWER_MS`), known or not, so timing doesn't tell them apart; a send still going then carries on (`server/src/auth/parent.ts`).

`GatewayOtpSender` sends a phone code as the `otp` template:

1. By WhatsApp, when a WhatsApp provider is wired.
2. By SMS when WhatsApp fails to take it and an SMS provider is wired.
3. With neither wired, to the logging stub on "sms", as before.

Codes are exempt from the cap.

## Delivery callbacks

- **The route:** `POST /api/webhooks/messaging/:provider`, plus `GET` for a subscription check such as Meta's `hub.challenge`.
- **Signature first:** the provider's `CallbackVerifier` checks the signature over the raw body before anything in the body is read. An unknown provider gets 404; a bad signature gets 401.
- **What a verified report can change:** it calls `record_message_delivery`, a SECURITY DEFINER function. That function moves `delivery_status` forward only (sent → delivered → read, or failed before delivery) and changes nothing else. Replays are no-ops.
- **Today's verifier:** only the logging stub's. It is a stub signature, `X-Stub-Signature: sha256=<HMAC of the body>`, available only outside production.

What each provider will need:

| Provider kind | Signature check | Secret (Parameter Store) |
|---|---|---|
| Meta WhatsApp Cloud API | `X-Hub-Signature-256: sha256=HMAC-SHA256(app secret, raw body)`; GET `hub.mode=subscribe`, `hub.verify_token`, answer `hub.challenge` | `WHATSAPP_CALLBACK_SECRET` (app secret), `WHATSAPP_VERIFY_TOKEN` |
| A WhatsApp BSP | The BSP's scheme (usually an HMAC header or a shared token) | `WHATSAPP_CALLBACK_SECRET` |
| A DLT SMS provider | The provider's scheme (an HMAC header, or a token plus an IP allowlist) | `SMS_CALLBACK_SECRET` |
| SES | SNS message signature (fetch and verify the signing certificate) | none |

## Wiring a real SMS or WhatsApp provider

Code work, once the owner has chosen a provider:

1. Write an adapter that implements `SmsProvider` or `WhatsAppProvider`, plus a `CallbackVerifier`, in `server/src/messaging/providers.ts`. These are the only files, with `transports.ts` and `ses.ts`, allowed to call a vendor; `messaging-boundary.test.ts` enforces it.
2. Add the provider's name to `BUILT_SMS_PROVIDERS` or `BUILT_WHATSAPP_PROVIDERS` in `messaging-config.ts`.
3. Construct it in `messaging/index.ts`, register its verifier, and add tests with a fake HTTP layer.
4. Set the Parameter Store values (names below), then `*_PROVIDER_APPROVED=true` by hand.

**What the owner needs to provide, for SMS (DLT, India):**

- Principal entity registration on a DLT portal (Jio, Airtel, Vi or BSNL). That gives `SMS_DLT_ENTITY_ID`.
- A 6-character header, such as `ZOCMPS`, which becomes `SMS_SENDER_ID`.
- Each template registered with its exact text: OTP (category "Service Implicit"), absent alert and circular ("Service Explicit"). Their ids go into `platform_message_templates.dlt_template_id`.
- An account with a DLT-registered SMS provider, which gives `SMS_PROVIDER` and the `SMS_API_KEY` secret, and its callback secret, `SMS_CALLBACK_SECRET`.
- The provider's price per segment.

**What the owner needs to provide, for WhatsApp:**

- A Meta Business account, verified.
- A WhatsApp Business Account, and a phone number not already used on WhatsApp (`WHATSAPP_PHONE_NUMBER_ID`).
- Either the Cloud API directly (a system-user token, `WHATSAPP_ACCESS_TOKEN`, plus the app secret, `WHATSAPP_CALLBACK_SECRET`) or a BSP account.
- Approved templates: an "Authentication" template for the OTP, and "Utility" templates for the absent alert and circular, in en, hi and kn. Their names go into `platform_message_templates.whatsapp_template_name`.
- The per-message prices in India.

Parameter Store names (all SecureString for secrets) are listed in `.env.example` and `server/src/messaging/messaging-config.ts`:

- SMS: `SMS_PROVIDER`, `SMS_PROVIDER_APPROVED`, `SMS_API_KEY`, `SMS_SENDER_ID`, `SMS_DLT_ENTITY_ID`, `SMS_CALLBACK_SECRET`
- WhatsApp: `WHATSAPP_PROVIDER`, `WHATSAPP_PROVIDER_APPROVED`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_CALLBACK_SECRET`, `WHATSAPP_VERIFY_TOKEN`
- Email: `EMAIL_PROVIDER`, `EMAIL_PROVIDER_APPROVED`, `SES_FROM_ADDRESS`, `SES_REGION`, `SES_CONFIGURATION_SET`
- Staging: `OUTBOUND_ALLOWLIST`

Safety rails in config:

- Any `*_APPROVED=true` outside `NODE_ENV=production` stops the server.
- An approved provider with no built adapter stops the server.
- `OUTBOUND_ALLOWLIST` is refused in production.
- On staging an unset allowlist means nothing real goes out.
