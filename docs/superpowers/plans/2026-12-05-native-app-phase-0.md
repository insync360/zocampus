# Native app, Phase 0 (Foundation): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Lay the foundation for the ZoCampus native app, ending with a staging Android build on the owner's phone that
finds a school, signs in (parent OTP or staff password), lands on the right role's home, registers for push, and stays
signed in.

**Architecture:**
- Pure TypeScript moves into `shared/`, so web and app read the same code: translations, the translate function, and
  the API client core.
- The server gains app sessions. These are rows in the existing `sessions` table with `client = 'app'`, a 15-minute
  access token and rotating refresh tokens. They are served only on a dedicated `api.` host that takes `Authorization:
  Bearer` and `X-School`. The server also gains an FCM push transport next to Web Push.
- `apps/mobile` is a new Expo (React Native) workspace.

**Tech Stack:**
- App: Expo SDK (latest stable, development builds), Expo Router, TanStack Query 5, Zustand 5, expo-secure-store,
  expo-notifications, Jest + React Native Testing Library.
- Server: Hono, drizzle, Postgres 16, pg-boss.
- FCM HTTP v1 through `google-auth-library` (for the OAuth access token) and `fetch`.
- Infra: Terraform (`infra/modules/edge`).

**Spec:** `docs/superpowers/specs/2026-12-05-native-app-design.md`. Read the spec in full before starting any task.
Phases 1–3 get their own plans once this one has merged.

## Global Constraints

- **Package ids:** `in.zocampus.app` (production) and `in.zocampus.app.staging` (staging).
- **API hosts:** `https://api.zocampus.in` (production) and `https://api.staging.zocampus.in` (staging), fixed per build
  variant. There is no runtime switch.
- **App session roles:** `parent`, `teacher`, `principal`, `staff` only. An app session never carries `admin` or
  `accountant`.
- **App lifetimes:** parents idle 180 days / absolute 365 days; staff idle 30 days / absolute 90 days. Access token
  15 minutes. Refresh tokens are single use, and presenting a used one revokes the session.
- **`schools/lookup`:** lists only schools in `uat`, `handover` or `live`. It needs at least 3 characters of query,
  returns at most 10 results, and returns `name`, `town` and `subdomain` only. It is rate limited.
- **Push payload:** title, one line and the app path. Nothing more than web push carries today. Staging builds register
  with the staging Firebase project only.
- **`shared/`:** never imports React, React Native, the DOM, Node, `src/` or `server/`. No DOM or Node types are
  available there.
- **Repo rules:** CLAUDE.md "Backend phase" rules apply in full.
  - TDD for rules.
  - zod on every input.
  - `can()` on every endpoint.
  - A leak test for every new table or endpoint.
  - Migrations are forward-only and numbered by the main session at merge (write them as `00xx_<name>.sql`).
  - No `any`.
  - New packages need a stated reason and a pinned version.
- **Web must behave identically after lane 0a.** `npm run build`, `npm test` and the `/i18n` page stay green, with 0
  missing keys.
- **Not in Phase 0:** the owner provides the Firebase projects, the service-account keys and any Play Console release.
  No production `terraform apply` without the owner's OK.

## Review Focus

1. **A refresh race.** The app fires two refreshes at once with the same refresh token (two screens wake together).
   Expected: one succeeds; the other gets `401 refresh_reused` and the session is revoked, so the app signs out
   cleanly rather than looping. To avoid this, the app must serialise refreshes (Task D4 test
   `refreshes once for concurrent 401s`).
2. **The role is removed while the app is open.** A teacher's role is removed by the office, and the next request
   with a valid access token must fail with 401 (`stillEntitled` applies to app sessions). Task B3 test
   `app session stops when role is removed`.
3. **`X-School` doesn't match the token's school.** A token for school A is sent with `X-School: b`. Expected: 401,
   never data from B. Task B3 test `bearer with another school's X-School is refused` plus a leak-suite entry (B6).
4. **Cookies on the API host, bearer on a school host.** A browser cookie sent to `api.` is ignored (401), and a
   bearer header sent to `<school>.zocampus.in` is ignored. Task B3 tests `cookie ignored on api host` and
   `bearer ignored on school host`.
5. **The phone clock is wrong.** Every expiry is decided by the server's clock. The app never compares token
   expiry locally; it refreshes on 401 only. Task D4 test `does not read expiry from device clock`.

---

## Lanes and order

| Wave | Lanes, in parallel | Depends on |
|---|---|---|
| 1 | 0a (A1→A2→A3), 0b (B1→B6), 0c (C1→C3), 0e (E1), 0d (D1→D2) | — |
| 2 | 0d (D3→D5) | A1–A3 merged; B4 and B5 contracts (below) |
| 3 | D6 (staging build on the phone) | everything merged and deployed to staging |

- Worktrees: `../zocampus-wt/<task-id>` on branch `be/<lane>/<task-id>`.
- 0b and 0c each add a migration; the main session numbers them at merge (0b first).
- 0c touches `server/src/auth/push-recipients.ts`, which 0b doesn't. 0b touches `middleware.ts` and `sessions.ts`,
  which 0c doesn't.

---

## Lane 0a: Shared extraction

### Task A1: Move translations into `shared/locales`

**Files:**
- Move: `src/locales/{en,hi,kn}/*.ts`, `src/locales/types.ts`, `src/locales/index.ts` → `shared/locales/` (with
  `git mv`, so history is kept)
- Create: `src/locales/index.ts` (one line: `export * from '@shared/locales'`), `src/locales/types.ts` (one line:
  `export * from '@shared/locales/types'`)
