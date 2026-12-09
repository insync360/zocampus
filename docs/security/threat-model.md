# ZoCampus threat model (Prompt 36)

Scope: the production system as built through Prompt 35. That is the React app (CloudFront + S3), the Hono API on EC2 behind an internal ALB, RDS Postgres 16, the private S3 files bucket, pg-boss jobs, the messaging gateway (push, SMS, WhatsApp, email adapters), the school's payment gateway (Razorpay, plus the simulated gateway outside production), the platform console (`/platform`) and support access.

How to read it. Every risk names the control that addresses it and a test that proves it. The test is a file under `server/src/__tests__/`, `shared/__tests__/`, `src/**/__tests__/`, `scripts/**/__tests__/` or `infra/modules/*/tests`, and it runs in CI. The OWASP ASVS L2 review that goes with this document is `asvs-l2.md`. The external test is scoped in `vapt-brief.md`.

## 1. Assets

| Asset | Where | Why it matters |
|---|---|---|
| Children's records: names, dates of birth, photographs, health notes, attendance, marks, report cards, documents (birth certificates, Aadhaar scans) | Postgres (per-school, RLS), S3 `schools/<school>/…` | Personal data of minors. DPDP Act: verifiable parental consent and purpose limits (CMP-1..4) |
| Guardians' phones and emails | Postgres `guardians`, `users` | Sign-in identifiers. Also usable for spam or phishing |
| Staff records: salaries, bank accounts, PAN/UAN/ESI numbers (sealed), payslips | Postgres (sealed columns), S3 | Financial and identity data. Field rules (`salaries`) limit who sees it |
| Money: the fee ledger, receipts, gateway orders and webhooks, refunds, payroll runs, GST invoices | Postgres, append-only with delete guards | Integrity: gapless series, no edits, reversal only |
| Credentials: password hashes (scrypt), sealed TOTP secrets, session/invite/reset/ticket token hashes, OTP code HMACs | Postgres identity tables (platform-level) | Taking these over takes over accounts |
| Secrets: DB IAM auth, the cookie/HMAC keys, TOTP sealing keys, gateway key secrets (sealed per school), messaging provider keys, Sentry DSN | SSM Parameter Store, sealed columns | Lose them and forgery or decryption becomes possible |
| The audit logs (`audit_log`, `platform_audit`) | Postgres, append-only (triggers `ENABLE ALWAYS`) | Evidence for every sensitive change |
| Availability at 8 am (registers), on fee due dates, on results days | the whole stack | Schools run on it |

## 2. Actors

| Actor | What they can legitimately do | What we assume they might try |
|---|---|---|
| Anonymous internet user | Open the sign-in pages, the public status page, `/api/health`, `/api/status` | Enumerate accounts, brute-force codes and passwords, flood code requests (SMS cost), scan for exposed routes, XSS and open redirects, abuse webhooks |
| Parent (phone + OTP; 180-day session) | Read their own children's data, pay fees online, message teachers in hours, answer consent, raise privacy requests, download their family's export | Read another family's child (IDOR), change amounts or receipts, replay a payment "success", download another family's export |
| Teacher / non-teaching staff | Their sections' registers, homework, marks entry, their own leave, claims and payslips | Read or write another section's students or marks, read salaries, read another person's payslip |
| Accountant, front office, counsellor, principal | Role- and field-scoped office work (fees, people, approvals) | Act outside their permission rows, see fields hidden from them (salaries, health notes, guardian phones) |
| A compromised school admin (valid admin session at school A) | Everything the admin role allows at school A | Reach school B (cross-tenant), escalate to the platform, tamper with the ledger or the audit log, run an erasure alone (needs a second person), upload content that attacks other users (stored XSS through files), use exports to exfiltrate everything quickly |
| Another school (a valid session at school B) | Its own data | Read or write school A's rows through ids, cookies across subdomains (same site), CORS, cached responses |
| Platform owner (password + TOTP always) | Onboard and offboard schools, move lifecycle states, billing, the demo/training resets, break-glass support | Mistakes rather than malice: offboarding the wrong school (subdomain typed again; a dry run first) |
| Platform support (password + TOTP) | Read the console; ask for time-boxed, read-only, masked access to one school that the school's admin grants | Write anything at a school, read unmasked data, outlast the grant, reach privacy exports |
| Payment gateway / messaging providers | Signed webhooks and delivery callbacks | Forged or replayed webhooks (anyone can POST to the URL) |
| An attacker with app_user's DB credentials (a compromised EC2 instance) | — | Bypass the API: RLS still binds app_user; identity tables are readable (accepted, documented in `server/README.md`) |

