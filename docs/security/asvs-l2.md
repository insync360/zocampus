# OWASP ASVS 4.0.3 Level 2: self-assessment (Prompt 36)

This is an internal review done before the external test (`vapt-brief.md`). The risks behind it are in `threat-model.md`, and the local DAST run is in `zap-local.md`.

**Statuses.**

| Status | Meaning |
|---|---|
| **Pass** | Met, with the evidence given |
| **Fixed** | Failed when reviewed, and fixed in this branch with a test |
| **Partial** | Partly met; what is missing is stated |
| **Accepted** | Not met by design; the owner should confirm (§16) |
| **N/A** | Doesn't apply to this system |

Evidence paths are relative to the repo. Tests run in CI (`npm test`).

**Scope.** ASVS L2, chapters V1 to V14, at the requirement level that matters for this system. Requirements about a technology we don't use (for example SAML, GraphQL or WebSockets) are grouped as N/A.

## Summary

Each row of the chapter tables below is one requirement, or a group of related ones. Counts are by row; a row that failed in review and is now fixed counts as **Fixed**.

| Chapter | Pass | Fixed | Partial | Accepted | N/A |
|---|---|---|---|---|---|
| V1 Architecture | 11 | 0 | 1 | 0 | 0 |
| V2 Authentication | 15 | 2 | 2 | 1 | 4 |
| V3 Session management | 7 | 1 | 0 | 3 | 1 |
| V4 Access control | 7 | 2 | 0 | 0 | 0 |
| V5 Validation, sanitisation, encoding | 12 | 2 | 0 | 0 | 3 |
| V6 Stored cryptography | 4 | 0 | 0 | 0 | 0 |
| V7 Errors and logging | 6 | 2 | 1 | 0 | 0 |
| V8 Data protection | 10 | 0 | 1 | 0 | 1 |
| V9 Communication | 4 | 0 | 1 | 0 | 0 |
| V10 Malicious code | 3 | 0 | 0 | 1 | 0 |
| V11 Business logic | 5 | 1 | 0 | 0 | 0 |
| V12 Files and resources | 7 | 1 | 1 | 0 | 1 |
| V13 API and web service | 7 | 1 | 0 | 0 | 1 |
| V14 Configuration | 14 | 2 | 1 | 1 | 0 |
| **Total** | **112** | **14** | **8** | **6** | **11** |

None of the 12 failures found in review is critical or high. All 12 are fixed in this branch, each with a test. Nothing is open in code at critical or high severity. The Partial and Accepted items are listed in §16 for the owner.

## Failures found and fixed in this branch

| # | ASVS | Was | Fix (commit area) | Test |
|---|---|---|---|---|
| F1 | 4.2.1 | `GET /homework/child/:id` answered 200 (an empty list) for another school's student id | It answers 404, like every student route | `idor-matrix.test.ts`, `learning.test.ts` |
| F2 | 2.2.1 / 3.x | A locked account showed "locked" through its *other* sign-in name, which reveals that the email and the phone are the same person | The account lock is answered like a wrong password; an unknown name makes the same reservations and queries | `auth-staff.test.ts`, `enumeration.test.ts` |
| F3 | 4.2.2 / 13.2.3 | Platform enrolment (`/api/platform/enrol/*`) took no CSRF token before a session existed (login CSRF) | The double-submit token is required on `/enrol/` as it is on `/auth/` | `platform-enrolment.test.ts` |
| F4 | 3.2.1 | Platform sign-in left the browser's previous console session alive | The previous session is revoked | `platform-console.test.ts` |
| F5 | 2.1.7 | A new password could be "Password@123" | Common passwords, base words with digits around them, repeats and keyboard or digit runs are refused when a password is *set* (not at sign-in) | `auth-password.test.ts` |
| F6 | 12.2.1 | An upload was checked by its declared type and size only, so an SVG or HTML could be stored as a PNG or PDF | Completion reads the first 16 bytes and checks the type's signature. This covers documents, circular and homework attachments, claim bills, ticket files and paper consent forms | `upload-sniff.test.ts`, `people-file.test.ts`, `privacy.test.ts` |
| F7 | 5.3.10 / 5.2.x | The CSV formula guard missed `" =…"` and full-width `＝＋－＠`; the teacher's marks template had no guard | One guard (`shared/csv.ts`) for every CSV | `fee-reports.test.ts`, `import-rules.test.ts` |
| F8 | 14.4.3 | The app had no CSP beyond `frame-ancestors` | A strict CSP in every build (no inline script, no eval; only Google Fonts and Razorpay), plus a header version in Terraform (needs OK) | `scripts/security/__tests__/csp.test.ts`, `infra-csp.test.ts`; 0 violations in a browser run (`zap-local.md` §2) |
| F9 | 5.1.4 / 7.4.1 | `?q=%00` returned a 500 from Postgres (found by ZAP) | `validate()` refuses a NUL in any input with 400 | `app.test.ts` |
| F10 | 11.1.4 | Exports, estimates, heavy reports, imports, searches and upload links had no per-person limit | `http/costly.ts`, a per-person limit for each kind:<br>• 60 exports per 10 minutes;<br>• 60 estimates and 120 reports a minute;<br>• 240 searches a minute;<br>• 300 import steps and 300 upload links an hour.<br>HEAD counts as GET; a support view counts against the team member | `costly-routes.test.ts` |
| F11 | 7.1.1 | Tokens, tickets, links and S3 signatures were not on the log redaction list | Key and pattern redaction | `redact.test.ts` |
| F12 | 14.2.1 | npm audit: proxy-addr (critical) and source-map-js (high). Neither was reachable | Patch bumps in the lockfile; `npm audit` reports 0 | §14 |

