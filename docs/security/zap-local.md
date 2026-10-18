# Local DAST: OWASP ZAP and a browser CSP check (Prompt 36)

**What was scanned:** this machine only (`localhost`, reached from the ZAP container as `host.docker.internal`). No staging, production or other host was scanned.

**When:** 18–19 October 2026, branch `be/security/p36-security`.

## 1. Setup

| Part | How it ran |
|---|---|
| App | A production build (`NODE_ENV=production npx vite build`), served by `vite preview` on :5291. The preview sends the app's security headers and proxies `/api` to the API (`scripts/security/vite-plugin.ts`) |
| API | The esbuild bundle (`npm run server:build`, `node dist/index.js`) on :3036, against a freshly migrated and seeded local database (`school_os_p36`). The API ran with `NODE_ENV=development` so the dev outbox could hand out the parent's sign-in code. That also mounts `/api/dev/*` and the simulated gateway, which never exist in production; their routes were left out of the API scan |
| ZAP | `ghcr.io/zaproxy/zaproxy:stable` (pulled 18 Oct 2026) |
| Sign-ins | Admin: `ramesh.pai@aarambh.edu.in` with the local demo staff password. Parent: Suresh Sharma, +91 98450 22187, with the code from `/api/dev/outbox`. Session cookies were passed to ZAP as a `Cookie` header (`ZAP_AUTH_HEADER`) |

## 2. Browser CSP check (Playwright, Chromium)

A script signs in through the UI and records every `securitypolicyviolation` event, console error and failed request:

1. As the **admin**: `/admin`, students, the fees counter, settings, HR, reports, and the Add-student side panel (Radix injects a `<style>` there).
2. As the **parent**: home, attendance, learning, fees, inbox, the consent questions, the **Pay** dialog, and through to the **simulated gateway's pay page**.

The script is `scratchpad/p30-ui/p36-csp-check.mjs`; it is not part of the repo.

| Result | Value |
|---|---|
| CSP violations | **0** |
| Console errors | 2, both the expected `401` from `/api/v1/me` on the sign-in page before signing in |
| Failed requests | 0 |
| Google Fonts responses | 47, all 200 (CSS from fonts.googleapis.com, files from fonts.gstatic.com) |
| Cookies | `sos_session` HttpOnly, SameSite=Lax; `sos_csrf` readable (double submit), SameSite=Lax. Locally they have plain names and no Secure flag; production uses `__Host-` and Secure (`auth/cookies.ts`) |

**What the CSP was not checked against:** Razorpay's live checkout. No Razorpay keys exist locally, so the simulated gateway stands in. Before a real gateway is turned on, check the console on staging with Razorpay **test mode** (`asvs-l2.md` §15 R1). The hosts allowed for Razorpay are `checkout.razorpay.com` (script and frame), `api.razorpay.com` (frame and connect), `lumberjack.razorpay.com` (connect) and `cdn.razorpay.com` (images).

## 3. ZAP baseline (spider, AJAX spider and passive rules) on the app

| Run | Target | FAIL | WARN | PASS |
|---|---|---|---|---|
| Unauthenticated | `/sign-in?school=aarambh` | 0 | 9 | 58 |
| As the admin | `/admin?school=aarambh` | 0 | 8 | 59 |
| As the parent | `/parent?school=aarambh` | 0 | 8 | 59 |

### Triage of every alert