## 3. Entry points

- **App** (`https://<school>.zocampus.in/*`, `app.`/root address): static SPA from S3 via CloudFront; service worker `public/sw.js`; the installed Android app (TWA) opens the same origin.
- **School API** `/api/v1/*`: about 330 routes. Each one declares `permission(...)` and validates with zod (route-permissions.test.ts, route-inventory.test.ts).
- **Platform API** `/api/platform/*`: platform sessions only, behind a separate cookie.
- **Public**: `/api/health*`, `/api/version`, `/api/status`, and the sign-in routes (`/api/v1/auth/*`, `/api/platform/auth/*`, `/api/platform/enrol/*`).
- **Webhooks**: `/api/webhooks/payments/:provider/:token` (HMAC per gateway account) and `/api/webhooks/messaging/:provider` (provider signature).
- **Not in production**: `/api/dev/*` (the dev outbox and the local file store) and `/api/sim-gateway/*` (the simulated gateway). They are mounted only when their dependency exists (app.ts):
  - the outbox is never created in production (`auth/deps.ts`);
  - production refuses the simulated gateway (`payments-adapters.test.ts`).
- **S3 presigned links**: a PUT for uploads (type and size signed) and a GET for downloads (attachment, pinned type). Each lives 5 to 15 minutes.
- **Jobs** (pg-boss): imports, circulars, reminders, reconciliation, retention, offboarding. They run as app_user per school.
- **Operators**: SSM sessions, the deploy workflow (GitHub OIDC), the `platform-owner` ops command.

## 4. Trust boundaries

1. **Browser ↔ CloudFront.** TLS 1.2+, HSTS and the security headers. CloudFront overwrites `X-Forwarded-Host`, and the API trusts it only with `TRUST_FORWARDED_HOST=true`.
2. **CloudFront ↔ API.** A VPC origin to an internal ALB, with no public route to the API. The API's own headers apply to `/api/*`.
3. **School ↔ school.** The tenant boundary:
   - `school_id` comes only from the session (withSchool).
   - RLS is FORCEd on every school table, and app_user has no BYPASSRLS.
   - Each school has its own `__Host-` cookie on its subdomain.
   - CORS answers only exact origins.
   - Every school table has an index that starts with `school_id`.
4. **Role ↔ role within a school.** `permission()` checks the role, then the scope (own sections, own children, own record), then the state. `hideFields` applies the field rules.
5. **School ↔ platform.** A separate role (platform_app), a separate cookie, password plus TOTP always. Support views are read-only, masked, time-boxed, and granted by the school.
6. **App ↔ third parties.** Razorpay (checkout script, iframe, webhooks), Google Fonts, the SMS, WhatsApp and SES adapters (none live yet), Sentry (scrubbed events).
7. **API ↔ database.** IAM auth as app_user/platform_app, never migrator. `rds.force_ssl` is on. SECURITY DEFINER functions are on a reviewed allowlist.

## 5. Top risks, controls and proofs