Defence-in-depth hardening that wasn't an ASVS failure:

- `sign_off_handover` bound to the actor (migration 0036);
- the SECURITY DEFINER check now covers callers and the exact search_path;
- the school address and download links are validated in the app;
- the support hand-off link is never built from a foreign Origin header.

## V1 Architecture, design and threat modelling

| ID | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 1.1.1 | Secure SDLC | Pass | CLAUDE.md "Definition of done" (TDD, review, CI) |
| 1.1.2 | Threat modelling | Pass | `docs/security/threat-model.md` |
| 1.1.3 | Security constraints in user stories | Pass | PRD AUTH-*, CMP-*, Security row |
| 1.1.4 | Trust boundaries documented | Pass | threat-model §4 |
| 1.1.5 | High-level architecture review | Pass | `docs/superpowers/specs/2026-10-02-backend-platform-design.md` |
| 1.1.6 | Centralised security controls | Pass | `permission()`, `validate()`, `withSchool`, `csrfProtection`, `idempotent()`, `rateLimit`/`costlyRequests` |
| 1.1.7 | Secure coding checklist available | Partial | CLAUDE.md standards plus this file; no developer checklist page yet |
| 1.2.x | Separate low-privilege OS/DB accounts per component | Pass | app_user / platform_app / migrator (NOBYPASSRLS); the instance role can't sign in as migrator (`infra/modules/compute/tests`) |
| 1.4.x | Trusted enforcement points; access control in one place | Pass | `http/permission.ts`, RLS; `route-permissions.test.ts` |
| 1.5.x | Input/output architecture (serialisation, encoding) | Pass | zod everywhere (`route-inventory.test.ts`), JSON only, React escaping |
| 1.6.x | Key management policy | Pass | Keys in SSM; sealed columns with key ids and rotation (`auth/totp-keys.ts`, keyed hashes) |
| 1.8/1.9/1.10/1.11/1.12/1.14 | Data classification, comms, malicious code, logic, files, config architecture | Pass / N/A | threat-model §1; N/A: no SOAP, no plugin system |

