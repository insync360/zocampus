# WhatsApp sign-in codes: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send parent sign-in and phone reset codes on WhatsApp through Meta's Cloud API (from +91 89789 82847), with
signed delivery reports, and tell a known parent plainly when WhatsApp couldn't take the code.

**Architecture:** The messaging layer already has WhatsApp slots:
- the env keys in `server/src/messaging/messaging-config.ts`;
- `BUILT_WHATSAPP_PROVIDERS`;
- `GatewayOtpSender` trying `whatsapp` first;
- the `CallbackVerifier` with `challenge()` in `providers.ts`;
- `GET`/`POST /:provider` in `routes/messaging-callbacks.ts`.

This plan adds the `meta` adapter and verifier into those slots, the `otp` template's WhatsApp name, and a typed error
for an undeliverable code.

**Tech Stack:** Node 22, Hono, `fetch` to the Graph API (no SDK), zod, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-05-whatsapp-otp-design.md`

## Global Constraints

- **Template:** `zocampus_otp` (Meta "Authentication" category). The body parameter is the code, and the copy-code
  URL button parameter is the code.
- **Languages:** `en`, `hi`, `kn` from the parent's language. On Meta error 132001 (template not in that language),
  retry once in `en`.
- **Provider name:** `meta`. Env keys: `WHATSAPP_PROVIDER=meta`, `WHATSAPP_PROVIDER_APPROVED`,
  `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_CALLBACK_SECRET` (the app secret),
  `WHATSAPP_VERIFY_TOKEN`.
- **Webhook signature:** `X-Hub-Signature-256: sha256=<hex HMAC-SHA256(rawBody, WHATSAPP_CALLBACK_SECRET)>`, compared
  in constant time. A bad or missing signature gets 401 and records nothing.
- **Secrets and privacy:** no token or secret in logs, and phones masked (`messaging/mask.ts`). Tests never reach
  Meta, and `messaging-boundary.test.ts` must stay green.
- **Unchanged:** codes stay in `SYSTEM_PURPOSES` (never capped or billed to a school), and the OTP rate limits don't
  change.
- **No enumeration:** an unknown phone gets the same answer as today. Only a known parent whose WhatsApp send was
  refused, with no SMS fallback, gets the new error.

## Review Focus

1. **Meta returns 200 but the message later fails** (for example 131026, via the webhook). The sign-in screen has
   already said "sent". Expected: the delivery report updates the message log as failed. No UI change is needed in
   this plan. Task W2 test `webhook failed status marks the log failed`.
2. **A retry storm on 429 or 5xx** must use the gateway's existing transient retry, never an extra loop in the
   adapter. Task W1 test `429 maps to transient error, adapter sends once`.
3. **A replayed webhook** (the same status twice) is recorded once. Task W2 test `duplicate status ignored`.
4. **A webhook for a message we didn't send** (unknown wamid) is ignored without error and answered 200, so Meta
   doesn't retry forever. Task W2 test `unknown message id is ignored`.
5. **A Hindi or Kannada parent before those template languages are approved** gets the code in English (the 132001
   fallback). Task W1 test `missing language falls back to en once`.

---

### Task W1: The `meta` WhatsApp transport

**Files:**
- Create: `server/src/messaging/meta-whatsapp.ts`, `server/src/__tests__/meta-whatsapp.test.ts`
- Modify:
  - `server/src/messaging/messaging-config.ts`: `BUILT_WHATSAPP_PROVIDERS = ['meta']`.
  - `server/src/messaging/index.ts`: build the transport when `config.messaging.whatsapp?.provider === 'meta'` and
    the environment is not test.
  - The `otp` template row: a new migration `00xx_whatsapp_otp_template.sql` sets `whatsapp_template_name =
    'zocampus_otp'` and the languages, following how templates are seeded (read `messaging/templates.ts` and the
    migration that created the templates table).

**Interfaces:**
- Produces:
  - `class MetaWhatsAppTransport implements Transport` with `constructor(send: MetaSend, settings: { phoneNumberId:
    string })`.
  - `type MetaSend = (url: string, body: unknown, token: string) => Promise<{ status: number; json: unknown }>`.
  - The live sender is `makeMetaSend(accessToken)`: `fetch` with a 10 s abort and `Authorization: Bearer`.
- Request: `POST https://graph.facebook.com/v23.0/<phoneNumberId>/messages`. Pin the version as a constant and note
  it in the code. The body:
  `{ messaging_product: 'whatsapp', to: <E.164 without +>, type: 'template', template: { name, language: { code },
  components: [{ type: 'body', parameters: [{ type: 'text', text: code }] }, { type: 'button', sub_type: 'url',
  index: '0', parameters: [{ type: 'text', text: code }] }] } }`.
- The receipt is `{ provider: 'meta', providerMessageId: <messages[0].id> }`. `costPaise` comes from
  `messaging/costs.ts` if it has a WhatsApp authentication rate; otherwise it is 0 for system purposes.
- Error mapping:
  - 131026, 131047, 131051 and 133010 → `DeliveryRefusedError`.
  - 132001 → retry once with `en`, then refused.
  - 401, 403, and 190 (token) → `DeliveryRefusedError` with the log reason `config`.
  - 429, 5xx and network errors → a plain `Error` (transient).