| # | Risk | Control | Proof (tests) |
|---|---|---|---|
| R1 | **Cross-school read/write** (the worst outcome: one school sees another's children) | school_id from the session only; RLS FORCEd on every school table (`enable_school_isolation`); `withSchool` sets `app.school_id` transaction-locally; per-school cookies; exact CORS | `leak/leak.test.ts`, which discovers every school table and tries SELECT/INSERT/UPDATE/DELETE across schools; `leak/mutation.test.ts`, which shows the checks catch a broken policy; **`idor-matrix.test.ts` class 1**, where all 146 `:id` routes are called by school A with school B's ids and school B's rows are hashed before and after; `app.test.ts` (CORS) |
| R2 | **IDOR inside a school** (another family's child, another section, another person's payslip or export) | `permission()` plus `authorize(c, action, record)`. A scoped role's response is refused unless the route checked the record, and its write rolls back (`withSchoolFor`) | **`idor-matrix.test.ts` classes 2 and 3** (parent cross-family and teacher cross-section on every `:id` route, with a positive control on the caller's own record); `people-access.test.ts`, `learning.test.ts`, `privacy.test.ts`, `payroll.test.ts` |
| R3 | **A route without a permission gate or input validation** | Every route's first handler is `permission(...)`, and every parameter and body goes through `validate()` with zod | `route-permissions.test.ts`; **`route-inventory.test.ts`** (new route fails without zod on `:params` and bodies; source scan forbids raw request reads) |
| R4 | **Account takeover by guessing** (OTP or password brute force, credential stuffing) | 6-digit OTP, 5 tries per code, 5-minute life, lock after 5 failed codes per number or platform password, or 10 failed staff passwords per name/account, per-IP limits (for staff passwords a 300-failure backstop and 1,000 checks in all), all failing closed; scrypt with a dummy hash for unknown names; TOTP with replay refused (`last_step`) | `auth-parent.test.ts` (locks, limits, fail-closed, parallel guesses), `auth-staff.test.ts`, `auth-crypto.test.ts`, `platform-console.test.ts` |
| R5 | **Account enumeration** (which phones and emails are registered, and where) | The same answer for known and unknown on every pre-sign-in path. School names are shown only after a correct code. An account locked through one of its names answers its other names like a wrong password (Prompt 36) | **`enumeration.test.ts`** (status, body, headers and cookies compared on every path), `auth-parent.test.ts` "answers the same for a number that is not registered" |
| R6 | **Session theft or fixation** | Tokens are 256-bit and stored as sha256. Cookies are `__Host-`, Secure, HttpOnly and SameSite=Lax. A new session on every sign-in revokes the old one (school and, since Prompt 36, platform). Sessions rotate on a role switch and on the TOTP step. A removed role, a disabled person or a newly required TOTP takes effect on the next request | `auth-rotation.test.ts`, `auth-staff.test.ts`, `platform-console.test.ts` "signing in again in the same browser ends the session it had" |
| R7 | **CSRF** (schools' subdomains are the same site, so Lax cookies travel) | An Origin check plus a double-submit token on every unsafe method with a session cookie, and on sign-in and platform enrolment (login CSRF, Prompt 36) | `auth-parent.test.ts` (refusals), `platform-enrolment.test.ts` "every enrolment step needs the CSRF token" |
| R8 | **XSS** (a script in the app reads everything a parent or admin can) | React escaping; no HTML sinks in `src/`; a strict CSP with no inline script and no eval (Prompt 36) in every build, plus the header (needs OK); uploads never render inline | **`scripts/security/__tests__/csp.test.ts`**, `infra-csp.test.ts`; `upload-sniff.test.ts`; ZAP (section 6) |
| R9 | **Malicious uploads** (an HTML/SVG as "PDF/PNG", malware for staff) | Type and size are signed into the PUT link; completion checks the S3 HEAD and, since Prompt 36, the **first bytes' signature**; downloads are `attachment` with the recorded type; the API sends `nosniff`; keys are built on the server | `upload-sniff.test.ts`, `people-file.test.ts` "refuses to complete an upload whose bytes are not its declared type", `storage.test.ts` |
| R10 | **Open redirect** (sign-in hand-off, simulated gateway return, TWA school memory, download links) | Sign-in has no `return`/`next` parameter; the gateway return is limited to `/parent/fees…`; the school label is checked by `isSchoolLabel` everywhere; the ticket travels in the fragment; download links must be https or same-origin (Prompt 36) | `src/data/__tests__/security-links.test.ts`, `src/lib/__tests__/app-home.test.ts`, `app-launch.test.ts`, `sw-deep-link.test.ts`, `src/data/__tests__/fees-online.test.ts` |
| R11 | **Forged or replayed payment "success"** | The browser's word is never proof. Webhooks are HMAC-checked with the one account the URL token names, and are idempotent; reconciliation runs against the gateway | `fees-online.test.ts`, `payments-adapters.test.ts`, `leak.test.ts` (gateway_webhook_account) |
| R12 | **Ledger or audit tampering** (including by a compromised admin) | Append-only triggers (`ENABLE ALWAYS`); delete guards open only for demo/training/draft schools or the offboarding window; app_user can't TRUNCATE or ALTER | `constraints.test.ts`, `fees*.test.ts`, `payroll.test.ts`, `offboarding.test.ts` "no purge flag lets anyone delete a live school's ledger" |
| R13 | **SECURITY DEFINER misuse** (a function that crosses schools) | A reviewed allowlist of 21 functions. Each has a fixed `search_path = pg_catalog, <schema>, pg_temp`, an explicit grant and REVOKE FROM PUBLIC. Since Prompt 36 the check also covers who may call each function and the exact search_path, and `sign_off_handover` signs only as the transaction's actor (0036) | `leak.test.ts` (`rlsBypasses` and the callers list), `handover.test.ts` |
| R14 | **Support access abuse** | Requested by the team and granted by the school's admin. Read-only before any route (`supportViewGuard`) and in the database. An allowlist of readable routes. Responses masked. Every request audited before it runs. Revocable. Never reaches privacy routes or exports | `support-access.test.ts`, `privacy-support.test.ts`, `support-mask.test.ts`, `support-readable.test.ts` |
| R15 | **Privacy operations misuse** (one person erasing a child; offboarding the wrong school) | Erasure takes two people: one reviews, another runs it, and the database refuses a run by the reviewer. Offboarding is owner-only, needs the subdomain typed and runs a dry run first. The purge window holds only for an offboarded school after its export and agreed date | `privacy-erasure.test.ts`, `offboarding.test.ts` |
| R16 | **Cost and availability abuse** (SMS flood, export loops, heavy reports) | Per-number and per-IP code limits; per-school message caps; **per-person limits on exports, estimates, reports, imports, searches and upload links** (Prompt 36, `http/costly.ts`); body limit of 1 MB; import file and row limits | `auth-parent.test.ts` (code limits), `messaging.test.ts` (caps), **`costly-routes.test.ts`**, `app.test.ts` (413), `import-sheet.test.ts` |
| R17 | **CSV/XML injection in exports** | One formula guard for every CSV (`shared/csv.ts`, also behind spaces and in full-width signs, Prompt 36); XML escaped; export file names built from enums and cleaned ids | `shared/__tests__/fee-reports.test.ts`, `import-rules.test.ts`, `statutory-files.test.ts` |
| R18 | **Secrets or personal data in logs, errors or Sentry** | Typed errors with no stacks for clients. Structured logs mask phones, emails, Aadhaar, Postgres echoes and, since Prompt 36, tokens, tickets, links and S3 signatures. Sentry scrubbed. Codes are logged only in dev and test (and staging with `AUTH_LOG_CODES`, refused in production) | `redact.test.ts`, `logger.test.ts`, `sentry.test.ts`, `app.test.ts` "hides unexpected errors", `config.test.ts` |
| R19 | **SSRF** | No user-supplied URL is fetched. Push endpoints are limited to known push services over https (and a DB CHECK). Gateway and provider hosts are fixed | `web-push.test.ts`, `notifications.test.ts` |
| R20 | **Dependency compromise** | Pinned versions and a lockfile; `npm audit` triaged (`asvs-l2.md` §14); no SRI possible for Razorpay's script, so the CSP names its host | `npm audit` in the review; CI `npm ci` |
| R21 | **Infrastructure exposure** | The ALB is internal; the S3 buckets block public access and deny non-TLS; the files bucket is reached only through presigned links; IAM is least privilege (no delete on documents); RDS is private, encrypted and needs TLS | `infra/modules/*/tests` (instance role, edge); the infrastructure recommendations in `asvs-l2.md` §15 |

## 6. What changed in Prompt 36

| Change | Risk |
|---|---|
| The IDOR matrix over every `:id` route; another school's child gets 404 on child homework | R1, R2 |
| The route inventory: zod on every param and body; a raw-read scan | R3 |
| The enumeration suite; the locked-account oracle closed | R5 |
| Platform sign-in revokes the previous session | R6 |
| Login CSRF on `/api/platform/enrol/*` | R7 |
| A strict CSP in every build; a CloudFront header policy (needs OK) | R8 |
| Upload bytes checked against the declared type, on every completion path including paper consent forms | R9 |
| Safe-link checks: the school address, download links and the support hand-off origin | R10 |
| `sign_off_handover` bound to the actor; the SECURITY DEFINER check now covers callers and the exact search_path | R13 |
| Per-person limits on costly routes (HEAD counted as GET; support views counted) | R16 |
| New passwords: common words, keyboard runs and the person's or the school's own names refused | R4 |
| A NUL character in any input is a 400 (ZAP found a 500) | R3 |
| One CSV formula guard, including the teacher's marks template | R17 |
| Redaction of tokens, links and signatures | R18 |

## 7. Accepted risks (for the owner to confirm)

- **Lockout as denial of service.** Anyone can lock a known sign-in name for 15 minutes (5 tries), and keep doing it. This is the standard trade-off for AUTH-6. Monitor `auth.lockout` volume.
- **Long sessions** (parents 180 days sliding, staff "remember" 30/90 days). These are a product decision (AUTH-1) and above ASVS L2's 12 h guidance. The open question in `asvs-l2.md` is whether to shorten "remember" for admin and accountant.
- **`style-src 'unsafe-inline'`.** sonner and Radix inject styles at runtime, so it can't be removed without a nonce, which a static S3 site can't provide.
- **Identity tables are readable by app_user across schools**, by design (sign-in runs before a school is known). Only `src/auth/**` may touch them, enforced by a source scan.
- **An upload link can be reused after completion** within its 15 minutes, to replace the bytes with others of the same type and size. Downloads stay attachments with the recorded type. A fix would pin downloads to the S3 version id seen at completion (a schema change), and is recommended for v1.1.
- **Razorpay's script has no SRI** (Razorpay publishes no hashes); the CSP pins the host.
- **The build's CSP allows uploads to any S3 bucket in ap-south-1.** One build is promoted from staging to production, so it can't name one bucket. The CloudFront header (R1, needs OK) names the environment's own bucket, and both policies apply together.
- **Platform SECURITY DEFINER functions trust the platform user id their caller passes.** That is the design of every console function; the API's `permission('platform')` and role checks are the control. Recommended for v1.1: a platform actor setting in `withPlatform`, checked by the functions.
- **A copied invite link tells its holder whether the address has an account** (accepted by the owner, 9 Dec 2026). "Copy invite link" hands the office a staff member's one-time link to share by hand, so the holder may be the inviter. The preview's `hasPassword` says whether the address has a password account (the screen must ask for it), and the `code_required` answer after a new password says it has one without a password. Nothing else is shown. The account itself is guarded: onto an account with no password the link needs a code sent to the address, and a password never opens the parent role (`rolesAllowedFor`: parent side by code only).