## V2 Authentication

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 2.1.1 | Passwords of at least 12 chars | **Partial** | Minimum 10 (`auth/password.ts`), decided in Prompt 5. ASVS says 12; see §16 Q1 |
| 2.1.2 | 64+ chars allowed | Pass | Maximum 200 |
| 2.1.3 | No truncation | Pass | scrypt over the full string |
| 2.1.4 | Any printable Unicode | Pass | zod string, no charset rule |
| 2.1.5 | Users can change their password | Accepted | Reset by code only; there is no signed-in "change password" screen. §16 Q2 |
| 2.1.6 | Change needs the current password | N/A | (as 2.1.5) |
| 2.1.7 | Breached or common passwords refused | **Fixed** (F5), partial | A local common-password and pattern check. No breach-database call (HIBP k-anonymity would send hash prefixes to a third party): §16 Q3 |
| 2.1.8 | Strength meter | N/A (L2 "should") | |
| 2.1.9 | No composition rules | Pass | Length plus the common-password check only |
| 2.1.10 | No periodic rotation | Pass | |
| 2.1.11 | Paste allowed | Pass | |
| 2.1.12 | Masked entry with show option | Pass | sign-in UI |
| 2.2.1 | Anti-automation (brute force, credential stuffing) | Pass / **Fixed** (F2) | Lockouts after 10 failed staff passwords, or 5 failed codes or platform passwords (per name, per account, per number), per-IP limits (staff passwords: 300 failures and 1,000 checks per 15 min), fail-closed: `auth-parent.test.ts`, `auth-staff.test.ts`, `enumeration.test.ts` |
| 2.2.2 | Weak authenticators limited | Pass | OTP by WhatsApp/SMS for parents only, 5 tries, 5-minute life |
| 2.2.3 | Notify on authentication changes | Partial | Password reset is audited; no notification to the person yet (§16 Q4) |
| 2.2.4–2.2.7 | Phishing resistance, MITM, replay | Pass | TOTP replay refused (`last_step`), TLS only, `__Host-` cookies |
| 2.3.x | Initial passwords and activation codes | Pass | Invites: 256-bit, single use, expiring, hashed (`auth/invites.ts`) |
| 2.3.x (copied invite links, Dec 2026) | An activation link handed to the office | Pass, with an **Accepted** leak | "Copy invite link" (`POST /auth/invites/link`) gives the office the link to share by hand, so holding it proves nothing about the address. Controls: onto an existing account with no password, the link needs a code sent to the address first (`invite_address`); a password never opens the parent role ("parent side by code only", `rolesAllowedFor`), so a password set through a link can't reach a family anywhere (`auth-invite-link.test.ts`). **Accepted by the owner on 9 Dec 2026:** whoever holds a copied link may learn whether its address already has a ZoCampus account with a password (the preview's `hasPassword`) or one without (the `code_required` answer after a new password). Nothing else about the account is shown |
| 2.4.1–2.4.5 | Credential storage | Pass | scrypt N=2^15, r=8, p=3, 16-byte salt, rehash on parameter change (`auth-password.test.ts`) |
| 2.5.1–2.5.7 | Recovery | Pass | Reset code by the registered channel, single use, expiring; the same answer for unknown names (`enumeration.test.ts`); all sessions revoked on reset |
| 2.6.x | Look-up secrets | N/A | None |
| 2.7.1–2.7.6 | Out-of-band (OTP) | Pass | 6 digits from a CSPRNG, HMAC at rest, 5-minute life, single use, rate-limited |
| 2.8.1–2.8.7 | One-time passwords (TOTP) | Pass | ±1 step, replay refused, sealed secret, lockout (`auth-crypto.test.ts`, `auth-staff.test.ts`) |
| 2.9.x | Cryptographic devices | N/A | |
| 2.10.x | Service credentials | Pass | DB by IAM token; no secrets in code (§14) |

## V3 Session management

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 3.1.1 | No session token in the URL | Pass | Cookies only; tickets and invite tokens in the fragment |
| 3.2.1 | New token on authentication | Pass / **Fixed** (F4) | School `startSession` revokes the old one; platform sign-in now does too |
| 3.2.2 | 64+ bits of entropy | Pass | 256-bit |
| 3.2.3 | Stored in cookies with secure attributes | Pass | `auth/cookies.ts` |
| 3.2.4 | Approved CSPRNG | Pass | `crypto.randomBytes` |
| 3.3.1 | Logout invalidates the session | Pass | `auth-parent.test.ts` "sign-out ends it on the server" |
| 3.3.2 | Re-authentication within 12 h / 30 min idle | **Accepted** | Parents 180 days sliding (AUTH-1), staff "remember" 30/90 days, staff desktop 12 h, platform 2 h idle / 8 h. §16 Q5 |
| 3.3.3 | Option to end other sessions | Accepted (as 2.1.5) | Reset revokes all; no session list yet. §16 Q2 |
| 3.3.4 | See active sessions | Accepted (as 3.3.3) | |
| 3.4.1–3.4.5 | Cookie attributes (`__Host-`, Secure, HttpOnly, SameSite, Path) | Pass | Production: `__Host-`, Secure, HttpOnly (except the readable CSRF cookie), SameSite=Lax, Path=/ (`cookies.ts`); ZAP cookie rules pass |
| 3.5.x | Token-based sessions (JWT) | N/A | Opaque tokens |
| 3.7.1 | Re-authentication for sensitive operations | Pass | Erasure needs two people; offboarding needs the subdomain typed; platform needs TOTP on every sign-in; bank and statutory reveals are audited and rate-limited |