- Create: `shared/__tests__/purity.test.ts`

**Interfaces:**
- Produces: `@shared/locales` exports `EN`, `LOCALES`, `Lang`, `Namespace` (unchanged names);
  `@shared/locales/types` exports `Entry`, `Plural`, `Dict`, `Translation`.

- [ ] **Step 1: Write the failing purity test.** `shared/__tests__/purity.test.ts`, test `shared never imports
  platform code`. It reads every `.ts` file under `shared/` (with `fs`, in the test only) and asserts that no import
  specifier matches `/^(react|react-native|react-dom|expo|@\/|\.\.\/(src|server)\/|node:)/`. Add the case
  `shared/locales exists`, which expects `fs.existsSync('shared/locales/en/common.ts')` to be true.
- [ ] **Step 2: Run it.** Command: `npx vitest run shared/__tests__/purity.test.ts`. Expected: FAIL on `shared/locales
  exists`.
- [ ] **Step 3: Move the files.** Fix relative imports inside the moved files and add the two re-export shims.
  Nothing else in `src/` changes. Every `@/locales` import keeps working through the shim.
- [ ] **Step 4: Verify.** Command: `npm run typecheck && npm test && npm run build`. Expected: all pass. Then run
  `npm run dev -- --port 5199` and open `/i18n?dev=1`, which should show 0 missing keys for hi and kn.
- [ ] **Step 5: Commit:** `git commit -m "Move translations into shared/locales (no behaviour change)"`.

### Task A2: Pure translate function in `shared/i18n`

**Files:**
- Create: `shared/i18n/translate.ts`, `shared/__tests__/translate.test.ts`
- Modify: `src/i18n/index.ts` (its lookup, plural and placeholder logic now calls `translate`)

**Interfaces:**
- Produces: `translate(lang: Lang, ns: Namespace, key: string, vars?: Record<string, string | number>): string`. It
  falls back to English when the hi or kn key is missing, picks a plural with `Intl.PluralRules` for `en-IN`,
  `hi-IN` and `kn-IN` from `vars.count`, fills `{name}`, and returns the key itself when even English is missing.
  Also `export type Vars`.

- [ ] **Step 1: Write the failing tests** in `shared/__tests__/translate.test.ts`:
  - `falls back to English for a missing Hindi key`: give a hi dict without the key and expect the English text.
  - `picks plural by count`: for `{one:'{count} day', other:'{count} days'}` with `count: 1` expect `'1 day'`; with
    `count: 3` expect `'3 days'`.
  - `fills placeholders`: `'Hi {name}'` with `{name:'Priya'}` gives `'Hi Priya'`.
  - `returns key when unknown`.

  Use the real `EN` and `LOCALES` for at least one case, e.g. `translate('kn', 'common', <an existing key>)` returns
  the Kannada string.
- [ ] **Step 2: Run** `npx vitest run shared/__tests__/translate.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement `translate`.** Move the logic from `src/i18n/index.ts`, then make `src/i18n` call it. The
  `useT` signature and behaviour stay unchanged.
- [ ] **Step 4: Verify.** Command: `npm run typecheck && npm test`. Expected: PASS. Spot-check one Hindi parent screen
  in the browser (Chrome, `/parent?dev=1`, language हिन्दी).
- [ ] **Step 5: Commit:** `git commit -m "shared/i18n translate(); web useT uses it"`.

### Task A3: API client core in `shared/api`

**Files:**
- Create: `shared/api/client.ts`, `shared/api/errors.ts`, `shared/__tests__/api-client.test.ts`
- Modify: `src/lib/api.ts` (it keeps every current export name, implemented by calling the shared core with a web
  adapter)

**Interfaces:**
- Produces (in `shared/api`):
  - `ApiError`, `ApiErrorCode`, `isRetryableWrite`, `newIdempotencyKey`, `Query` and `RequestOptions`, moved
    unchanged.
  - `ApiErrorCode` gains `'refresh_reused' | 'refresh_invalid' | 'desk_role_only' | 'app_update_required'`.
  - `interface FetchLike { (url: string, init: { method: string; headers: Record<string,string>; body?: string;
    credentials?: 'include' | 'omit'; signal?: unknown }): Promise<ResponseLike> }`, with `ResponseLike` declared
    locally (status, headers.get, json(), text()), because `shared/` has no DOM types.
  - `interface AuthAdapter { headers(method: string): Record<string,string> | Promise<Record<string,string>>;
    credentials: 'include' | 'omit'; onUnauthorized?(): Promise<boolean> }`. `onUnauthorized` returns true when it
    refreshed and the request should be retried once.
  - `createApiCore(opts: { baseUrl: string; fetch: FetchLike; auth: AuthAdapter; newKey?: () => string; year?: () =>
    string | null }): { get, post, put, patch, delete }`, with the same method signatures as today's `ApiClient`.
- Web adapter (in `src/lib/api.ts`): adds the `x-csrf-token` header on writes, `x-school` from `rememberedSchool()`,
  and `credentials: 'include'`.

- [ ] **Step 1: Write failing tests** in `shared/__tests__/api-client.test.ts`, using a fake `FetchLike`:
  - `adds Idempotency-Key on writes only`.
  - `sends adapter headers`: an adapter returning `{authorization:'Bearer t'}` makes the header appear.
  - `retries once after onUnauthorized returns true`: the first call gets 401 and the second 200, so the result is
    returned and fetch was called twice.
  - `does not retry when onUnauthorized returns false`: throws `ApiError` with status 401.
  - `keeps the same idempotency key on the retry`.
  - `throws typed ApiError with code and requestId`.
- [ ] **Step 2: Run** `npx vitest run shared/__tests__/api-client.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `createApiCore`.** Move the body of `createApiClient`, replacing CSRF and school handling
  with `auth.headers()`. Rewrite `src/lib/api.ts` as a thin web adapter that keeps `createApiClient`, `api`,
  `readCsrfCookie`, `rememberSchoolParam`, `rememberedSchool`, `setSelectedYear`, `selectedYear` and
  `setApiErrorListener` exported. Existing `src/lib/__tests__` must pass unchanged.