- [ ] **Step 1: Write failing tests:**
  - `sends authentication template with code in body and button`: assert the exact body above for code `482913`,
    language `hi`, and `to` `919845022187`.
  - `missing language falls back to en once`.
  - `not a whatsapp user is refused` (131026).
  - `429 maps to transient error, adapter sends once`.
  - `token error is refused and never logs the token`: spy the logger and assert no call contains the token.
  - `config: WHATSAPP_PROVIDER=meta is accepted in production when approved`.
- [ ] **Step 2: Run.** Command: `npx vitest run server/src/__tests__/meta-whatsapp.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Add `graph.facebook.com` and `meta-whatsapp.ts` to `messaging-boundary.test.ts`'s
  allow-lists, the same way `fcm.ts` was added.
- [ ] **Step 4: Verify.** Command: `npm run typecheck && npm run lint && npx vitest run server/src/__tests__`.
  Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "WhatsApp: Meta Cloud API transport for sign-in codes"`.

### Task W2: Meta webhook verifier (challenge, signature, statuses)

**Files:** `server/src/messaging/meta-whatsapp.ts` (add the verifier), `server/src/messaging/index.ts` (register it in `callbacks` under `meta`), `server/src/__tests__/integration/meta-webhook.test.ts`

**Interfaces:**
- Produces: `class MetaCallbackVerifier implements CallbackVerifier` with `constructor({ appSecret, verifyToken })`.
  - `challenge(query)` returns `hub.challenge` when `hub.mode === 'subscribe'` and `hub.verify_token === verifyToken`,
    otherwise null.
  - `verify(req)` checks the constant-time HMAC.
  - `parse(raw, now)` maps
    `entry[].changes[].value.statuses[] {id, status: sent|delivered|read|failed, timestamp, errors?}` to
    `DeliveryReport[]`, using the `providerMessageId = id`.

- [ ] **Step 1: Write failing tests** (through `GET`/`POST /api/v1/messaging/callbacks/meta`, or whatever path the
  route mounts at):
  - `challenge answered with correct verify token`.
  - `challenge refused with wrong token`.
  - `unsigned post is 401 and records nothing`.
  - `signed delivered status updates the log`.
  - `webhook failed status marks the log failed`.
  - `duplicate status ignored`.
  - `unknown message id is ignored` (200).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** Command: `. <test-env> && npx vitest run server/src/__tests__/integration/meta-webhook.test.ts`
  plus typecheck. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "WhatsApp: signed Meta delivery reports"`.

### Task W3: Tell a parent when WhatsApp couldn't take the code

**Files:**
- `server/src/auth/otp-sender.ts`: `deliver` returns `'sent' | 'undeliverable'`. It is `undeliverable` only when
  WhatsApp refused, there is no SMS fallback, and the message wasn't suppressed by test mode.
- `server/src/auth/parent.ts`: `requestParentCode`, plus the app's OTP request in `routes/auth-app.ts`.
- `server/src/lib/errors.ts`: a new code `code_undeliverable`, status 422.
- `shared/api/errors.ts`: the `ApiErrorCode` union.
- The web sign-in page's error mapping, and the app's `authErrorMessage` (`apps/mobile/src/errors.ts`).
- `shared/locales/{en,hi,kn}/auth.ts`: key `otp.undeliverable` = "We couldn't send the code on WhatsApp. Check the
  number, or contact your school.", in all three languages.

**Interfaces:** `POST /v1/auth/otp/request` and `/v1/auth/app/otp/request` answer
`422 { error: { code: 'code_undeliverable' } }` only for a known parent phone whose code couldn't be delivered.
Unknown phones keep today's 202 answer.

- [ ] **Step 1: Write failing tests:**
  - `refused whatsapp with no sms answers code_undeliverable for a known parent`.
  - `unknown phone still answers 202 even when the transport refuses`.
  - `suppressed by UAT test mode still answers 202`.
  - `web and app map code_undeliverable to otp.undeliverable`: one web test and one mobile jest test.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** Command: `npm run typecheck && npm test` (env sourced) `&& npm run mobile:test`. Expected:
  PASS, and locale parity stays green.
- [ ] **Step 5: Commit:** `git commit -m "Sign-in: say plainly when WhatsApp couldn't take the code"`.

### Task W4: Switch on (main session and owner)

- [ ] **Owner:** do the Meta steps in the spec (template, system-user token, phone number id, WABA id, app secret,
  payment method). The owner stores `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_CALLBACK_SECRET` and `WHATSAPP_VERIFY_TOKEN` as
  SecureStrings under `/school-os/staging/app/`.
- [ ] **Main session:**
  - Put the non-secret keys (`WHATSAPP_PROVIDER=meta`, `WHATSAPP_PROVIDER_APPROVED=true`, `WHATSAPP_PHONE_NUMBER_ID`)
    in Terraform `extra_app_params` for staging. Reserve the secret names in the params module.
  - Make sure `OUTBOUND_ALLOWLIST` on staging holds only the owner's numbers.
  - Deploy staging.
  - Set the webhook URL in Meta to `https://api.staging.zocampus.in/api/v1/messaging/callbacks/meta`, or whatever
    the real path is.
- [ ] **Owner:** request a code for an allow-listed parent phone on staging. It should arrive on WhatsApp, and the
  log should show delivered.
- [ ] **Production,** with the owner's OK: the same keys under `/school-os/production/app/`, then deploy.