## V4 Access control

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 4.1.1 | Enforced on a trusted server | Pass | `permission()` + RLS |
| 4.1.2 | Attributes not changeable by users | Pass | `school_id` from the session; mass assignment: strict or stripping zod schemas, server fields set after the spread |
| 4.1.3 | Least privilege | Pass | Role × module levels, field rules (`shared/permissions.ts`) |
| 4.1.5 | Fail securely | Pass | A scope check missing refuses the response and rolls back writes (`withSchoolFor`) |
| 4.2.1 | IDOR protection | Pass / **Fixed** (F1) | `idor-matrix.test.ts`, 146 `:id` routes. Writes get a body generated from their own zod schema. Only a 404 counts as proof. Class 1, cross-school: 129 refused on the record itself, 11 writes stopped at body validation, 1 refused for another reason (all listed in the test output), and school B's rows unchanged. Class 2, cross-family: 12 proven refusals. Class 3, cross-section: 8. In classes 2 and 3 a route counts only if the caller's own record gets past the role. The counts are a ratchet in the test. Ids in query strings and bodies are checked by the module tests and were reviewed by hand (§17) |
| 4.2.2 | CSRF | Pass / **Fixed** (F3) | `auth/middleware.ts` csrfProtection |
| 4.3.1 | Admin interfaces need MFA | Pass | Platform: password + TOTP always; schools may require TOTP for admin and accountant (AUTH-4) |
| 4.3.2 | No directory browsing or metadata exposure | Pass | ZAP 10033 pass; S3 private |
| 4.3.3 | Step-up for sensitive operations | Pass | as 3.7.1 |

## V5 Validation, sanitisation and encoding

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 5.1.1 | HTTP parameter pollution | Pass | zod on parsed query objects; ZAP 10026 pass |
| 5.1.2 | Mass assignment | Pass | strictObject / stripping schemas; reviewed per route group |
| 5.1.3 | All input validated (allow lists) | Pass / **Fixed** (F9) | `route-inventory.test.ts` (every param and body); NUL refused (`app.test.ts`) |
| 5.1.4 | Structured data typed | Pass | zod schemas (uuid, ISO dates, enums, paise integers) |
| 5.1.5 | URL redirects to allow lists | Pass | No server redirect parameters; app-side checks (`security-links.test.ts`, `sim-return`, `sw-deep-link.test.ts`) |
| 5.2.1–5.2.8 | Sanitisation (HTML, SVG, templates, SSRF, eval) | Pass | No HTML sinks; templates are plain-text variables; no eval; push endpoints on an allow list (SSRF) |
| 5.3.1 | Output encoding per context | Pass | React; JSON API; `nosniff` |
| 5.3.3 | Context-aware XSS escaping | Pass | ZAP XSS passive rules pass; CSP (F8) |
| 5.3.4 | Parameterised SQL | Pass | Drizzle + `sql` tagged templates; no string-built SQL with input (`sql.identifier` only for fixed table names) |
| 5.3.6 | JSON injection | Pass | `c.json` everywhere |
| 5.3.7 | LDAP / OS command injection | N/A | none |
| 5.3.8 | OS command injection | N/A | none |
| 5.3.9 | LFI/RFI | Pass | Keys built on the server, `isSafeKey` |
| 5.3.10 | XPath / XML injection | Pass | Tally XML escaped (`fees/tally.ts`, `payroll/tally.ts`) |
| (CSV) | Formula injection | **Fixed** (F7) | `shared/csv.ts` |
| 5.4.x | Memory safety | N/A | Managed runtime |
| 5.5.1–5.5.4 | Deserialisation | Pass | JSON only; imports never turn header names into keys; the XLSX reader caps zip parts and refuses DOCTYPE/ENTITY |

## V6 Stored cryptography

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 6.1.1–6.1.3 | Personal and financial data encrypted at rest | Pass | RDS and S3 encrypted (Terraform); identity numbers sealed with AES-GCM (`statutory`, bank accounts) |
| 6.2.1–6.2.8 | Approved algorithms, no custom crypto, rotation | Pass | Node crypto: AES-256-GCM, HMAC-SHA256, scrypt; key ids in sealed values |
| 6.3.x | Random values | Pass | `randomBytes`, `randomInt` |
| 6.4.1–6.4.2 | Key management (KMS/SSM) | Pass | SSM SecureString; the app can't read the DB master secret |

