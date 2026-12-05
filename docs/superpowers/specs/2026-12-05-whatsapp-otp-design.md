# WhatsApp sign-in codes: design (short)

5 December 2026. Approved by the owner the same day.

## Intent

Parents receive their sign-in code (and a staff phone reset code) on WhatsApp from ZoCampus's own number,
**+91 89789 82847**, through the owner's existing Meta app. Today no real SMS or WhatsApp provider is connected, so
codes only reach the server log, and production parents cannot sign in by OTP without it.

## Scope

- **In:** the `sign_in_code` and `reset_code` purposes to a phone, sent by WhatsApp.
- **Out (owner's call, 5 Dec):** school messages on WhatsApp (fee reminders, absence alerts, circulars) and their
  Utility templates. These are deferred, with a reminder saved. An SMS provider is out too.

## Approaches

- **Picked: Meta WhatsApp Cloud API, called directly.** The owner already has the Meta app and the number. There is
  no reseller markup, and it fits the existing provider slots (`WHATSAPP_PROVIDER`, `WHATSAPP_ACCESS_TOKEN`,
  `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_CALLBACK_SECRET`, `WHATSAPP_VERIFY_TOKEN` in
  `server/src/messaging/messaging-config.ts`).
- **Not picked: a reseller (BSP)** such as Gupshup or Interakt. It adds a per-message markup and a second account, and
  helps only if direct Meta access were a problem.

## Design

- **The `meta` WhatsApp adapter.** A new transport sends through the Graph API:
  `POST https://graph.facebook.com/<pinned version>/<WHATSAPP_PHONE_NUMBER_ID>/messages`.
  - The message is a `template` message using Meta's **Authentication** template `zocampus_otp`.
  - Its body parameter is the code, and its copy-code button parameter is the code.
  - The language is the parent's (`en`, `hi`, `kn`), falling back to `en` when Meta reports that language is missing
    (error 132001), and is retried once in `en`.
  - `meta` is added to `BUILT_WHATSAPP_PROVIDERS`.
  - Errors map to the existing transport errors:
    - Not a WhatsApp user / undeliverable (131026 and similar): refused, not retried.
    - 429 and 5xx: transient, retried by the gateway.
    - Auth or config errors: refused, with a clear log entry.
  - The token is never logged, and phone numbers are masked as elsewhere.
- **Template resolution.** The platform's `otp` template row carries `whatsappTemplateName = zocampus_otp` and the
  languages Meta approved. This is a migration or data update following the existing templates pattern, which the
  builder confirms.
- **Delivery reports.** The webhook uses the existing messaging-callbacks route:
  - `GET` answers Meta's verification challenge with `WHATSAPP_VERIFY_TOKEN`.
  - `POST` verifies `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with the app secret,
    `WHATSAPP_CALLBACK_SECRET`) and records sent, delivered, read and failed against the message log.
  - Unsigned or bad-signature posts get 401 and record nothing.
- **When WhatsApp can't deliver.**
  - With no SMS provider, the sign-in screen shows: "We couldn't send the code on WhatsApp. Check the number, or
    contact your school." This applies on the web and in the app, in en, hi and kn, from a new typed error code
    returned by the OTP request.
  - The request still answers the same way for unknown numbers, so there is still no enumeration. Only a known parent
    whose WhatsApp send was refused sees it.
- **Environments.**
  - Staging delivers only to `OUTBOUND_ALLOWLIST`, the owner's numbers, as today.
  - Production is switched on only with the owner's OK.
  - Tests never reach Meta: a fake sender is used, plus `messaging-boundary.test.ts`.
- **Costs.** Codes stay exempt from the school's cap and billing (`SYSTEM_PURPOSES`). Meta bills the platform per
  authentication message.

## Owner actions (Meta side)

1. Create the `zocampus_otp` **Authentication** template, with a copy-code button and English plus Hindi and Kannada
   if offered, and submit it.
2. Create a system user with `whatsapp_business_messaging` and `whatsapp_business_management`, then generate a
   permanent token. Store it in Parameter Store yourself.
3. Provide the Phone Number ID, the WhatsApp Business Account ID and the app secret. The app secret is also stored by
   you.
4. Add a payment method to the WhatsApp account. Complete business verification to lift the 250-recipient daily limit.

## Left to the builder

The Graph API version to pin, the exact webhook route paths, and the migration shape for the template row (following
existing patterns).
