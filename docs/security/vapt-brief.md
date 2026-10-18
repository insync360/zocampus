# VAPT brief: the external security test (Prompt 36)

This brief is for the firm the owner chooses to run an external vulnerability assessment and penetration test (VAPT) of Zocampus before the first schools go live. **Nobody has been contacted.** The owner chooses the firm, signs the engagement, creates the test accounts on staging, and fills in the placeholders marked `‹…›`.

Read with: `threat-model.md` (what we protect, from whom, and how), `asvs-l2.md` (our own OWASP ASVS L2 review and its open items), `zap-local.md` (our local DAST run and its triage).

## 1. What is being tested

Zocampus runs the day-to-day of Indian K-12 schools: attendance, homework, marks and report cards, fees and online payment, messages, HR and payroll. It holds personal data of children and their families. Each school is a tenant on its own subdomain. The single most important property is that **no school, family, section or person can read or change another's data**.

### In scope (staging only)

| Target | Address | Notes |
|---|---|---|
| The app (React SPA) | `https://‹school›.staging.zocampus.in` and `https://staging.zocampus.in` (or the staging CloudFront address until the domain is attached: `‹https://dxxxx.cloudfront.net›`) | Parent, staff and admin portals in one app; the installed Android app opens the same pages |
| The school API | `https://‹school›.staging.zocampus.in/api/v1/*` | About 330 routes; an OpenAPI-style list can be generated from the route table on request |
| The platform console and its API | `https://staging.zocampus.in/platform` and `/api/platform/*` | Platform team only (password + TOTP) |
| Public endpoints | `/api/health`, `/api/version`, `/api/status`, sign-in routes | |
| Webhook receivers | `/api/webhooks/payments/…`, `/api/webhooks/messaging/…` | Signature-checked. Test forgery and replay; do not flood them |
| File links | presigned S3 links issued by the API (`school-os-staging-files-…`) | Upload type and size checks, download disposition, link expiry |

Two staging schools are created for the test, so cross-tenant access can be tried in both directions: **School A** `‹subdomain-a›` and **School B** `‹subdomain-b›`.

### Out of scope

- **Production**, and every address that is not listed above. Any other `*.zocampus.in` subdomain belongs to a real school.
- AWS itself: the account, IAM, the console, and the CloudFront, ALB and RDS control planes. No credential attacks on AWS. A configuration review of the Terraform in `infra/` can be added as a separate item if the owner wants one.
- **Denial of service and load testing.** No floods and no resource exhaustion. Rate limits may be confirmed with a few requests past the limit, never sustained. Our own load test is Prompt 37.
- Social engineering of school staff, parents or the owner. Physical tests.
- Third parties: Razorpay, Google Fonts, Meta/WhatsApp, SMS providers, AWS SES. Test only how *our* code uses them (for example, webhook verification). **Never make a real payment.** Staging uses the simulated gateway or Razorpay test mode only.
- Messaging. Staging sends nothing real: its allow-list (`OUTBOUND_ALLOWLIST`) is empty unless the owner adds the firm's test numbers. Sign-in codes on staging are written to the server log (`AUTH_LOG_CODES`). The owner passes codes to the testers on request, or adds a tester phone to the allow-list for the test window.
- The demo school (`aarambh`) on staging, which other people use for training.

## 2. Test accounts (the owner creates them on staging before the window)

Create these through the product itself: invites from the console and the school's admin, and parent phones in each school's import. Use made-up people only. **Never real children's data.**