## V7 Error handling and logging

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 7.1.1 | No credentials or session tokens in logs | Pass / **Fixed** (F11) | `redact.test.ts` |
| 7.1.2 | No other sensitive data in logs | Pass | Phones, emails, names, Aadhaar and PG echoes masked; the path is logged without the query |
| 7.1.3 | Security events logged | Pass | `auth.*` audit actions, lockouts, `support.*`, platform_audit |
| 7.1.4 | Enough detail to investigate | Pass | request id, school_id, user_id |
| 7.2.1 | Authentication decisions logged | Pass | `auth.sign_in_failed` with a reason (`auditActions`) |
| 7.2.2 | Access-control failures logged | Partial | 403s appear in the request log by status; no per-decision audit row for non-support refusals |
| 7.3.1–7.3.4 | Log injection, protection, time sync | Pass | JSON logs (pino), request-id format checked, CloudWatch, NTP on EC2 |
| 7.4.1 | Generic error messages | Pass / **Fixed** (F9) | Typed codes, no stacks (`app.test.ts`); the NUL 500 is fixed |
| 7.4.2–7.4.3 | Exception handling, last-resort handler | Pass | `handleError`, Sentry scrubbed |

## V8 Data protection

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 8.1.1 | No caching of sensitive data at intermediaries | Pass | API `cache-control: no-store`; CloudFront CachingDisabled on `/api/*` |
| 8.1.2 | Server-side cached copies protected | Pass | The dashboard cache is per school, in process |
| 8.2.1 | Anti-caching headers | Pass | as 8.1.1 |
| 8.2.2 | Nothing sensitive in browser storage | Pass | The service worker caches the app shell and hashed assets only (`sw-routing.test.ts`); localStorage holds UI preferences and the school label (ZAP 120000 info) |
| 8.2.3 | Client data cleared on sign-out | Pass | Session state is reset; nothing personal is cached |
| 8.3.1 | Sensitive data in the body or headers, not the URL | Pass | ZAP 10024 pass. Downloads are presigned URLs, 5 minutes |
| 8.3.2 | Users can export or delete their data | Pass | Prompt 35: family export, erasure requests, offboarding (`privacy*.test.ts`) |
| 8.3.3 | Clear privacy notice | Partial | Prompt 35 notice marked "draft: needs lawyer review" |
| 8.3.4 | Sensitive data identified and policy applied | Pass | `server/README.md` "Privacy" inventory; field rules |
| 8.3.5 | Access to sensitive data audited | Pass | reveals, exports, support views audited |
| 8.3.6 | Sensitive data cleared from memory | N/A | Managed runtime |
| 8.3.7/8.3.8 | Encryption, retention | Pass | Retention schedule (Prompt 35) |

## V9 Communication

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 9.1.1 | TLS for all client connectivity | Pass | CloudFront redirect-to-https and https-only for `/api/*`; HSTS 2 years |
| 9.1.2 | Strong ciphers / TLS 1.2+ | Pass | `TLSv1.2_2021` with the custom domain |
| 9.1.3 | Old TLS disabled | Pass | as 9.1.2 |
| 9.2.1/9.2.2 | Trusted certificates for outbound; TLS to back ends | Pass | Razorpay, SES, S3 over https; RDS `rds.force_ssl` |
| 9.2.3/9.2.4 | Internal TLS; revocation | **Partial** | CloudFront → internal ALB is HTTP inside the VPC (no certificate yet: `infra/modules/edge` README). Recommendation R5 |

## V10 Malicious code

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 10.2.x | No backdoors, time bombs, phone-home | Pass | Reviewed; Sentry is the only telemetry and is off without a DSN |
| 10.3.1 | Auto-update integrity | Pass | Releases via CI with OIDC; promote copies the same artefact |
| 10.3.2 | SRI for third-party scripts | **Accepted** | Razorpay publishes no hashes; the CSP pins the host. Google Fonts CSS can't take SRI (it varies by browser) |
| 10.3.3 | Subdomain takeover | Pass | Wildcard DNS points to our own distribution only |

## V11 Business logic

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 11.1.1 | Sequential processing | Pass | gapless counters, locked rows |
| 11.1.2 | Realistic human timing | Pass | rate limits, lockouts |
| 11.1.3 | Limits per business action | Pass | message caps, code limits |
| 11.1.4 | Anti-automation on costly functions | **Fixed** (F10) | `costly-routes.test.ts` |
| 11.1.5 | Business-logic threats documented | Pass | threat-model R11–R16 |
| 11.1.6–11.1.8 | Race conditions, alerts | Pass | Idempotency keys; parallel-guess tests; the support audit before the handler |