| Alert (ZAP id) | Risk | Verdict | Reason |
|---|---|---|---|
| CSP: style-src unsafe-inline (10055) | Medium | **Accepted risk** (owner to confirm) | sonner and Radix inject `<style>` at runtime, and a static S3 site can't send a per-request nonce. Scripts stay strict (no `unsafe-inline`, no `unsafe-eval`). An injection can't run script; CSS-only exfiltration needs an HTML sink, and the app has none (threat-model §7) |
| Sub Resource Integrity Attribute Missing (90003) | Medium | **False positive / accepted** | It flags the Google Fonts stylesheet `<link>`. Google serves different CSS per browser, so no fixed hash exists; the CSP limits styles to `fonts.googleapis.com` and fonts to `fonts.gstatic.com` |
| Cookie No HttpOnly Flag (10010) | Low | **False positive** | `sos_csrf` is readable on purpose: the app echoes it in `X-CSRF-Token` (double-submit CSRF). The session cookie is HttpOnly |
| Cross-Origin-Embedder-Policy missing (90004) | Low | **Accepted** | `require-corp` would block Google Fonts and Razorpay, which don't send CORP. The app needs no cross-origin isolation (no SharedArrayBuffer) |
| Cross-Origin-Opener-Policy "missing or invalid" (90004) | Low | **False positive** | It is set to `same-origin-allow-popups`, chosen on purpose so that Razorpay's bank popups keep their opener. ZAP flags anything other than `same-origin` |
| Cross-Origin-Resource-Policy missing (90004) | Low | **Accepted** (info) | Static app files are public by nature; the API sends `same-origin` |
| Private IP Disclosure (2) | Low | **False positive** | `192.168.1.20:9000` is the placeholder text in Settings → Integrations' "Tally server address" field |
| Timestamp Disclosure – Unix (10096) | Low | **False positive** | `1831565813` is the constant of the mulberry32 random generator in the bundle |
| Information Disclosure – Suspicious Comments (10027) | Info | **False positive** | Words such as "user", "select" and "todo" inside translated UI strings in the bundle; no comments ship |
| Information in Browser localStorage (120000) | Info | **Expected** | UI preferences and the remembered school label; no personal data or tokens (`asvs-l2.md` 8.2.2) |
| Modern Web Application (10109) | Info | **Expected** | It is a single-page app |
| Non-Storable / Storable but Non-Cacheable Content (10049) | Info | **Expected** | `index.html` is `no-cache` on purpose (new releases must load); hashed assets are cached for a year |

The rules that **passed** in every run include:

| ZAP id | Rule |
|---|---|
| 10020 | Anti-clickjacking header |
| 10021 | X-Content-Type-Options |
| 10035 | HSTS |
| 10038 | CSP header present |
| 10063 | Permissions Policy |
| 10011, 10054 | Cookie Secure flag; cookie SameSite (locally Secure isn't set, so 10011 is judged on the response) |
| 10031, 10043 | Reverse XSS |
| 10028 | Off-site redirect |
| 10202 | Anti-CSRF |
| 10003 | Vulnerable JS libraries (Retire.js) |
| 10110 | Dangerous JS functions |
| 10024, 10025 | Sensitive information in URL or Referrer |
| 10036, 10037 | Server leaks |
| 90022 | Application error disclosure |
| 10062 | PII disclosure |

## 4. ZAP API scan (active rules) on the API

ZAP took an OpenAPI description of every `GET /api/v1/*` route, generated from the app's own route table: 148 operations (paths), each with `school=aarambh` and search parameters on the list routes. It then ran its active rules against them (SQL injection, XSS, path traversal, SSRF, format strings, error disclosure and others). Writes were left out on purpose: an active scan of POST/PUT/DELETE would fuzz real records.

| Run | URLs | FAIL | WARN | PASS |
|---|---|---|---|---|
| As the admin, first run | 623 | 0 | **1** | 119 |
| As the admin, after the fix | 623 | 0 | 0 | 119 |
| As the parent | 623 | 0 | 0 | 119 |
| Unauthenticated | 623 | 0 | 1 | 118 |

### Triage

| Alert | Verdict | Action |
|---|---|---|
| **A Server Error response code was returned (100000):** `GET /api/v1/staff?q=%00` answered **500** | **Real (low): fixed** | Postgres text can't hold a NUL character. `validate()` now refuses a NUL anywhere in any input with 400 before the database sees it (commit "a NUL character in any input is a 400"; `app.test.ts`). The re-run is clean |
| Cookie No HttpOnly Flag (10010), unauthenticated, on 401 responses | **False positive** | The CSRF cookie, as above |

From the API log during the scans: **0 responses with status 500** after the fix. Authenticated requests got 200, 400 (validation), 403 (role or scope), 404 (not this school's or not found) and 429 (the new per-person limits on searches and reports, working).

## 5. What this run does not cover

- Writes (POST/PUT/PATCH/DELETE) under active scanning. The IDOR matrix, the route inventory and the module tests cover them instead, and the external test should cover them (`vapt-brief.md` §4).
- Platform console sign-in, which needs TOTP. The console's routes are behind `permission('platform')` and the separate cookie (`platform-console.test.ts`).
- TLS, CloudFront and the real `__Host-`/Secure cookies, which exist only on staging and production. The external test covers those.
- Razorpay's live checkout (§2).

To repeat the run:

1. Build the app and the API, and start both as in §1.
2. Generate the OpenAPI description from the route table (`routeRegistrations` → `paths`).
3. Run `zap-baseline.py -j` on the app and `zap-api-scan.py -f openapi` on the API, with `ZAP_AUTH_HEADER=Cookie` for the signed-in runs.