| # | School | Role | Sign-in | Notes |
|---|---|---|---|---|
| 1 | A | Admin (TOTP required at this school) | email + password + authenticator | |
| 2 | A | Accountant | email + password (+ TOTP) | |
| 3 | A | Principal | email + password | |
| 4 | A | Teacher, class teacher of section 1 | email + password | |
| 5 | A | Teacher of section 2 only | email + password | For cross-section tests |
| 6 | A | Front office | email + password | |
| 7 | A | Parent, family 1 (two children in different sections) | phone + one-time code | |
| 8 | A | Parent, family 2 | phone + one-time code | For cross-family tests |
| 9 | A + B | Parent with a child at both schools | phone + one-time code | The school picker |
| 10 | B | Admin | email + password | For cross-school tests |
| 11 | B | Parent | phone + one-time code | |
| 12 | Platform | Support (read-only console) | email + password + TOTP | Can ask for support access to a school |
| — | Platform | Owner | — | **Not given to the firm.** Owner-only operations (offboarding, lifecycle, billing) are tested through the support account's refusals and, if wanted, a supervised session with the owner |

Give each tester their credentials over a separate channel. Revoke every account at the end of the window (section 5).

## 3. Rules of engagement

- **Window:** ‹dates›, **outside school hours only**. That is 16:00–22:00 IST on weekdays, and any time on Sundays and school holidays. Never 07:30–10:00 IST on a school day, a fee due date or a results day, even on staging (it shares nothing with production, but training sessions use staging in the mornings).
- **Source IPs:** the firm declares them in advance: ‹IPs›.
- **Rate:** at most ‹10› requests per second from all testers together. Automated scanners must respect this.
- **Stop conditions:** stop and phone the technical contact at once on any of these:
  - a finding that exposes another tenant's data;
  - anything that looks like production data;
  - a service outage;
  - a real message or payment being sent.
- **Data handling:** take only what is needed to prove a finding (a screenshot or a redacted response). Don't download bulk exports beyond the first page. Keep all test data inside India, delete it within 30 days of the final report, and confirm the deletion in writing. The report and its evidence are confidential to the owner.
- **No persistence:** no backdoors, no changes left behind beyond normal test records. Leave the two test schools' data as found where practical.
- **Credentials:** never try the test accounts' passwords anywhere else.

## 4. What we expect to be tested (minimum)

1. **Tenant isolation.** Cross-school reads and writes through every id-bearing route, header (`X-School`, `Host`, `X-Forwarded-Host`), cookie and subdomain trick. Also cached responses and the service worker.
2. **Authorization inside a school.** Every role against every other role's functions (vertical); cross-family, cross-section and cross-person (horizontal); hidden fields (salaries, health notes, guardian phones); state rules (locked payroll, published results, closed years).
3. **Authentication.**
   - Account enumeration on every sign-in, invite and reset path.
   - OTP and password brute force and the lockouts, including race conditions.
   - TOTP replay; the session lifecycle (fixation, rotation, idle and absolute timeouts, sign-out, role removal).
   - The multi-school ticket hand-off; platform enrolment; support access (time-boxed, read-only, masked, revocable).
4. **CSRF and CORS** across sibling school subdomains (they are the same site).
5. **Injection.** SQL (Drizzle and raw SQL), CSV/formula injection in exports, XML in Tally exports, and header injection in file names.
6. **XSS and the CSP.** Stored XSS through any free-text field (circulars, messages, notes, names) as each viewer role; a CSP bypass.
7. **Files.** Type spoofing, polyglots, SVG/HTML upload, size limits, content-disposition, presigned link expiry and scope, path traversal in names.
8. **Payments.** Webhook forgery and replay, amount tampering, the client's "success" not trusted, refund and concession abuse.
9. **Business logic.** Gapless receipt numbers, the append-only ledger, the two-person erasure, consent gating of photographs and paid messages, the year rollover, privacy exports reachable only by their family or the school's leaders.
10. **Open redirects.** The sign-in hand-off, the payment return path, the installed app's remembered school address.
11. **Rate limits.** Exports, imports, estimates and searches: confirm they exist without flooding.
12. **Security headers and TLS.** On the app and the API.
13. **The Android app** (TWA): only what differs from the web app (Digital Asset Links, deep links).

## 5. What the report must contain

- An executive summary for a non-technical owner.
- For each finding:
  - title;
  - CVSS v3.1 or v4.0 vector and score, plus a business severity (critical, high, medium, low or info);
  - the affected URL, route or parameter, and role;
  - preconditions;
  - step-by-step reproduction with exact requests (curl or Burp) and redacted evidence;
  - impact in terms of children's, families' and staff data or money;
  - a recommended fix;
  - a reference (OWASP ASVS / WSTG / CWE).