## V12 Files and resources

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 12.1.1 | Size limits | Pass | Signed Content-Length; schema maxima; 1 MB body limit |
| 12.1.2 | Compressed-file limits | Pass | XLSX zip caps |
| 12.1.3 | Per-user quota | **Partial** | Upload-link rate limit (F10). Uploads never completed stay in production storage (no sweeper): recommendation R6 |
| 12.2.1 | Content matches the declared type | **Fixed** (F6) | `storage/sniff.ts` |
| 12.3.1–12.3.6 | Path traversal, LFI, RFI, SSRF via file names | Pass | Server-built keys, `safeFileName`, `isSafeKey` |
| 12.4.1 | Stored outside the web root, limited permissions | Pass | Private S3 bucket |
| 12.4.2 | Antivirus scanning | N/A | Not at L2 for our types; consider for v1.1 (R7) |
| 12.5.1 | Only allowed file extensions served | Pass | CloudFront serves the app bucket only |
| 12.5.2 | Uploads never executed or rendered as HTML | Pass | `attachment`, pinned type, `nosniff` |
| 12.6.1 | SSRF allow list | Pass | push endpoints (`web-push.test.ts`) |

## V13 API and web service

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 13.1.1 | Same encoding and parsers | Pass | JSON, UTF-8 |
| 13.1.3 | No sensitive data in API URLs | Pass | |
| 13.1.4 | Authorisation per resource, not per URL | Pass | `authorize(c, action, record)` |
| 13.1.5 | Content type checked | Pass | JSON parse; body limit |
| 13.2.1 | Methods restricted | Pass | Only registered methods; 404 typed |
| 13.2.2 | JSON schema validation | Pass | zod (`route-inventory.test.ts`) |
| 13.2.3 | CSRF on RESTful writes | Pass / **Fixed** (F3) | |
| 13.2.5/13.2.6 | Content-Type and headers checked | Pass | |
| 13.3.x / 13.4.x | SOAP, GraphQL | N/A | |

## V14 Configuration

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| 14.1.x | Build and deploy automation, reproducible | Pass | GitHub Actions; Terraform; `npm ci` |
| 14.2.1 | Components up to date, no known vulnerabilities | **Fixed** (F12) | §14 |
| 14.2.2 | Unneeded features removed | Pass | `/api/dev` and `/api/sim-gateway` are not mounted in production |
| 14.2.3 | SRI for external assets | Accepted (see 10.3.2) | |
| 14.2.4–14.2.6 | Pinned, trusted sources | Pass | lockfile; pinned versions |
| 14.3.1–14.3.3 | No debug output, version headers | Pass | ZAP 10036/10037 pass; typed errors |
| 14.4.1 | Content-Type with charset | Pass | |
| 14.4.2 | Attachment disposition for downloads | Pass | presigned GET |
| 14.4.3 | CSP | **Fixed** (F8) | build meta now; header after OK (R1) |
| 14.4.4 | nosniff | Pass | API and CloudFront |
| 14.4.5 | HSTS | Pass | 2 years, includeSubDomains (preload off: §16 Q6) |
| 14.4.6 | Referrer-Policy | Pass | |
| 14.4.7 | frame-ancestors | Pass | |
| 14.5.1 | Only needed HTTP methods | Pass | |
| 14.5.2 | Origin header not used for auth decisions | Pass | Origin is only an extra CSRF layer; the token is the control |
| 14.5.3 | Exact CORS allow list | Pass | exact origins only (`app.test.ts`) |
| 14.5.4 | Trusted proxy headers only | Pass | `TRUSTED_PROXY_HOPS`, `TRUST_FORWARDED_HOST` |
| (COOP/COEP/CORP) | Cross-origin isolation headers | Partial | COOP `same-origin-allow-popups` (Razorpay popups); COEP not set (it would break Google Fonts and Razorpay) |

## 14. Dependency audit (`npm audit`, 2026-10-18)

| Package | Severity | Path | Reachable? | Action |
|---|---|---|---|---|
| proxy-addr 2.0.7 | critical (GHSA-jqcg-44mw-7w3h, IP spoofing with IPv4-mapped IPv6 trust subnets) | express → the legacy `server.js` static server (Heroku) | No: `server.js` never sets `trust proxy`, and production serves the app from S3 | Bumped to 2.0.8 (patch, lockfile only, released 15 Sep 2026) |
| source-map-js 1.2.1 | high (GHSA-68fv-2mgg-jv7q, DoS on crafted source maps) | Vite, PostCSS, Tailwind (build time) | No: the build reads only our own maps | Bumped to 1.2.2 (patch, lockfile only, released 30 Sep 2026) |