- [ ] **Step 4: Verify.** Command: `npm run typecheck && npm test && npm run build`. Expected: PASS. In the browser,
  sign in as the staging parent through local dev and pay a test fee via the simulated gateway (one write with CSRF
  succeeds).
- [ ] **Step 5: Commit:** `git commit -m "shared/api core with auth adapters; web client unchanged"`.

---

## Lane 0b: Server app auth

### Task B1: Migration and rules for app sessions

**Files:**
- Create: `server/db/migrations/00xx_app_sessions.sql`, `shared/app-auth.ts`, `shared/__tests__/app-auth.test.ts`
- Modify: `server/src/db/auth-schema.ts` (`sessions` columns, new `appRefreshTokens` table)

**Interfaces:**
- Produces (in `shared/app-auth.ts`):
  - `APP_ROLES = ['parent','teacher','principal','staff'] as const`
  - `type AppRole`
  - `appRolesOf(held: readonly SchoolRole[]): AppRole[]`, in `ROLE_PRIORITY` order restricted to `APP_ROLES`
  - `appLandingRole(held): AppRole | null`, null when only admin or accountant is held
  - `APP_ACCESS_TTL_SECONDS = 900`
  - `APP_LIFETIMES = { parent: {idleSeconds: 180*DAY, absoluteSeconds: 365*DAY}, staff: {idleSeconds: 30*DAY,
    absoluteSeconds: 90*DAY} }`
- Produces (in SQL):
  - `sessions.client text NOT NULL DEFAULT 'web' CHECK (client IN ('web','app'))`
  - `sessions.access_expires_at timestamptz NULL` (null for web)
  - `sessions.device_id text NULL`
  - Table `app_refresh_tokens(id uuid pk, session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE, used_at timestamptz NULL, created_at timestamptz NOT NULL)`, with an index on
    `(session_id)`.
  - Same grants and ownership as `sessions` (it's an identity table read only by `server/src/auth`; follow how
    `sessions` is set up in earlier migrations, including any `auth-boundary.test.ts` allow-list).

- [ ] **Step 1: Write failing tests** in `shared/__tests__/app-auth.test.ts`:
  - `appRolesOf(['admin','teacher'])` equals `['teacher']`.
  - `appLandingRole(['admin','accountant'])` is `null`.
  - `appLandingRole(['parent'])` is `'parent'`.
  - `appLandingRole(['admin','principal','teacher'])` is `'principal'`.
  - `APP_LIFETIMES.staff.absoluteSeconds === 90*86400`.
- [ ] **Step 2: Run** `npx vitest run shared/__tests__/app-auth.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `shared/app-auth.ts` and write the migration** (it must be expand-only: the old release
  keeps working with defaults). Update the drizzle schema.
- [ ] **Step 4: Verify.** Command: `npm run db:reset && npm run db:up && npm run db:migrate && npm run
  db:migrate:test && npm test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "App session columns, refresh token table, app role rules"`.

### Task B2: Issuing, refreshing and revoking app sessions

**Files:**
- Create: `server/src/auth/app-sessions.ts`, `server/src/__tests__/integration/app-sessions.test.ts`
- Modify: `server/src/auth/sessions.ts` (`findSession` also rejects when `access_expires_at` is set and passed;
  `revokeUserSessions` already covers app rows because they live in `sessions`)

**Interfaces:**
- Produces:
  - `issueAppSession(db, { userId, schoolId, method, activeRole: AppRole, deviceId: string, now }): Promise<{
    accessToken: string; refreshToken: string; accessExpiresAt: Date; session: SessionRow }>`. The session row has
    `client='app'`, `token_hash = hash(access)`, `remember=true`, `device='phone'`, and lifetimes from
    `APP_LIFETIMES` (parent for `method==='otp'`, else staff).
  - `refreshAppSession(db, refreshToken: string, now): Promise<{ accessToken; refreshToken; accessExpiresAt } |
    { error: 'refresh_invalid' | 'refresh_reused' }>`. It works in one transaction with `SELECT … FOR UPDATE` on the
    refresh row:
    - an unknown token gives `refresh_invalid`;
    - a `used_at` that is already set revokes the session and gives `refresh_reused`;
    - a revoked or expired session (idle or absolute) gives `refresh_invalid`;
    - otherwise it marks the token used, inserts the new one, replaces `sessions.token_hash`, and slides
      `idle_expires_at` (never past `expires_at`).
  - `revokeAppSession(db, sessionId, now)`, which is the same as `revokeSession`.

- [ ] **Step 1: Write failing integration tests:**
  - `issues app session with 15-minute access`: `accessExpiresAt - now` is 900 s, and `client` is `'app'`.
  - `refresh rotates tokens`: the old access token no longer finds a session, and the new one does.
  - `reused refresh token revokes the session`: refresh with token R1 (ok), then R1 again gives `refresh_reused`,
    and R2 then gives `refresh_invalid`.
  - `concurrent refresh: exactly one wins`: `Promise.all` of two refreshes with the same token gives one success
    and one `refresh_reused`.
  - `refresh after absolute end is refused`: clock at `created + 90 days + 1 s` for staff gives `refresh_invalid`.
  - `access token expires after 15 minutes`: `findSession` at `+901 s` is undefined.
  - `revokeUserSessions revokes app sessions too`.
- [ ] **Step 2: Run** `npx vitest run server/src/__tests__/integration/app-sessions.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Tokens come from the existing `newToken`/`hashToken` in `server/src/auth/crypto.ts`, and
  time from the injected clock.