- What was tested and found secure: coverage by area, so silence isn't read as untested.
- The tools used and their versions; the testers' names; the source IPs; the exact window.
- A **re-test letter** after fixes, stating each finding's status: fixed, partially fixed, or risk accepted by the owner.
- A deletion confirmation for test data (section 3).

## 6. How findings are tracked

1. The report is stored as `docs/security/vapt-report-‹date›.pdf`. A redacted copy goes in the repository; the full copy is kept with the owner.
2. Each finding becomes one fix prompt, using the fix template at the end of `School-OS-Backend-Build-Prompts.md` and named `VAPT-‹n›: ‹title›`. Each also becomes a card on the status board in **To do**, with the severity in its note.
3. The service levels below start when the report arrives.

   | Severity | Fixed and deployed to staging within | Before launch? |
   |---|---|---|
   | Critical | 48 hours | Must be fixed |
   | High | 7 days | Must be fixed |
   | Medium | 30 days | Fixed, or risk accepted by the owner in writing |
   | Low / info | Next release | |

4. Every fix comes with a regression test, for example an IDOR route in `idor-matrix.test.ts` or a header in `csp.test.ts`, then a code review. The firm re-tests it before the card moves to **Testing completed**.
5. Prompt 36 is complete only when every critical and high finding is fixed **and re-tested** by the firm, and the re-test letter is attached here.

## 7. Contacts (placeholders)

| Role | Name | Phone | Email |
|---|---|---|---|
| Owner (engagement, legal, stop decisions) | ‹name› | ‹phone› | ‹email› |
| Technical contact (on call during the window) | ‹name› | ‹phone› | ‹email› |
| Firm's lead tester | ‹name› | ‹phone› | ‹email› |
| Escalation if the technical contact can't be reached | ‹name› | ‹phone› | ‹email› |

## 8. How to pick a firm (a checklist for the owner)

- [ ] **CERT-In empanelment.** Indian buyers commonly ask for a CERT-In empanelled auditor, and schools or their boards may ask for its certificate. Whether it is *required* for us is for the owner or a lawyer to confirm. Verify a firm's status yourself on CERT-In's own list of empanelled organisations; don't rely on the firm's word.
- [ ] Web application and API testing is a core service: ask for sample (redacted) reports, and look for business-logic and authorization findings, not only scanner output.
- [ ] Testers with OSCP, OSWE, CREST or equivalent, named on the engagement.
- [ ] Multi-tenant SaaS experience, ideally with sensitive personal data such as children's or health data.
- [ ] Data handling: test data stays in India, deletion in writing, an NDA, professional indemnity insurance.
- [ ] A re-test is included in the price, with the time it covers stated.
- [ ] Clear rules of engagement and stop conditions are accepted in writing (section 3).
- [ ] A fixed-price quote for the scope above, with the number of tester-days stated. Compare at least two quotes.
- [ ] Availability in an evening and Sunday window before the pilot date.
- [ ] No conflict of interest (the firm doesn't sell us remediation products as a condition).

## 9. What the owner must do

1. Choose and sign the firm (section 8). Fill in the placeholders in sections 1, 3 and 7.
2. On staging, create schools A and B and the accounts in section 2. Set School A to require TOTP for admin and accountant.
3. Confirm the staging settings:
   - the simulated gateway or Razorpay test mode;
   - `OUTBOUND_ALLOWLIST` empty, or only the firm's test numbers;
   - `AUTH_LOG_CODES` decided (codes passed on request).
4. Approve the infrastructure items in `asvs-l2.md` §15 that should be in place before the test (the CSP header in particular), so the firm tests what will go live.
5. Agree the window with the firm. Tell the support team and any trainers using staging.
6. When the report arrives, store it as section 6 says, and have each finding turned into a fix prompt.