After the bumps, `npm audit` reports **0 vulnerabilities** (490 dependencies). There were no blind upgrades: two transitive patch versions inside their declared ranges, and typecheck, build and tests are green.

**Secrets review.**

- `git grep` for keys and tokens finds only test fixtures and placeholders.
- `.env` is git-ignored; only `.env.example` is committed, with empty values.
- Production secrets live in SSM (`infra/modules/params`).
- Dev-only settings are refused where they'd be dangerous: an approved messaging provider outside production (`messaging-config.test.ts`), and the simulated gateway in production (`payments-adapters.test.ts`).
- `/api/dev` exists only where the dev outbox does, which is never in production (`auth/deps.ts`).
- Demo credentials are local-only and refused on RDS.

## 15. Infrastructure: recommendations that need the owner's OK

Nothing has been applied. Items R1 and R2 are in this branch as Terraform behind switches that default to **off**: `terraform validate` passes for staging and production, and the module tests pass. The rest are recommendations only.

| # | Change | Where | Default | Risk if applied | Why |
|---|---|---|---|---|---|
| **R1** | The app's full CSP, Permissions-Policy and COOP as CloudFront headers on the app's pages | `infra/modules/edge` (`aws_cloudfront_response_headers_policy.app`), `enable_app_csp_header` in both envs | off | Low: the same policy already ships as a meta tag. Turn it on in staging first, then check the console on sign-in, payments (Razorpay test mode) and fonts | Adds `frame-ancestors` to the policy, covers non-HTML files and the offline page, and names the environment's own bucket instead of the region wildcard |
| **R2** | **The S3 delete permission Prompt 35 needs:** `s3:DeleteObject` on `schools/*` and `s3:ListBucket` limited to the `schools/` prefix, for the API instance role | `infra/modules/compute` (`files_school_deletion`), `enable_school_file_deletion` in both envs (only with `enable_document_store`) | off | Medium by nature (deletion): scoped to `schools/*`; the bucket is versioned, so deletes leave markers until the lifecycle rule removes old versions | Offboarding deletes an offboarded school's files after its export and agreed date |
| R3 | AWS WAF on CloudFront: AWS managed rule groups (Core, Known Bad Inputs, IP reputation) in **count** mode first, plus a rate-based rule on `/api/v1/auth/*` and `/api/platform/auth/*` (for example 300 per 5 minutes per IP) | new `aws_wafv2_web_acl` (us-east-1) on the distribution | not written | Low in count mode; costs about $5–10 a month plus requests | Defence in depth for credential stuffing and SMS-cost abuse; the app limits stay the primary control |
| R4 | GuardDuty, and Security Hub with the AWS Foundational Best Practices standard, in ap-south-1 | account level | not written | None to the app; a small monthly cost | Threat detection and configuration drift |
| R5 | TLS between CloudFront and the ALB (an ACM certificate on the ALB, VPC origin `https-only`) | `infra/modules/edge` | not written | Low | ASVS 9.2.3; traffic is inside the VPC today |
| R6 | A lifecycle rule or sweeper for uploads that were never completed (keys no row references) | storage module or a job | not written | Low | ASVS 12.1.3; storage cost and stray personal data |
| R7 | Malware scanning of uploads (GuardDuty Malware Protection for S3) | account / bucket | not written | Cost per GB scanned | Files reach staff and parents |
| R8 | RDS: Performance Insights KMS, `log_connections`/`log_disconnections` exported; check `deletion_protection=true` in production | `infra/modules/database` | partly there | None | Investigation after an incident |
| R9 | CloudTrail organisation trail with log-file validation, to a locked S3 bucket | account | check the existing setup | None | Who changed the infrastructure |
| R10 | HSTS preload, once every `*.zocampus.in` host is HTTPS-only | edge | off | Hard to undo | §16 Q6 |

## 16. Open questions for the owner

1. **Q1: password length.** Raise the minimum from 10 to 12 (ASVS 2.1.1)? This is a UX change for staff: new passwords only.
2. **Q2: change password and sessions.** Add signed-in "change password" and "sign out other devices" for staff (ASVS 2.1.5, 3.3.3/3.3.4)? This is a small feature with UI.
3. **Q3: breached-password check.** Check new passwords against Have I Been Pwned's k-anonymity API, which sends a 5-character hash prefix to a third party? The local list refuses the most common passwords today.
4. **Q4: notifications.** Notify a staff member by email when their password is reset, or an authenticator is set up or removed (ASVS 2.2.3)?
5. **Q5: session lifetimes.** Keep parents at 180 days sliding (AUTH-1)? Should "remember this device" (30/90 days) stay available to **admin and accountant**, or should they be capped at 12 hours with a 30-minute idle limit (ASVS 3.3.2)? This is a UX change.
6. **Q6: HSTS preload** for `zocampus.in`. Once submitted it is hard to undo.
7. **Q7: first authenticator enrolment.** A school that requires TOTP lets a person enrol their first authenticator with the password alone. Should first enrolment need an emailed code too, and should admins be able to reset a staff member's authenticator?
8. Approve **R1 and R2** (and decide on R3–R9) before the VAPT window, so the firm tests what goes live.