- [ ] **Step 4: Run the same command.** Expected: PASS. Then `npm test`, which must be all green.
- [ ] **Step 5: Commit:** `git commit -m "App sessions: issue, rotate, reuse detection"`.

### Task B3: API host and bearer authentication

**Files:**
- Modify:
  - `server/src/auth/config.ts`: new `apiHost: string | undefined` from env `APP_API_HOST`, validated as a
    hostname. Add it to `.env.example`.
  - `server/src/auth/middleware.ts`: `authenticate()` and `csrfProtection()`.
  - `server/src/auth/school-context.ts`: `requestedSubdomain` accepts `X-School` when the request is on `apiHost`.
- Test: `server/src/__tests__/integration/app-bearer.test.ts`

**Interfaces:**
- Produces:
  - `isApiHostRequest(c): boolean`, which compares `viewerHost(c)` with `config.auth.apiHost`.
  - On the API host:
    - cookies are never read;
    - `Authorization: Bearer <access>` is looked up with `findSession`, which must return `client === 'app'`;
    - the school comes from `X-School` (it must equal the session's school and be in `SIGN_IN_STATES`);
    - `stillEntitled` runs;
    - CSRF is skipped.
  - Off the API host, bearer headers are ignored. `bindSession` is unchanged.
  - `permission()` keeps its current 401 code for a missing or expired session. The app treats any 401 as "try
    refresh once".

- [ ] **Step 1: Write failing tests.** Use the app's test harness with `TRUST_FORWARDED_HOST` and a forwarded host,
  following how existing host tests set it.
  - `bearer works on api host`: `GET /api/v1/auth/me` with bearer and `X-School: <a>` returns 200 with the person.
  - `bearer with another school's X-School is refused` (401).
  - `cookie ignored on api host` (401).
  - `bearer ignored on school host` (401).
  - `writes on api host need no CSRF`: a POST with bearer and an Idempotency-Key, without `x-csrf-token`, returns 2xx.
  - `app session stops when role is removed`: delete the teacher role, then the next request returns 401.
  - `web session token as bearer is refused`: a token from a `client='web'` row returns 401.
- [ ] **Step 2: Run** `npx vitest run server/src/__tests__/integration/app-bearer.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** Command: `npm test`. Expected: all PASS, including the existing auth and host tests.
- [ ] **Step 5: Commit:** `git commit -m "Bearer auth on the API host with X-School"`.

### Task B4: App sign-in, refresh and sign-out routes

**Files:**
- Create: `server/src/routes/auth-app.ts`, `server/src/__tests__/integration/auth-app.test.ts`
- Modify:
  - `server/src/auth/parent.ts` and `server/src/auth/staff.ts`: extract the step that turns a verified person into a
    session into a function parameter, so the web path sets a cookie and the app path calls `issueAppSession`. Web
    behaviour is unchanged.
  - The route registration in `server/src/app.ts`.
  - `server/src/auth/limits.ts`: also key the sign-in and OTP limits on `X-Device-Id` when present.

**Interfaces (the contract lane 0d builds against).** All routes are under `/api/v1/auth/app`, on the API host only.
Every route takes the header `X-Device-Id` (a UUID the app generates once; zod `uuid`), and every route except
`refresh` and `sign-out` takes `X-School`.

| Route | Body | Answer |
|---|---|---|
| `POST /otp/request` | `{ phone }` | `202 {status:'sent'}` |
| `POST /otp/verify` | `{ phone, code }` | `200 AppTokens` |
| `POST /password/sign-in` | `{ identifier, password }` | `200 AppTokens` |
| `POST /refresh` | `{ refreshToken }` | `200 AppTokens`, or `401 {code:'refresh_invalid' \| 'refresh_reused'}` |
| `POST /sign-out` (bearer) | — | `204`; revokes the session and deletes its `push_devices` rows (lane 0c's table; until it lands, a no-op hook) |

- `/otp/verify`:
  - The school is the one in `X-School`.
  - A phone not known at that school gets `invalid_code`, the same as the web (no school enumeration).
  - `403 {code:'desk_role_only'}` if no app role is held.
- `/password/sign-in`:
  - The school is the one in `X-School`.
  - Staff only; `desk_role_only` if the person holds only admin or accountant.
  - Never asks for TOTP, because the session can't carry a TOTP role.
- `AppTokens = { accessToken, refreshToken, accessExpiresAt: ISO string, role: AppRole, roles: AppRole[] }`. The
  zod schema lives in `shared/app-auth.ts`, so the app parses the same shape.

- [ ] **Step 1: Write failing integration tests:**
  - `parent OTP sign-in returns AppTokens with role parent`, using the dev outbox code like existing OTP tests.
  - `teacher+admin gets role teacher and cannot call an admin endpoint`: a `POST` to an admin-only route returns 403.
  - `admin-only person gets 403 desk_role_only`.
  - `school with TOTP required still signs a teacher+accountant into the app without TOTP, and the session cannot
    reach accountant routes`.
  - `refresh returns new tokens`.
  - `sign-out revokes`: the old access token then gets 401.
  - `OTP limit is per device as well as per IP`: 2 devices on 1 IP each get their own allowance, up to the IP
    ceiling in `limits.ts`.
  - `routes refuse off the api host` (404 or 401).
- [ ] **Step 2: Run** `npx vitest run server/src/__tests__/integration/auth-app.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Audit `sign_in` events the way the web routes do, with `client:'app'` in the details.
- [ ] **Step 4: Verify.** Command: `npm test`. Expected: PASS, and the existing web auth tests are unchanged and
  green.
- [ ] **Step 5: Commit:** `git commit -m "App sign-in, refresh and sign-out routes"`.

### Task B5: School lookup and app config

**Files:**
- Create: `server/src/routes/app-public.ts`, `server/src/__tests__/integration/app-public.test.ts`
- Modify: `server/src/config.ts` (new `APP_MIN_VERSION_CODE`, integer, default `1`), `.env.example`

**Interfaces:**
- `GET /api/v1/schools/lookup?q=`, on the API host, public:
  - zod: `q` is 3–60 characters, trimmed.
  - Matches name prefix or word, or the subdomain prefix, case-insensitive, with lifecycle state in `('uat',
    'handover','live')`.
  - Answers `200 { schools: {name, town, subdomain}[] }` (max 10, ordered by name).
  - Rate limited with the existing limiter (30 per IP per minute; name the bucket `school_lookup`).
- `GET /api/v1/app/config`, public, answers `200 { minVersionCode: number }`.
- Both zod response schemas live in `shared/app-auth.ts` (`SchoolLookupResult`, `AppConfig`).

- [ ] **Step 1: Write failing tests:**
  - `lookup finds live school by name prefix`.
  - `lookup finds by subdomain`.
  - `lookup hides draft, setup, suspended and offboarded schools`: seed one school in each state and assert that
    none is returned.
  - `lookup needs 3 characters` (400).
  - `lookup returns at most 10`.
  - `lookup returns only name, town, subdomain`: the keys of each item are exactly those.
  - `lookup is rate limited` (429 after the limit).
  - `app config returns minVersionCode`.
- [ ] **Step 2: Run** `npx vitest run server/src/__tests__/integration/app-public.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Find out where `town` lives on `schools` (`settings` or profile); if there is none, return
  the city from the school profile, else `null`.
- [ ] **Step 4: Verify** with `npm test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "School lookup and app config endpoints"`.

### Task B6: Leak and permission coverage

**Files:**
- Modify: `server/src/__tests__/integration/leak/leak-checks.ts` and `leak.test.ts`
- Create: `server/src/__tests__/integration/leak/app-fixture.ts`

- [ ] **Step 1: Add leak checks.**
  - `app token for school A cannot read school B via X-School: b`, for every `GET` already in the leak suite's route
    list, replayed with bearer + `X-School` instead of cookies.
  - `app token cannot write school B`, using the mutation suite in the same way.
- [ ] **Step 2: Run** `npx vitest run server/src/__tests__/integration/leak`. Expected: PASS. If anything fails, the
  bug is in B3, so fix it there.
- [ ] **Step 3: Commit:** `git commit -m "Leak suite covers app bearer sessions"`.

Before the lane merges, run the review (CLAUDE.md, Definition of done) on the whole `be/auth/0b` diff, with the
security focus on token handling.

---

## Lane 0c: Server push to app devices

### Task C1: `push_devices` table and registration routes

**Files:**
- Create: `server/db/migrations/00xx_push_devices.sql`, `server/src/routes/push-devices.ts`,
  `server/src/__tests__/integration/push-devices.test.ts`
- Modify: `server/src/db/notifications-schema.ts`, `server/src/app.ts` (route registration),
  `server/src/__tests__/integration/leak/notifications-fixture.ts`

**Interfaces:**
- The SQL table `push_devices(id uuid pk, school_id uuid NOT NULL, user_id uuid NOT NULL, session_id uuid NOT NULL,
  fcm_token text NOT NULL, platform text NOT NULL CHECK (platform IN ('android','ios')), variant text NOT NULL CHECK
  (variant IN ('staging','production')), created_at, updated_at)`.
  - `UNIQUE (fcm_token)`.
  - RLS on `school_id` like `push_subscriptions`, with an index on `(school_id, user_id)`.
- `PUT /api/v1/push/devices`:
  - Signed in. Body `{ fcmToken: string(1..4096), platform, variant }`.
  - Upserts by `fcm_token`, rebinding it to the current session.
  - Returns 204.
  - `can()` action: the same one `push_subscriptions` registration uses.
- `DELETE /api/v1/push/devices`, body `{ fcmToken }`, deletes only the caller's own row and returns 204.
- `variant` must equal this server's environment (`staging` or `production`, from config); otherwise it returns
  `400 bad_request`.

- [ ] **Step 1: Write failing tests:**
  - `registers a device`.
  - `re-registering the same token moves it to the new session`.
  - `cannot delete another person's device`.
  - `staging server refuses variant production`.
  - A leak entry: `school B cannot see or delete school A's device`.
- [ ] **Step 2: Run** `npx vitest run server/src/__tests__/integration/push-devices.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** with `npm test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "push_devices table and registration"`.

### Task C2: FCM transport

**Files:**
- Create: `server/src/messaging/fcm.ts`, `server/src/__tests__/fcm.test.ts`
- Modify:
  - `server/src/messaging/push-config.ts`: `PUSH_DELIVERY` enum becomes `'webpush' | 'fcm' | 'log'`; new
    `FCM_PROJECT_ID` and `FCM_SERVICE_ACCOUNT_JSON` (SecureString, JSON validated to have `client_email` and
    `private_key`). `pushConfigProblems` requires both keys when `fcm` is on.
  - `server/src/messaging/transports.ts`: add `fcm?: { token: string }` to `Transmission`.
  - `server/src/messaging/index.ts`: route the `push` channel to `FcmTransport` when `message.fcm` is set, otherwise
    to `WebPushTransport`. Tests never build a live transport.
  - `server/package.json`: add `google-auth-library` (pinned; reason: signing the FCM OAuth token; no Firebase Admin
    SDK, to keep the dependency small).

**Interfaces:**
- Produces: `class FcmTransport implements Transport`, with `constructor(send: FcmSend)` and `type FcmSend = (token:
  string, payload: { title: string; body: string; link: string; tag: string }) => Promise<{ name: string }>`.
  - Error mapping: FCM `UNREGISTERED` or 404 throws `DeliveryGoneError`; 400 `INVALID_ARGUMENT` throws
    `DeliveryRefusedError`; 429 and 5xx throw a plain error, which is retried.
  - The live sender is `makeFcmSend(projectId, serviceAccount)`. It posts to
    `https://fcm.googleapis.com/v1/projects/{projectId}/messages:send` with `android.priority: 'high'`, a
    `notification {title, body}` and `data {link, tag}`.

- [ ] **Step 1: Write failing tests** with a fake `FcmSend`:
  - `maps UNREGISTERED to DeliveryGoneError`.
  - `maps 400 to DeliveryRefusedError`.
  - `passes title, body, link and tag only`: assert the payload's keys.
  - `config requires project id and key when PUSH_DELIVERY=fcm`.
  - `test env never builds a live FCM transport`.
- [ ] **Step 2: Run** `npx vitest run server/src/__tests__/fcm.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** with `npm test`. Expected: PASS, and `messaging-boundary.test.ts` is still green.
- [ ] **Step 5: Commit:** `git commit -m "FCM push transport"`.

### Task C3: Fan-out to app devices

**Files:**
- Modify:
  - `server/src/auth/push-recipients.ts`: `liveDevicesOf` also returns `push_devices` rows whose session is live,
    with the same live-session conditions. `LiveDevice` becomes a union `{kind:'webpush', endpoint, p256dh, auth, …}
    | {kind:'fcm', fcmToken, …}`.
  - `server/src/notifications/push.ts`: builds `push` or `fcm` on the `Transmission` by kind, and deletes gone rows
    from the matching table.
- Test: extend `server/src/__tests__/integration/notifications*.test.ts` (whichever covers `pushNotifications`)

- [ ] **Step 1: Write failing tests:**
  - `a person with a web subscription and an app device gets both`.
  - `app device whose session is revoked gets nothing`.
  - `gone FCM token deletes the push_devices row`.
  - `UAT whitelist still applies to app devices`: a non-whitelisted phone in a UAT school gets no push.
- [ ] **Step 2: Run the test file.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** with `npm test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "Notifications fan out to app devices"`.

---

## Lane 0e: API hosts (Terraform)

### Task E1: `api.` host for staging and production

**Files:**
- Modify:
  - `infra/modules/edge/*`: a new alias in the certificate's SANs, a DNS record, and a CloudFront behaviour (or a
    separate distribution) that sends all of `api.<domain>/*` to the ALB origin with caching disabled. All headers
    are forwarded, including `Authorization`, `X-School` and `X-Device-Id`, and the existing viewer-host function
    sets `X-Forwarded-Host`.
  - `infra/modules/compute` or `params`: env `APP_API_HOST=api.<domain>` on the app servers.
  - `infra/envs/{staging,production}/*.tfvars`, as needed.

- [ ] **Step 1: Run** `terraform -chdir=infra/envs/staging plan` before the change and save it.
- [ ] **Step 2: Implement**, then run `terraform -chdir=infra/envs/staging validate && terraform
  -chdir=infra/envs/staging plan`. Expected: only additions (certificate SAN, record, behaviour, env), and no
  replacement of the distribution, ALB or instances. Do the same for production: plan only.
- [ ] **Step 3: Apply to staging** inside the deploy window, as the main session. Then run
  `curl -s https://api.staging.zocampus.in/api/health`. Expected: `ok` with the current release.
- [ ] **Step 4: Commit:** `git commit -m "api. host for the native app"`. Production apply waits for the owner's OK.

---

## Lane 0d: App skeleton

### Task D1: Expo workspace with build variants

**Files:**
- Create:
  - `apps/mobile/package.json` (name `@school-os/mobile`)
  - `apps/mobile/app.config.ts`
  - `apps/mobile/tsconfig.json`, with `paths` `@shared/*` → `../../shared/*`
  - `apps/mobile/babel.config.js` and `apps/mobile/metro.config.js`: watchFolders includes `../../shared`, and
    resolves `@shared`
  - `apps/mobile/jest.config.js`
  - `apps/mobile/src/config.ts`
  - `apps/mobile/eas.json`
  - `apps/mobile/app/_layout.tsx`
  - `apps/mobile/__tests__/config.test.ts`
- Modify: root `package.json` (add `apps/mobile` to `workspaces`; scripts `mobile:start`, `mobile:test`,
  `mobile:typecheck`), `.gitignore` (`apps/mobile/android`, `apps/mobile/ios`, `.expo`)

**Interfaces:**
- Produces:
  - `APP_VARIANT` env, `'staging' | 'production'`; `app.config.ts` sets `android.package` from it (see Global
    Constraints), `name` ("ZoCampus" or "ZoCampus Staging"), the icon (staging gets a badge) and
    `extra.apiBase`.
  - `src/config.ts` exports `config: { variant; apiBase: string; versionCode: number }`, read from
    `expo-constants`.
  - The production variant has `android.versionCode` ≥ 2.

- [ ] **Step 1: Write the failing test.** `config.test.ts`: `staging variant points at api.staging` (with
  `APP_VARIANT=staging`, the evaluated `app.config.ts` gives `extra.apiBase === 'https://api.staging.zocampus.in'`
  and package `in.zocampus.app.staging`); and `production variant keeps the store package and versionCode >= 2`.
- [ ] **Step 2: Run** `npm run mobile:test`. Expected: FAIL.
- [ ] **Step 3: Scaffold.** Use `npx create-expo-app@latest` with the default TypeScript template into a temp folder
  and copy in only what's needed, pinning versions. Write the config, then add a `shared/`-import smoke check: the
  root layout imports `formatINR` from `@shared/format` and renders it.
- [ ] **Step 4: Verify.** Command: `npm run mobile:test && npm run mobile:typecheck`, then `npx expo prebuild
  --platform android --clean` and `cd apps/mobile/android && ./gradlew assembleDebug` (or `npx expo run:android`
  on an emulator). Expected: tests pass, and the debug APK builds and shows `₹6,20,000`.
- [ ] **Step 5: Commit:** `git commit -m "apps/mobile Expo workspace with staging and production variants"`.

### Task D2: Theme and component kit

**Files:**
- Create: `apps/mobile/src/theme.ts`, `apps/mobile/src/ui/{Button,Card,ListRow,Sheet,Tabs,EmptyState,Toast,Screen,Text}.tsx`, `apps/mobile/src/ui/index.ts`, `apps/mobile/__tests__/ui.test.tsx`, `apps/mobile/app/(dev)/kit.tsx` (a dev-only kit page, the app's `/styleguide`)

**Interfaces:**
- Produces:
  - `theme` holds the CLAUDE.md design tokens:
    - Neutrals: ink `#14213D`, ink2 `#3D4663`, ink3 `#6B7390`, paper `#FFFFFF`, paper2 `#F4F6FB`, line `#E3E7F0`,
      brand `#4338CA`.
    - Status: good `#16A34A`, warn `#D97706`, bad `#DC2626`.
    - Role accents: principal `#4338CA`, teacher/staff `#0F766E`, parent `#BE123C`.
    - Module colours and tints: the table in CLAUDE.md.
    - Radii: control 8, card 12, panel 16. Control height 48 (phone).
    - Font: Plus Jakarta Sans, falling back to Noto Sans + Noto Sans Devanagari/Kannada, loaded with `expo-font`.
  - `useAccent(role: AppRole)` returns the accent colour.
  - `Button({ label, onPress, tone?: 'primary'|'secondary'|'destructive', loading?, disabled? })`, where primary uses
    the role accent. Every component has an `accessibilityRole` and label.

- [ ] **Step 1: Write failing tests:**
  - `Button primary uses role accent`: with the teacher role the background is `#0F766E`.
  - `Button shows spinner and is disabled while loading`.
  - `EmptyState renders its action`.
  - `Text scales with system font size` (`allowFontScaling` isn't turned off).
- [ ] **Step 2: Run** `npm run mobile:test`. Expected: FAIL.
- [ ] **Step 3: Implement** the theme and components. Styling is plain StyleSheet or NativeWind, the builder's call,
  but it must be the same throughout.
- [ ] **Step 4: Verify** with `npm run mobile:test`. Expected: PASS. Then screenshot the kit page on the emulator.
- [ ] **Step 5: Commit:** `git commit -m "Mobile theme and component kit"`.

### Task D3: App i18n

**Files:**
- Create: `apps/mobile/src/i18n.ts`, `apps/mobile/src/store/prefs.ts`, `apps/mobile/__tests__/i18n.test.tsx`

**Interfaces:**
- Consumes: `translate` from `@shared/i18n/translate`, and `Lang`/`Namespace` from `@shared/locales`.
- Produces:
  - `usePrefs` (Zustand, persisted with AsyncStorage) holding `{ language: Lang; school: { subdomain: string; name:
    string } | null; deviceId: string }`. `deviceId` is created once with `expo-crypto` `randomUUID`.
  - `useT(ns: Namespace): (key, vars?) => string`.

- [ ] **Step 1: Write failing tests:**
  - `useT renders Kannada after language switch`.
  - `deviceId is stable across reloads` (rehydrate the store twice and compare).
- [ ] **Step 2: Run** `npm run mobile:test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "Mobile i18n and preferences"`.

### Task D4: API client with secure tokens and refresh

**Files:**
- Create: `apps/mobile/src/api/client.ts`, `apps/mobile/src/api/tokens.ts`, `apps/mobile/src/api/queryClient.ts`,
  `apps/mobile/__tests__/api.test.ts`

**Interfaces:**
- Consumes: `createApiCore` and `AuthAdapter` (A3), plus `AppTokens` and the B4 routes.
- Produces:
  - `tokens.ts`: `saveTokens(t: AppTokens)`, `readTokens(): Promise<{access, refresh} | null>`, `clearTokens()`.
    Tokens are kept in `expo-secure-store` and nowhere else; role and roles go in prefs.
  - `client.ts`: `api` is built with an adapter. Its `headers()` returns `authorization: Bearer <access>`,
    `x-school`, `x-device-id`, plus `x-app-version: <versionCode>`. `onUnauthorized()` runs **one in-flight
    refresh** shared by all callers: on success it saves the tokens and returns true; on `refresh_invalid` or
    `refresh_reused` it clears the tokens, resets to sign-in and returns false.
  - `queryClient.ts`: a TanStack Query client persisted to AsyncStorage (`@tanstack/query-async-storage-persister`)
    with `maxAge` 7 days and the `buster` set to the versionCode.

- [ ] **Step 1: Write failing tests** with a fake fetch:
  - `refreshes once for concurrent 401s`: 3 parallel GETs that all get 401 make one refresh call, and all 3 are
    retried and succeed.
  - `reused refresh signs out`: tokens are cleared and the sign-out listener is called once.
  - `does not read expiry from device clock`: with the device clock mocked 1 year ahead, no refresh happens until a
    401.
  - `tokens never stored in AsyncStorage`: assert that the AsyncStorage mock never receives a value containing the
    access or refresh token.
- [ ] **Step 2: Run** `npm run mobile:test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "Mobile API client with secure tokens and single-flight refresh"`.

### Task D5: Find school, sign in, role routing, push registration

**Files:**
- Create:
  - `apps/mobile/app/(auth)/school.tsx`, `apps/mobile/app/(auth)/sign-in.tsx`, `apps/mobile/app/(auth)/otp.tsx`
  - `apps/mobile/app/(auth)/desk-only.tsx`
  - `apps/mobile/app/(parent)/index.tsx`, `apps/mobile/app/(staff)/index.tsx`: placeholders showing the person's
    name from `/v1/auth/me` and "Coming soon"
  - `apps/mobile/app/update-required.tsx`
  - `apps/mobile/src/push.ts`
  - `apps/mobile/__tests__/auth-flow.test.tsx`
- Add the translation keys to `shared/locales/{en,hi,kn}/auth.ts`, as a new `app.*` group, in all three languages
  together.

**Interfaces:**
- Consumes: `GET /v1/schools/lookup`, the B4 routes, `GET /v1/app/config`, `PUT`/`DELETE /v1/push/devices`, and
  `appLandingRole`.
- Behaviour:
  - **Launch order:**
    1. Fetch `/app/config`. If `minVersionCode > config.versionCode`, show `update-required` with a Play Store link.
    2. With no school, go to `school`.
    3. With no tokens, go to `sign-in`.
    4. Otherwise go to the role's home: parent → `(parent)`; teacher, principal or staff → `(staff)`. For Phase 0,
       staff home also shows "Use the website for now" with the school's address, as in spec Phase 1.
  - **School finder:** search after 3 characters, debounced 300 ms; shows name and town; tapping saves the school.
  - **Sign-in:** "I'm a parent" leads to phone, then the OTP screen (6 digits, resend after 30 s using
    `OTP_RESEND_SECONDS`). "I'm school staff" leads to identifier and password.
  - `desk_role_only` shows `desk-only` with the school's web address `https://<subdomain>.zocampus.in`.
  - After sign-in, `push.ts` asks for notification permission once. If granted, it gets the FCM device token
    (`getDevicePushTokenAsync`) and calls `PUT /v1/push/devices` with `{fcmToken, platform:'android',
    variant:config.variant}`.
  - **Sign out:** call `DELETE /v1/push/devices`, then `POST /auth/app/sign-out`, then `clearTokens`. The school is
    kept.

- [ ] **Step 1: Write failing tests** with React Native Testing Library and a fake API:
  - `parent OTP flow lands on parent home`.
  - `admin-only lands on desk-only screen with school web address`.
  - `old version shows update required`.
  - `school search waits for 3 characters`.
  - `push registers after sign-in when permission granted`.
  - `sign out unregisters device and keeps school`.
- [ ] **Step 2: Run** `npm run mobile:test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** Command: `npm run mobile:test && npm run mobile:typecheck && npm test`. The last one is the
  root tests, which now include the hi/kn keys. Expected: PASS. Then run `/i18n` on the web: 0 missing keys.
- [ ] **Step 5: Commit:** `git commit -m "Mobile school finder, sign-in, role routing, push registration"`.

### Task D6: Staging build on the owner's phone

Prerequisites:
- Lanes 0a–0e are merged and deployed to staging.
- `api.staging.zocampus.in` is live.
- The owner has created the staging Firebase project and put its key in Parameter Store as `FCM_SERVICE_ACCOUNT_JSON`
  (SecureString), with `PUSH_DELIVERY=fcm` on staging.
- `google-services.json` for the staging app is in `apps/mobile/` (git-ignored; it isn't a secret, but it is
  per-environment).

- [ ] **Step 1: Build the staging APK.** Use EAS (`eas build -p android --profile staging`) or locally (`APP_VARIANT=
  staging npx expo prebuild -p android --clean && ./gradlew assembleRelease` with the upload key from the owner's
  keystore, which never enters the repo).
- [ ] **Step 2: Run the checks on the emulator first, then the owner's phone:**
  - find `aarambh`
  - parent OTP sign-in, with the staging OTP read from the dev outbox; never a real SMS
  - kill and reopen the app: still signed in
  - a teacher sign-in lands on staff home
  - an admin-only sign-in lands on the desk-only screen
  - a circular sent on staging arrives as a push and opens the app
  - airplane mode, then reopen: the cached home shows
  - sign out
- [ ] **Step 3:** Record the results, including what wasn't tested, on the status board.

---

## Done for Phase 0 when

- Every task's tests pass in CI.
- The reviews ran on every lane's diff with no open findings.
- Staging is deployed.
- D6's checklist passed on the owner's phone.
- The status board is updated.

The Phase 1 (parent app) plan is then written against the merged interfaces.