## 17. Independent reviews

**First review** (a separate agent working as an attacker, against this branch and the running local servers):

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | Medium | A HEAD request skipped every costly-route limit on the GET entries (Hono runs the GET handler for HEAD) | Fixed: HEAD counts as GET; tested |
| 2 | Low | The IDOR matrix sent writes an empty body, so most writes stopped at validation; ids in query strings and bodies were not covered | Fixed for path ids: bodies are generated from the route's zod schema (130 refused on the record, was 84). The reviewer checked the body and query ids by hand (PTM booking, threads, homework seen/done, online fee orders, leave, privacy requests and consents, marks, report cards, registers): all scoped. Nothing was exploitable |
| 3 | Low | The upload link can be reused after completion to swap the bytes (same type and size) | Accepted for now: downloads stay attachments with the recorded type. Recommended for v1.1: pin downloads to the S3 version id, or copy to a server-owned key on completion (threat-model §7) |
| 4 | Low | An existing person's *current* password was put through the new-password rules on invite acceptance | Fixed: only a new account's password is checked |
| 5 | Low | The common-password check ignored context and some patterns | Fixed: the person's and the school's own names, zig-zags, a run with one extra character, a repeated word |
| 6 | Low | Password reset made one more query for a known name | Fixed: the same queries either way |
| 7 | Low/info | Costly-route gaps (fee reports, analysis, retention preview); support views not counted | Fixed |
| 8 | Info | The build's CSP allows uploads to any S3 bucket in the region (one build serves staging and production) | Accepted until R1 (the header naming the environment's bucket) is applied; §16 Q8 |
| 9 | Info | "support/enter has no login-CSRF token check" | Not an issue: its path is `/api/v1/auth/support/enter`, which the `/auth/` rule covers (`enumeration.test.ts` sends it with the token) |
| 10 | Info | Platform SECURITY DEFINER functions trust a platform user id the caller passes; `delete_unlinked_account` is not tied to a school | Accepted: this is the existing design for every platform function (the API's role check is the control). `delete_unlinked_account` removes only an account tied to nothing, which can sign in to nothing. A `withPlatform` actor setting is recommended for v1.1 |

**Second review** (a fresh agent, of the fixes above):

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | Medium | The name check refused strong passwords that merely contained a name or a school word inside another word ("Republican-Horse-42", "gravity Falls 2019!") | Fixed:<br>• a password counts as built on a name only when fewer than 4 of its letters are left once the name words are taken out;<br>• generic school and email words never count;<br>• a distinct message on screen (en/hi/kn) |
| 2 | Medium | A Hindi or Kannada password with a digit was refused as a "run" | Fixed: the digits-only rule applies only to all-digit passwords |
| 3 | Medium | The IDOR matrix counted any refusal as proof; arrays of ids in bodies got a made-up id; scoped classes counted a role's refusal | Fixed:<br>• only 404 is proof (others are listed by code);<br>• arrays take real ids;<br>• a write's own-record control;<br>• ratcheted counts |
| 4 | Medium-low | More expensive routes had no limit | Fixed: report cards, reissue, account generation, the late-fee run, the attendance overview, statutory views, reconciliation, the consent search |
| 5 | Low | 300 upload links an hour could be tight at onboarding | Raised to 600 |
| 6 | Low | A random password whose few letters spell "root" was refused | Fixed: the common-word rule applies to the letters only when they are most of the password |
| 7 | Low | Reset checks less context than invites (the account's name isn't checked before the code is used) | Accepted, deliberately: checking the name before the code would leak it |
| 8 | Low | Upload re-PUT after completion; a PDF whose header isn't at byte 0 is refused | Accepted (threat-model §7). The strict header position is deliberate |
| 9 | Low | `img-src` will need the files origin once photos or logos are served from S3 | Noted: today `photoUrl`/`logoUrl` are null on the server. Add the bucket to `img-src` in `scripts/security/csp.ts` and the edge policy when that ships |
