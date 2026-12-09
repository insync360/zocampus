# School OS server

The API, jobs, migrations and seeds for School OS (Node 22, TypeScript, Hono). Prompt 3 built the skeleton every
module uses: config, logging, errors, validation, rate limiting, idempotency, the database layer, migrations, jobs,
the clock, Sentry and the health endpoints. Prompt 4 added the core school tables and isolation, and Prompt 5 sign-in
for every role (see "Sign-in" below).

All commands run from the repo root. There is one `package-lock.json`, at the root; `server/` is an npm workspace.

## First time

```sh
npm ci
cp .env.example .env   # local defaults; edit if port 5432 or the credentials clash with something on your machine
npm run db:up          # Postgres 16 in Docker
npm run db:migrate     # create the roles and tables in the dev database (and set the local role passwords)
npm run db:seed        # load the demo school (Aarambh) and Test School B
npm run server:dev     # http://localhost:3000/api/health
```

The server reads `.env` in `server:dev`, `start`, `db:migrate` and `db:seed` (Node's `--env-file-if-exists`; there
is no dotenv). Vitest does not read it: the integration tests use `TEST_DATABASE_URL`, `TEST_APP_DATABASE_URL` and
`TEST_PLATFORM_DATABASE_URL` from the environment, or the local defaults (the Docker superuser, `app_user` /
`app_user_dev` and `platform_app` / `platform_app_dev` on `school_os_test`).

**Upgrading a dev database from Prompt 3:** copy the new database lines from `.env.example` into `.env`
(`DATABASE_URL` now connects as `app_user`), then run `npm run db:migrate`.

## Commands

```sh
npm run server:dev       # src/index.ts with tsx, restarting on changes
npm run server:build     # bundle into server/dist/ with esbuild (server/scripts/build.mjs)
npm run db:migrate       # migrations (MIGRATION_DATABASE_URL), pg-boss's schema, local role passwords
npm run db:migrate:test  # the same against TEST_DATABASE_URL
npm run db:seed          # load Aarambh + Test School B (idempotent); `-- --reset` deletes their rows first
npm run seed:export      # re-export server/db/seed/aarambh.json from src/mock (`-- --check` only compares)
npm test                 # Vitest: unit tests, and integration tests against the Docker test database
npx tsc -p server        # type-check the server (and shared/)
```

`server:build` writes two entry points (and shared chunks in `dist/chunks/`). The runtime dependencies stay external
(they ship in the release's `node_modules`), except `@sentry/*`: it is bundled into a chunk that is loaded only when
`SENTRY_DSN` is set, and `@sentry/node` is a devDependency. The published package pulls its build tooling (the sentry
CLI, a native parser) into any production install; bundling cut the release's `node_modules` from 128 MB to 46 MB
(archive 21 MB to 7 MB).

| File              | Runs as                                   | What                                                                          |
| ----------------- | ----------------------------------------- | ----------------------------------------------------------------------------- |
| `dist/index.js`   | `node --enable-source-maps dist/index.js` | the API (systemd on each instance)                                            |
| `dist/migrate.js` | `node dist/migrate.js`                    | the migrate step: SQL migrations (embedded), then pg-boss's schema and queues |

## Environment variables

Validated with zod at startup (`src/config.ts`); a missing or bad value stops the server with a message naming each
problem (never the values). Empty values count as unset.

| Variable                                                 | Default                                           | Meaning                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DB_AUTH`                                                | `password`                                        | how the API signs in to Postgres: `password` uses `DATABASE_URL` (local, CI, tests); **`iam`** (AWS) uses RDS IAM tokens and the `DB_*` settings below, with no password anywhere                                                                                                                                                                                                                                  |
| `DATABASE_URL`                                           | required with `password`                          | `postgres://` connection string for **`app_user`** (the API and jobs; RLS applies). Ignored, with a warning, with `DB_AUTH=iam`                                                                                                                                                                                                                                                                                    |
| `PLATFORM_DATABASE_URL`                                  | unset                                             | **`platform_app`**, for `/api/platform/*` (`withPlatform`) and `db:seed`. Optional until the platform console (Prompt 7). Ignored, with a warning, with `DB_AUTH=iam` (use `DB_PLATFORM_USER`)                                                                                                                                                                                                                     |
| `DB_HOST`, `DB_PORT`, `DB_NAME`                          | required with `iam` (port `5432`)                 | the RDS endpoint (a host name: TLS is verified against it, so never an IP), port and database                                                                                                                                                                                                                                                                                                                      |
| `DB_USER`, `DB_PLATFORM_USER`                            | required with `iam` / unset                       | the roles the API signs in as with IAM tokens: `app_user`, and `platform_app` once the platform console needs it. `migrator` is refused                                                                                                                                                                                                                                                                            |
| `DB_SSL_CA`                                              | required with `iam`                               | the CA bundle the database's certificate must chain to: `/opt/school-os/current/certs/rds-global-bundle.pem` on the servers (`server/certs/`, shipped in every release)                                                                                                                                                                                                                                            |
| `AWS_REGION`                                             | required with `iam`                               | the region IAM tokens are signed for (`ap-south-1`)                                                                                                                                                                                                                                                                                                                                                                |
| `MIGRATION_DATABASE_URL`                                 | unset                                             | the migration user locally; read by `db:migrate` / `dist/migrate.js` only, never by the API. Falls back to `DATABASE_URL` with a warning (never with `DB_AUTH=iam`). On AWS the migrate step uses `MIGRATION_DB_*` instead (below)                                                                                                                                                                                 |
| `NODE_ENV`                                               | `development`                                     | `development`, `test` or `production`                                                                                                                                                                                                                                                                                                                                                                              |
| `PORT`                                                   | `3000`                                            | HTTP port                                                                                                                                                                                                                                                                                                                                                                                                          |
| `LOG_LEVEL`                                              | `info`                                            | `fatal` `error` `warn` `info` `debug` `trace` `silent`                                                                                                                                                                                                                                                                                                                                                             |
| `RELEASE_SHA`                                            | `dev`                                             | the git sha of the build; the servers get it from the release (`/etc/school-os/env`)                                                                                                                                                                                                                                                                                                                               |
| `SENTRY_DSN`                                             | unset                                             | Sentry is off unless this is set                                                                                                                                                                                                                                                                                                                                                                                   |
| `APP_ORIGINS`                                            | none                                              | comma-separated origins allowed by CORS with cookies (the Vite dev server locally; in production the app and API share an origin, and only `https://` origins are accepted)                                                                                                                                                                                                                                        |
| `TRUSTED_PROXY_HOPS`                                     | `0`                                               | proxies that append to `X-Forwarded-For`: `0` locally, **`2` on AWS** (CloudFront, then the load balancer). Used for per-IP rate limits and idempotency scopes. **Required in production** (`/school-os/<env>/app/TRUSTED_PROXY_HOPS`, set by `infra/modules/params`)                                                                                                                                              |
| `IP_HASH_SECRET`                                         | dev key                                           | HMAC key for client IPs in rate-limit keys and idempotency scopes. **Required in production, at least 32 bytes** (a SecureString under `/school-os/<env>/app/`)                                                                                                                                                                                                                                                    |
| `TEST_DATABASE_URL`                                      | local test db                                     | integration tests and `db:migrate:test` only (the migration connection)                                                                                                                                                                                                                                                                                                                                            |
| `TEST_APP_DATABASE_URL`, `TEST_PLATFORM_DATABASE_URL`    | `app_user`, `platform_app` on the test db         | the roles the integration tests run the app as                                                                                                                                                                                                                                                                                                                                                                     |
| `AUTH_SECRET`                                            | dev key                                           | sign-in keys (code and phone HMACs, TOTP-secret encryption) are derived from it. **Required in production, at least 32 bytes, never the dev key** (a SecureString under `/school-os/<env>/app/`; Terraform doesn't create it yet)                                                                                                                                                                                  |
| `AUTH_SECRET_PREVIOUS`                                   | unset                                             | comma-separated old `AUTH_SECRET`s during a rotation, so TOTP secrets encrypted under them still decrypt                                                                                                                                                                                                                                                                                                           |
| `SCHOOL_BASE_DOMAIN`                                     | unset                                             | `<school>.<SCHOOL_BASE_DOMAIN>` picks the school before sign-in. **Required in production.** Unset locally, where `?school=` or `X-School` does (development and tests only)                                                                                                                                                                                                                                       |
| `AUTH_LOG_CODES`                                         | unset                                             | `true` lets the log sender write codes and invite links to the log in production (staging only, until Prompt 21's adapters). Always on in development and tests                                                                                                                                                                                                                                                    |
| `SCHOOL_RESOLUTION`, `DEFAULT_SCHOOL`                    | `subdomain`                                       | `default` serves `DEFAULT_SCHOOL` on any host (staging, until a domain); production then needs `DEFAULT_SCHOOL` instead of `SCHOOL_BASE_DOMAIN`                                                                                                                                                                                                                                                                    |
| `APP_BASE_URL`                                           | unset                                             | `https://...` of the app, for invite links when schools have no addresses                                                                                                                                                                                                                                                                                                                                          |
| `TRUST_FORWARDED_HOST`                                   | unset                                             | `true` reads the viewer's host from `X-Forwarded-Host`, which only our CloudFront function sets. Required in production with `SCHOOL_RESOLUTION=subdomain`                                                                                                                                                                                                                                                         |
| `DEMO_STAFF_PASSWORD`, `DEMO_PLATFORM_*`                 | unset                                             | `db:seed` only: the local demo sign-ins, and `DEMO_STAFF_PASSWORD` on staging through `seed-remote.sh` (see "Sign-in")                                                                                                                                                                                                                                                                                             |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | unset                                             | web push (Prompt 15, "Notifications and web push"): the server's VAPID key pair (base64url) and a `mailto:`/`https:` contact, all three or none. Unset: browsers can't subscribe and nothing is pushed. Staging and production: the private key is a SecureString (`infra/modules/params`)                                                                                                                         |
| `PUSH_DELIVERY`                                          | `webpush` in production with the keys, else `log` | `webpush` sends through the browsers' push services; `fcm` does that too and sends the native app's devices through Firebase Cloud Messaging; `log` writes pushes to the server log and the dev outbox. Refused as `webpush` or `fcm` in tests                                                                                                                                                                     |
| `FCM_PROJECT_ID`, `FCM_SERVICE_ACCOUNT_JSON`             | unset                                             | native app push (lane 0c): the Firebase project and its service-account key (JSON with `client_email` and `private_key`; a SecureString in Parameter Store). Both are required with `PUSH_DELIVERY=fcm`. This server's app variant (`staging` or `production`, which `PUT /api/v1/push/devices` must match) is `APP_ENV`, and `staging` where that is unset                                                        |
| `FILE_STORE`, `FILES_BUCKET`, `FILES_DIR`                | local outside production                          | documents (Prompt 9, "People API"): `s3` with the private bucket `FILES_BUCKET` in `AWS_REGION` (outside production the bucket alone selects it; production needs `FILE_STORE=s3` too), or `local` files under `FILES_DIR`; `local` is refused in production, and production without `FILE_STORE=s3` answers 503 for documents                                                                                     |
| `PAYMENT_SIMULATED_GATEWAY`                              | unset                                             | payment gateways (Prompt 19, "Fees: online payment …"): schools' gateway keys are never in the environment (each school connects its own, sealed in the database). The simulated gateway is always available in development and tests; `true` switches it on for **staging only** (`APP_ENV=staging`), and stops the server with `APP_ENV=production`. Razorpay's adapter is wired only with `NODE_ENV=production` |

**Before the first deploy of this server version, apply Terraform** (`infra/envs/<env>`): it creates
`TRUSTED_PROXY_HOPS`, the generated `IP_HASH_SECRET` and the `DB_*` settings in Parameter Store, without which the
server refuses to start in production (staging included), and run the first migration. See `docs/backend/deploy.md`.

**The migrate step's own settings** (`src/db/migration-settings.ts`, read by `db:migrate` and `dist/migrate.js` only):
`MIGRATION_DATABASE_URL` locally; on AWS `MIGRATION_DB_AUTH=password` with `MIGRATION_DB_USER` and
`MIGRATION_DB_PASSWORD` or `MIGRATION_DB_PASSWORD_FILE` (read again for each new connection). `scripts/deploy/migrate-remote.sh`
gives migrator a token file that it re-mints with `aws rds generate-db-auth-token` every 10 minutes (so the release's
code never holds AWS credentials, and a long migration never connects with an expired token), and the RDS master
user's password for the one-time first migration. In the deploy workflow node runs as a separate unprivileged user;
on a laptop it runs as the operator with an allowlisted environment, which prevents accidents, not hostile code. (`MIGRATION_DB_AUTH=iam` signs a token in-process with the
process's own AWS credentials; the deploy workflow doesn't use it.) Both take the host from `DB_HOST`, `DB_PORT`,
`DB_NAME` and `DB_SSL_CA`, and `DB_TUNNEL_HOST` / `DB_TUNNEL_PORT` when the TCP connection goes through a local SSM
tunnel (TLS is still verified against `DB_HOST`). `scripts/deploy/migrate-remote.sh` sets all of these.

## Endpoints

| Endpoint                                  | What                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/health`                         | **Liveness**, polled by the load balancer. Depends on nothing but the process. `200 {"status":"ok","release":"<RELEASE_SHA>","uptime":<seconds>}`                                                                                                                                                                                                                                                                                                                  |
| `GET /api/health/ready`                   | **Readiness.** `200 {"status":"ok","checks":{"database":"ok","migrations":"ok","jobs":"ok"}}` when the database answers, every migration in this build is applied (and none was edited) and the job queue runs; otherwise `503` with `status: "unavailable"` and the failing checks as `fail`. Only ok/fail is public; details (which migration, the database error) are logged. Cached for 5 s; the checks run on their own one-connection pool with 2 s timeouts |
| `GET /api/version`                        | `{ release, startedAt }`                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `/api/v1/*`                               | the school API: sign-in (`/api/v1/auth/*`, `/api/v1/me`; see "Sign-in"); the modules from Prompt 9                                                                                                                                                                                                                                                                                                                                                                 |
| `/api/platform/*`                         | the platform console API: the team's sign-in (`/api/platform/auth/*`, `/api/platform/me`) and the console (Prompt 7; see "The platform console and the school lifecycle")                                                                                                                                                                                                                                                                                          |
| `/api/webhooks/messaging/:provider`       | messaging providers' delivery callbacks (Prompt 21; see "Messaging: costs, caps and providers"). Public; the provider's signature over the raw body is the permission                                                                                                                                                                                                                                                                                              |
| `/api/webhooks/payments/:provider/:token` | payment gateways' webhooks (Prompt 19; see "Fees: online payment …"). Public; the token names one school's gateway account and the signature, checked with that account's secret over the raw body, is the permission                                                                                                                                                                                                                                              |
| `/api/sim-gateway/*`                      | **never in production**: the simulated payment gateway's pay page API (Prompt 19)                                                                                                                                                                                                                                                                                                                                                                                  |
| `/api/dev/outbox`                         | **development and tests only** (not mounted in production): the codes and invite links the log sender "sent". `GET ?to=+91...`; `DELETE` empties it                                                                                                                                                                                                                                                                                                                |

Anything else is a typed `404`.

**The health contract** (with the deploy pipeline, `docs/backend/deploy.md`): `/api/health` must never depend on the
database or any other downstream, because the Auto Scaling group replaces instances that fail it, and staging's
database is stopped at night and starts after the app servers. The deploy smoke test requires `release` to equal the
deployed sha. The server listens before it touches the database, and the job queue keeps retrying in the background
until the database is up. Use `/api/health/ready` to see whether dependencies are fine.

## How a request is handled

Middleware, in order (`src/app.ts`, `src/http/middleware.ts`):

1. **Request id**: a valid incoming `X-Request-Id` (8–128 of `A-Z a-z 0-9 . _ : -`) is kept, otherwise a UUID v7 is
   made; it is echoed in the response and on every log line.
2. **Request log**: one JSON line per request with method, path (never the query string), status, duration, and
   later `school_id` and `user_id`. Health checks log at `debug`.
3. **Security headers**: HSTS, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `nosniff`,
   `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy: same-origin`, a
   `Permissions-Policy` that turns off camera, microphone, geolocation, payment and USB, and `Cache-Control: no-store`.
4. **CORS** for `APP_ORIGINS` only, with credentials.
5. **Body limit**: 1 MB, else `413 payload_too_large`.

The server keeps idle connections 65 s (headers timeout 66 s), longer than the load balancer's 60 s, so it never
closes a connection the load balancer is about to reuse (which would surface as a 502).

Per route, opt in to:

```ts
router.post(
  '/payments',
  rateLimit({ name: 'payments', limit: 30, windowSeconds: 60, by: 'user' }),
  idempotent(), // after the sign-in middleware (Prompt 5)
  validate('json', paymentSchema),
  async (c) => {
    const input = c.req.valid('json') // typed
    const payment = await withTransaction(c.var.deps.db, async (tx) => {
      const row = await insertPayment(tx, input)
      await completeIdempotentIn(c, tx, 201, row) // the stored response commits with the write
      return row
    })
    return c.json(payment, 201)
  },
)
```

- **Errors** are `{ "error": { "code", "message", "details"? } }` with a stable `code` (`src/lib/errors.ts`): throw
  `new AppError('not_found', '...')`. Unexpected errors become `500 internal_error` with a generic message; the stack
  is logged and sent to Sentry, never to the client.
- **Validation** (`validate(target, zodSchema)`): `400 validation_failed` with `details: [{ path, message, code }]`;
  rejected values are never echoed. Malformed JSON is `400 bad_request`.
- **Rate limits** (`rateLimit(...)`): fixed windows counted in Postgres (`rate_limit_counters`, keys are HMACs under
  `IP_HASH_SECRET`), per IP or per signed-in user, `429 rate_limited` with `Retry-After`.
  - **Left for later:** a fixed window lets a client send up to twice the limit across a window boundary, and when the
    counter table can't be reached the request is allowed (logged). Both are fine for general limits. Sign-in uses
    `countHit(c, rule, subject, { failClosed: true })` instead: an unreachable counter refuses the request with 503.
- **Idempotency** (`idempotent()`): writes need an `Idempotency-Key` header (a UUID). Stored in `idempotency_keys`
  for 24 hours, scoped to the signed-in person in their school (`user:<user id>@<school id>`, with `school_id` filled;
  a CHECK ties the two together) or a platform user (`platform:<id>`). **The sign-in middleware (`authenticate()`,
  which `createApp` installs on every `/api/v1` route) must run before `idempotent()`**: by default it
  requires a user and fails with a logged 500 without one (a wiring bug). Routes used before sign-in pass
  `idempotent({ requireUser: false })` and are scoped to an HMAC of the client IP.
  - same key, same request: the stored response is returned with `Idempotent-Replayed: true`, nothing runs again.
    **Before sign-in (an `ip:` scope) the response body is never stored** (a shared or re-assigned address must not
    hand one person's response to another; migration 0003 makes it a CHECK): the key still dedupes the write, and a
    replay gets `409 idempotency_already_processed` instead;
  - same key, different method, path, query or body: `422 idempotency_key_reused`;
  - same key while the first is still running: `409 idempotency_in_progress` (with `Retry-After: 1`);
  - only successful (2xx/3xx) responses are stored; a failure releases the key so the client can retry with it.

  **Store the response in the write's transaction:** call `completeIdempotentIn(c, tx, status, body)` inside
  `withTransaction` (example above). The write and its stored response then commit or roll back together, so a retry
  can never run the write twice: if a retry has already taken the claim over, it throws `IdempotencyClaimLostError`
  and the transaction rolls back. Return exactly the status and body you stored, so replays match. Without it, the middleware stores the response after the handler returns; if that
  separate statement fails, a retry after the takeover timeout would run the write again.

  Each claim carries its own `claim_id`, so a request can only complete or release its own claim. A claim with no
  response after 2 minutes (per route: `idempotent({ inProgressTimeoutMs })`) is treated as abandoned (a crashed
  server) and a retry may take it over. Queries time out after 30 s (`statement_timeout`), but a handler running
  longer than the takeover timeout in total could still be taken over. Only the response body and `Content-Type` are
  replayed (not other headers), and stored bodies (which can hold personal data) are deleted by the hourly
  `idempotency-cleanup` job once they expire.

## Logging and personal data

Logs are JSON lines (pino) on stdout, which systemd appends to `/var/log/school-os/app.log`; the CloudWatch agent ships
that to `/school-os/<env>/app`. Every line goes through `src/lib/redact.ts`:

- fields named like personal data (`phone`, `mobile`, `email`, `name`, `guardianName`, `first_name`, `address`,
  `password`, `otp`, `token`, `cookie`, `authorization`, ...) and whole payloads (`body`, `payload`, `query`, `params`,
  `headers`) are replaced with `[redacted]`;
- any other text has Indian mobile numbers (`+91 98765 43210`, `09876543210`, ...), email addresses and Aadhaar
  numbers masked, plus the values Postgres echoes in errors (everything after `Key (` and `Failing row contains (`,
  and the quoted input in `invalid input ...: "..."`);
- errors drop query parameters and pg's `detail`, following the `cause` chain; printf arguments (`%o`) are masked
  too;
- every pattern runs in linear time (no backtracking blow-up), text is cut at 8 KB first, and request paths are logged
  cut to 512 characters, so a crafted path or field can't stall the event loop (`redact.test.ts` times each pattern
  on adversarial inputs).

Sentry (`src/lib/sentry.ts`) is on, and loaded at all, only when `SENTRY_DSN` is set. It collects no bodies, cookies, query strings or
user details, keeps only the `User-Agent` and `X-Request-Id` headers and the user's id, and runs the same masking
over the rest of the event (`beforeSend`).

## Database

- **Drizzle ORM** on a **node-postgres** pool (pure JavaScript; no native build on arm64). Table definitions are in
  `src/db/schema.ts`; they describe tables the SQL migrations create.
- **Transactions:** `withTransaction(db, async (tx) => ...)` commits when the callback resolves, rolls back when it
  throws.
- **Migrations** are SQL files in `server/db/migrations/`, named `NNNN_name.sql`, **forward-only** and compatible
  with the previous release (expand, migrate, contract later). The runner (`src/db/migrator.ts`) takes an advisory
  lock per schema (`(class, hashtext(current_schema()))`: every run on the deployed schema queues behind the others,
  while the integration tests, one throwaway schema per file, don't wait for each other), applies each pending file in its own transaction and records it in `schema_migrations` with a checksum. It
  refuses to run if an applied file was edited: never edit a merged migration, add a new one. Migration numbers are
  assigned by the main session at merge.
- **0001_infrastructure** creates `idempotency_keys` and `rate_limit_counters`. **0002_core_schema** creates the
  database roles, the core school tables and school isolation (below). **0003_idempotency_scope** clears and then
  forbids stored bodies for `ip:` scopes, requires scopes to start `ip:` or `user:` (dropping any other row first),
  and adds a nullable `idempotency_keys.school_id`. **0004_auth** fills it and puts the school in signed-in scopes
  (`user:<id>@<school>`, so the primary key `(scope, key)` includes it): a user who belongs to two schools gets
  separate key spaces. The table has no RLS (rows are found by scope and key before a school is known), so the leak suite lists it
  in `NOT_SCHOOL_TABLES`, a pinned list of reviewed exceptions. **0005_permissions** adds the permission tables and
  `audit_log.entity_key` (see "Permissions and the audit log"). **0006_platform** adds the platform's columns on
  `schools`, `platform_audit.school_id/before/after/reason`, `transition_school`, the read-only policies and the v1.1
  module rule (see "The platform console and the school lifecycle"). **0008_onboarding** adds the platform's
  per-school settings columns, `holidays`, `message_templates`, `number_series`, `school_setup_steps`, platform-made
  invites and `create_school` / `invite_school_admin` / `platform_user_enabled` (see "Onboarding and school settings").
  **0012_timetable** adds the timetable tables (see "Timetable and substitutions"). **0015_attendance_office** adds
  head counts, student leave and staff attendance (see "Attendance for the office and the parents"). **0017_fees** adds
  fee setup, fee accounts and the append-only ledger (see "Fees"). **0020_threads** adds messages, parent queries and
  PTM setups and bookings (see "Messages, queries and PTM booking"). **0021_homework** adds homework, its reads and
  Done ticks, and syllabus plans and chapters (see "Homework and syllabus"). **0023_exams** adds exams, papers and
  marks; **0026_moderation** the paper and exam state machines and the marks lock as triggers, the moderation trail
  and the frozen report cards (see "Moderation, publishing and report cards").
- **Fixed value sets** (lifecycle states, statuses, types) are `text` columns with a `CHECK`, never enum types: a
  `CHECK` can be replaced in one transaction to add or retire a value, while an enum value can't be removed and a new
  one can't be used in the transaction that adds it. Drizzle mirrors them as `text({ enum })`.
- **pg-boss's schema** (`pgboss`), its queues and their schedules are created and upgraded by the migrate step
  (`npm run db:migrate`, `node dist/migrate.js`): `migrateJobs` (`src/jobs`), run as `migrator` by `installJobs`
  (`src/db/jobs-schema.ts`). The app starts pg-boss with `migrate: false` and `reindex: false`, so `app_user` needs no
  DDL rights. `app_user` gets `USAGE` on the schema and DML on its tables and sequences, on the existing objects and,
  through `ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA pgboss`, on any table or partition a later pg-boss
  version or a new queue adds, **except the tables pg-boss's migrate step reads as code** (`JOB_CODE_TABLES`):
  `bam` (its `command` is SQL that pg-boss runs as `migrator`; `app_user` may only read it), `version` (`app_user` may
  only update the timestamp columns, never `version`), and `queue`'s structure (`name`, `policy`, `partition`,
  `table_name`, `dead_letter`, which pg-boss splices into DDL; `app_user` may update the statistics columns and insert
  rows through `create_queue`, but never delete). Before pg-boss runs as `migrator`, `installJobs` refuses to continue
  if `bam` holds any unfinished row (pg-boss only queues them inside the migrate step, which waits for them, so one at
  the start of a run was planted or left by a run that timed out: a person checks it first) or a queue has a
  `table_name` pg-boss wouldn't generate. The grants are tightened before pg-boss runs and again afterwards, in a
  `finally`, so even a failed migrate leaves nothing new open. Functions are an allowlist (`APP_JOB_FUNCTIONS`): `job_now` and `create_queue` (pg-boss's
  scheduler re-creates its internal queue on every start; for an ordinary queue that only adds a row, and a
  partitioned queue's `CREATE TABLE` fails for `app_user`, which has no `CREATE` on the schema). Every other function
  (`delete_queue`, the `job_table_*` DDL helpers, anything a later pg-boss adds) is revoked from `app_user` and from
  `PUBLIC` on every migrate run, so `app_user` can't delete a queue. The migrate step also waits for any background
  index builds a pg-boss upgrade queues. Until it has run (or when this build adds a queue it hasn't created yet), the
  job queue doesn't start and `/api/health/ready` reports `jobs: fail`.
- **Ids are UUID v7** (`src/lib/uuid.ts`), generated in the app: they sort by creation time, so inserts land at the
  end of the primary-key index instead of on random pages; Postgres 16 has no `uuidv7()` (it arrives in 18); and the
  app knows a row's id before writing it, which offline queues and idempotent retries need.

## Database roles

| Role           | Used by                                                                    | Can                                                                                                                                                                                                                                                                                                                   |
| -------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `migrator`     | migrations (locally the superuser acts as it; on AWS it signs in with IAM) | owns every table, function and type; runs migrations' DDL (`SET LOCAL ROLE migrator`). Has an all-rows policy on every school table, so data migrations and dumps see every school (as the owner it could drop any policy anyway). Not a superuser, no `BYPASSRLS`                                                    |
| `app_user`     | the API and jobs (`DATABASE_URL`)                                          | DML on school tables, always through RLS; only `SELECT` and `INSERT` on `audit_log`; its own school's profile; DML on `idempotency_keys`, `rate_limit_counters` and pg-boss's tables; `SELECT` on `schema_migrations` (readiness). No DDL anywhere                                                                    |
| `platform_app` | `/api/platform/*` (`PLATFORM_DATABASE_URL`)                                | `SELECT` on every school table across schools; creates `schools` and updates their profile, subdomain, plan and price (never `id`, `created_at`, `is_demo` or the lifecycle, which moves only through `transition_school`); adds `audit_log` entries marked `actor_type = 'platform'`. No other writes to school data |

Migration 0002 creates the three roles if they don't exist (roles are cluster-wide), refuses to continue if any of
them is a superuser or has `BYPASSRLS`, and grants `rds_iam` to each only when that role exists (on RDS, not
locally). It never sets passwords. Locally, `db:migrate` sets the `app_user` and `platform_app` passwords from
`DATABASE_URL` and `PLATFORM_DATABASE_URL`, only when `NODE_ENV` is `development` or `test` and never when an
`rds_iam` role exists, so each credential is written once, in `.env`.

Migration 0002 also revokes `TEMPORARY` on the database from `PUBLIC`, so the app roles can't create a temporary
table that shadows a school table for the rest of a pooled session. It refuses to run if `app_user` or
`platform_app` already exists with `CREATEROLE`, `CREATEDB` or `REPLICATION`, or as a member of any role but
`rds_iam`.

The migration user must be able to create roles and act as `migrator`. Locally it is the Docker superuser; on RDS
it is the master user, which 0002 makes a member of `migrator` (`INHERIT`, `SET`). That path was checked by running
both migrations and the pg-boss install as a non-superuser `CREATEROLE` user in the test database. On RDS that
membership also makes the master (nested) a member of `rds_iam`, so once 0002 commits the master can only sign in
with IAM tokens: the migrate step therefore runs everything, pg-boss's install included (pg-boss's `db` option on the
migrate connection), on its one sign-in (`jobs-single-signin.test.ts`), and later master runs use IAM
(`scripts/deploy/migrate-remote.sh --as master-iam`).

**Conventions for new migrations:** start with `SET LOCAL ROLE migrator;` (a test fails if any object isn't owned by
`migrator`). A new school table gets `school_id uuid NOT NULL REFERENCES schools (id)`, `UNIQUE (school_id, id)`,
composite foreign keys `(school_id, x_id) REFERENCES x (school_id, id)` with an index each,
`SELECT enable_school_isolation('<table>');`, and explicit grants (nothing is granted by default).

## School isolation

Isolation is enforced twice. In the API, `school_id` comes from the session, and repositories take a `SchoolScope`,
which only `withSchool` creates. In the database, row-level security does the rest:

- Every table with a `school_id` column has RLS **enabled and forced**, with one policy per command for `app_user`:
  `school_id = (SELECT app_school_id())`. `app_school_id()` reads `app.school_id` and returns NULL when it is
  missing, empty or not a UUID (never an error), so no setting means no rows and every write rejected.
- `platform_app` is the only role that reads across schools: its policies are granted `TO platform_app`. This is a
  role check, not a setting such as `app.platform`, because any role can set a custom setting.
- Composite foreign keys mean a row can never reference another school's row, even with RLS bypassed.
- `audit_log` is append-only: `app_user` may only `SELECT` and `INSERT` (as `actor_type` `user` or `system`, a
  restrictive policy; only `platform_app` writes `platform` entries), a trigger stamps `occurred_at` with the
  database clock (an ordinary trigger, so replication and data-only restores keep the original times), and statement-level triggers reject `UPDATE`, `DELETE` and `TRUNCATE` for everyone, the owner and
  superusers included. The triggers are `ENABLE ALWAYS`, so `session_replication_role = replica` doesn't skip them.
  DDL can still disable or drop a trigger; only the owner (`migrator`, and the RDS master as its member) can run DDL,
  so we rely on DDL going only through reviewed migrations, which are themselves recorded in `schema_migrations`.
- **Views and `SECURITY DEFINER`:** both run with their owner's rights and so skip RLS. Views must be created
  `WITH (security_invoker = true)`; materialized views must never be readable by `app_user` or `platform_app`; a
  `SECURITY DEFINER` function they can call must be on `SECURITY_DEFINER_ALLOWLIST` (in the leak suite: `school_by_subdomain(text)`, `schools_for_phone(text)`, `write_default_permissions`, Prompt 7's `transition_school` and `school_activity`, and Prompt 8's `create_school`, `invite_school_admin` and `platform_user_enabled`, see
  "Sign-in")
  and set its own `search_path`. The leak suite fails on anything else, in the app schema and the jobs schema.
- Sections belong to an academic year (`sections.academic_year_id`; next year's 10-A is a new row), and an enrolment
  can only reference a section of its own year (a composite foreign key on `(school_id, academic_year_id, id)`).
  Academic years run exactly 1 April to 31 March (a `CHECK`), so they can't overlap.
- Guardian phones are not unique: two parents may share a phone, and one person can have several guardian rows (a
  sibling admitted later). Sign-in (Prompt 5) links every guardian row with that phone in the school.
- `schools` (the tenants): a school sees and edits its own profile only, not its subdomain or lifecycle state.
  `schools.settings` is the school's own preferences; platform-controlled values (plan, caps, markup, flags) must get
  their own columns, which `app_user` is not granted.
- `app.school_id` is only ever set by `withSchool`, transaction-locally; a test fails if anything else in the server
  sets it (a session-level `SET` would follow a pooled connection into later queries), and another fails if a role
  or database default sets it. `withSchool` and `withPlatform` refuse to run inside another transaction (it would be
  a savepoint, mixing two schools' work in one commit).
- Ids are globally unique, so a school that already knows an id can learn from a unique-key error that it exists in
  another school. It can never read or change that row; this is accepted (ids carry no data). Ids are not secrets:
  v7 ids start with a timestamp and seed ids are derived from the mock's public keys, so knowing an id must never be
  treated as permission.
- **Jobs:** pg-boss's tables have no RLS, so jobs go on a queue only through `enqueue(scope, queue, payload)`
  (`src/jobs/enqueue.ts`, made with `createEnqueue(registry, () => jobs.boss())`). It takes the school from the
  `SchoolScope`, inserts the job in the scope's own transaction (so it commits or rolls back with the write), and
  accepts only payloads declared with `idsOnly(...)` (UUIDs, strict) and a small allowlist of send options
  (`startAfter`, `retryLimit`, `retryDelay`, and a `singletonKey` that is a UUID). A handler parses the data with
  `schoolJob(...)` and loads what it needs inside `withSchool`. Source scans (`job-enqueue.test.ts`) fail if `pg-boss`
  is imported, or the running instance (`jobs.boss()`) used, outside `src/jobs/**` and `src/db/jobs-schema.ts`, or if
  anything but `enqueue.ts` sends or publishes (in any spelling: aliasing, destructuring, element access) or writes a
  job table in SQL.

```ts
import { withPlatform, withSchool, type SchoolScope } from './db/school-scope'

// A repository takes a SchoolScope, never a database, so it can't run outside withSchool.
async function listStudents({ tx }: SchoolScope) {
  return tx.select().from(students)
}

const rows = await withSchool(c.var.deps.db, session.schoolId, listStudents)
// BEGIN; SELECT set_config('app.school_id', $1, true); ...; COMMIT (or ROLLBACK if it throws). The setting is
// transaction-local, so a pooled connection never carries a school into the next request.

await withPlatform(c.var.deps.platformDb!, (tx) => tx.select().from(schools)) // /api/platform/* only
```

**The leak suite** (`src/__tests__/integration/leak/`) finds every table with a `school_id` column from
`information_schema`. As `app_user` for school A, it tries to select, insert, update and delete school B's rows in
each table. It also checks no setting, empty and malformed settings, a pooled connection after `withSchool`, the
`schools` table, `platform_app`, and each table's shape (RLS enabled and forced, a school policy per granted command,
owned by `migrator`, a `school_id`-leading index). A table added later is picked up automatically, and the suite
fails until its fixture has rows for both schools. **The mutation check** (`mutation.test.ts`) breaks isolation
one way at a time and shows the suite reports each: RLS disabled, a policy dropped, a `USING (true)` policy, a new
table without RLS, `app_school_id()` falling back to a school, a `platform_app` write policy, a grant to `PUBLIC`, a
view without `security_invoker`, a materialized view, a `SECURITY DEFINER` function, a `schools` policy not limited to
the own row, and `INSERT` on `schools` for `app_user`. It is clean again once each is restored.

## Sign-in (Prompt 5; PRD AUTH-1..6, PLAT-1)

Our own small module in `src/auth/` on the existing stack, **not Better Auth** (decided 3 Oct 2026: Better Auth 1.7
stores session tokens and phone codes in plain text, has one global session lifetime and requires an email per user).
No new runtime dependency: `node:crypto` does the hashing, HMACs, AES-GCM and TOTP. The contract the app uses is
`shared/auth.ts`.

| Who                | How                                                                                                                                                                                            | Session (idle / absolute)                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Parents            | mobile number, then a 6-digit code (`/api/v1/auth/otp/*`)                                                                                                                                      | 180 days sliding / 365 days                                                                             |
| Staff              | email or mobile + password (`/api/v1/auth/password/sign-in`), set from an invite; reset with a code                                                                                            | 12 h / 12 h; only an explicit "remember this device": 30 days / 90 days (the device type never matters) |
| Staff, when needed | then an authenticator code (`/totp/setup`, `/totp/verify`): when they have one, or when the school's `settings.auth.requireTotpForAdminAndAccountant` is true and they are admin or accountant | 10 minutes while the code is pending                                                                    |
| Platform team      | email + password + authenticator code, always (`/api/platform/auth/*`)                                                                                                                         | 2 h / 8 h                                                                                               |

- **School first.** `<school>.<SCHOOL_BASE_DOMAIN>` (locally `?school=<subdomain>` or `X-School`) picks the school
  through `school_by_subdomain(text)`. At the root address, a parent whose number is at two schools verifies the code
  and then picks a school with a single-use 5-minute ticket (`/otp/choose-school`, at the chosen school's address).
  `schools_for_phone(text)` lists those schools; before the code is verified it only decides whether to send one.
  Staff sign in at their school's address only. A session counts only at its own school's address; with school
  addresses (production) the root address holds no school session, so even a single school's parent finishes at the
  school's address with a ticket.
- **One host, one school** (`SCHOOL_RESOLUTION=default`, `DEFAULT_SCHOOL`; staging only, production refuses it):
  every request is for that school and there is no root address. Staging runs this way on its `*.cloudfront.net` host
  until it has a domain; invite links then use `APP_BASE_URL`, and `APP_ORIGINS` is set to it for the Origin check.
- **The viewer's host behind CloudFront.** CloudFront doesn't pass `Host` on, so an edge function on `/api/*`
  (`infra/modules/edge/forwarded_host.js`) always overwrites `X-Forwarded-Host` with it. The API reads that header only
  with `TRUST_FORWARDED_HOST=true` (Terraform writes it with the function), refuses a joined value (a comma), and in
  production subdomain mode refuses to start without it. The CSRF Origin check also accepts `Sec-Fetch-Site:
same-origin`.
- **Rotating `AUTH_SECRET`:** move the old value to `AUTH_SECRET_PREVIOUS`, then bump `auth_secret_version`. Codes,
  lockouts and invite addresses are checked under the current and every previous key; authenticator secrets are
  re-sealed under the current key when used. After starting (once the database answers), if an enrolled authenticator
  secret's key isn't loaded, the server logs the key ids at error, answers `/api/health` with 503
  (`auth_key_missing`) and refuses authenticator sign-in, re-checking until it can read them again (it doesn't exit:
  systemd would restart it in a loop). Pending, never-confirmed secrets don't count. Drop an old key only once no
  enrolled secret needs it.
- **Still entitled, every request.** A session stops working on the next request when its person is disabled, no
  longer holds the role it is in, or is admin or accountant at a school that now requires an authenticator the session
  didn't pass (switching into such a role is refused the same way). Signing in again ends the browser's previous
  session.
- **Secrets at rest.** Sessions store `sha256(token)`; the cookie holds the 32-byte token. Codes are stored as an
  HMAC-SHA256 under a key derived from `AUTH_SECRET`, single use, 5 minutes, 5 tries. Phones and sign-in names appear
  only as HMACs in challenges and lockouts. Passwords: scrypt N=2^15, r=8, p=3 (OWASP's 32 MiB setting; the parameters
  travel in the hash and a sign-in rehashes when they change), at most 4 hashes at once per process (503 once 32
  wait), constant-time comparison, and a dummy hash for unknown people so timing says nothing. TOTP secrets: AES-256-GCM
  with a key-id prefix (rotate with `AUTH_SECRET_PREVIOUS`); RFC 6238, one step either side, and a code can't be reused
  (`totp_last_step`).
- **Session length changes** take effect for new sessions. Sessions made before the "remember this device only" rule
  existed only on development databases (this was never deployed), so nothing is revoked; a deployed rule change
  like it would revoke `password` sessions without `remember` whose `expires_at` exceeds 12 hours in a migration.
- **Tokens rotate** on sign-in, on passing the authenticator step and on every role switch.
- **Answers say nothing.** Asking for a code or a reset always answers `{ "status": "sent" }` and does the same work
  (the send isn't awaited). Wrong codes, wrong passwords, unknown people and people without a role here all fail alike
  (`invalid_code`, `invalid_credentials`).
- **Limits, failing closed:** codes 3 per number per 15 minutes and 10 a day; per IP (an HMAC) 20 per 15 minutes and
  100 a day; checking parent codes (and invite and enrolment links) 30 per IP per 15 minutes. Staff passwords and
  authenticator codes are limited per person (owner decision, 9 Dec 2026): per IP, failed checks are limited to 300
  per 15 minutes as a backstop (a success hands its hit back, the first 3 per account per window), and all checks to
  1,000 (`limitPasswordAttempt`). 10 failed staff passwords (5 failed codes or platform passwords) in a row lock the sign-in
  name, account (its email and phone share the count), number, authenticator or platform account for 15 minutes
  (`auth_lockouts`); a name nobody has counts and locks the same way. The platform console keeps 30 checks per IP.
  Each check reserves its attempt under a row lock before comparing (and a code's try is claimed on the challenge
  first), so parallel requests get no more tries than sequential ones.
- **Audit:** every sign-in, failure, lockout, reset, role switch, sign-out, invite and authenticator set-up goes to the
  school's `audit_log`, or to `platform_audit` before a school is known and for the platform team. No phones, emails or
  codes in them.
- **Cookies:** `sos_session` (school), `sos_platform` (platform team) and `sos_csrf` (readable by the app):
  SameSite=Lax, Path=/, a Max-Age from the session, HttpOnly except the CSRF one; in production `__Host-` names with
  Secure.
- **CSRF:** every write that carries a session cookie, and every sign-in write, must echo the CSRF cookie in
  `X-CSRF-Token`, and a write's `Origin`, when present, must be our own origin or an `APP_ORIGINS` entry. Two schools'
  subdomains are the same _site_, so SameSite=Lax alone would let one school's page send another school's cookies, and
  a text/plain form POST needs no CORS preflight.
- **Roles (AUTH-5):** `user_roles (school_id, user_id, role, scope)`, a school table: parent, teacher, principal,
  staff (non-teaching), admin, accountant, front_office, counsellor. A code proves only a phone, so a code session may
  use the parent role only; a password session may switch among every role the person holds there (`/switch-role`).
  Invites (`POST /api/v1/auth/invites`, declared `users.invite`: admin and principal; the admin may give any staff role and the principal
  teacher, staff, front office and counsellor) go by phone or email. A new invite replaces only pending ones the
  inviter could have sent, and accepting needs the inviter to still be entitled to give the roles. The account
  is found or created by the address the link was sent to, and only while the staff record still has that address.
- **Which tables are school data.** `user_roles`, `staff_invites` and `staff.user_id` are school data with forced RLS,
  covered by the leak suite. `users`, `user_credentials`, `sessions`, `otp_challenges` and `auth_lockouts` are
  platform-level: they are read before any school is known, by phone, email or a hash, so they have no RLS. Only
  `src/auth/**` and the seed may use them, which `auth-boundary.test.ts` checks by scanning the source. `sessions` and
  `otp_challenges` carry a `school_id`, so they are on the leak suite's `NOT_SCHOOL_TABLES` with that reason.
  `platform_users` and `platform_sessions` are reachable only by `platform_app`.
- **Messages:** `OtpSender` (`src/auth/otp-sender.ts`). `LogOtpSender` writes the code to the log at info with the
  phone masked and, outside production, to `/api/dev/outbox`. In production (staging included) codes and invite links
  are logged only with `AUTH_LOG_CODES=true` ("code from the log" on staging); otherwise nothing is delivered and the
  log says so, because whoever reads logs could otherwise sign in as anyone. The WhatsApp and SMS adapters arrive in
  Prompt 21.
- **Staging demo sign-ins:** `db:seed -- --demo-school-only` with `DEMO_STAFF_PASSWORD` (from the SecureString
  `/school-os/staging/ops/DEMO_STAFF_PASSWORD`, outside the API's `/app/` environment; `create_demo_password` in
  Terraform) and `APP_ENV=staging` gives the five demo staff that password; in
  production a set `DEMO_STAFF_PASSWORD` stops the seed. On AWS an operator runs it with
  `scripts/ops/seed-remote.sh <release archive> staging` (`docs/backend/deploy.md`, "Seeding staging").
- **Local demo sign-ins** (`npm run db:seed` with the `.env.example` values): Priya, Meera, Ramesh (admin and
  counsellor), Shalini and Mary with their email from `server/db/seed/aarambh.json` and `DEMO_STAFF_PASSWORD`; Suresh
  with `+91 98450 22187` and the code from the log or the outbox; the platform owner `DEMO_PLATFORM_EMAIL` with
  `DEMO_PLATFORM_PASSWORD` and the TOTP secret `DEMO_PLATFORM_TOTP_SECRET` (the seed prints a new one when it's empty).
  Run `npm run server:dev` and `npm run dev`, then open `http://localhost:5173/sign-in?school=aarambh` (Vite proxies
  `/api` to the server).

## Permissions and the audit log (Prompt 6; PRD AUTH-7, AUTH-8)

**One check, `can(principal, action, record?)`** (`shared/permissions.ts`), used by the API on every route and by the
app to hide controls (hiding is never the protection). It checks, in order:

1. **Role:** the school's permission table, role × module → view / edit / approve (`role_permissions`), or, for the
   fixed actions, a fixed list of roles: `settings.permissions.view|edit`, `audit.view`, `users.invite` (admin and
   principal, so no edit to the table can lock a school out of its own settings), and since Prompt 9 the sensitive
   parts of a student's file, narrower than `students.view`: `students.documents.view` (admin, principal, front
   office, parent), `students.documents.edit` (admin, front office), `students.notes.view` and `students.notes.edit`
   (admin, principal, counsellor). A fixed action checked against a record is also limited to the role's scope, so a
   parent reaches only their own children's documents.
2. **Scope** (from `user_roles.scope`): `school`; `own_sections` (a teacher: this year's sections she is class teacher
   of, until the timetable's subject assignments arrive in Prompt 12); `own_children` (a parent: active students linked
   to a guardian with their phone); `self` (their own staff record). A record that can't be placed in the scope is
   refused (fail closed).
3. **State:** a `closed` record is read-only; a `locked` or `moderated` one is edited only by a role that may also
   approve on that module.

Actions are `<module>.<level>` (`students.view`, `finance.approve`, ...) over the ten modules of the Settings table,
plus the fixed ones. The table's roles are the six columns of Settings (principal, admin, accountant, teacher,
counsellor, parent). Non-teaching staff and front office get no columns: they reach no module through the table
(non-teaching staff only reach their own records). Front office works through fixed rules instead
(`FIXED_MODULE_LEVELS`: Students view, whole school, from Prompt 9; plus the student-document fixed actions); no edit
to the table changes them, and it has no field flags (guardian phones, health notes stay hidden from it).

**Every route declares its permission** as its first handler: `permission('students.view')`, or explicitly
`'public'`, `'signed_in'` or `'platform'` (`src/http/permission.ts`). `route-permissions.test.ts` reads the app's
route table back into registrations (`src/http/route-gates.ts`) and fails unless each one's first handler is exactly
one permission gate, so validation, idempotency or the handler never run before the check; it has self-tests for the
ways around it (no gate, a gate after another handler, a second registration of a path, an `ALL` route, a mounted
sub-router, a sub-app with its own `onError`, whose handlers Hono wraps). App-wide `.use()` middleware is skipped only
when it is tagged `reviewedMiddleware(name, ...)` in `app.ts` (request context, logging, headers, CORS, body limit,
CSRF, sign-in); any other `.use()` handler or a mounted app is reported, since it could answer without a gate.
Endpoints are written as `(c) => ...`: one written as `(c, next)` directly followed by a second registration of the
same path would read as one registration. A declared action needs a session (401) and the role's
permission (403 `{ "error": { "code": "forbidden" } }`). The principal (role, scope, the role's row, field flags,
sections, children) is loaded once per request (`src/auth/principal.ts`, kept on `c.var.principal`).

**Scope can't be forgotten.** Scope and state need the record, so the route calls `authorize(c, action, record)` once
it has it, or, for a list, `authorizeList(c, action)`, which returns what to filter by (`{ all: true }`, the
principal's `sectionIds`, `childIds` or `staffId`), so nobody has to invent a record to pass. Both record which
action was checked. For a principal whose scope isn't the whole school (a teacher, a parent, non-teaching staff):

- **Writes** go through `withSchoolFor(c, fn, actor?)`, the request's `withSchool`: if the gate's action hasn't been
  checked by the end of the callback, it throws, so the write rolls back (500) before anything commits.
- **Responses:** if the route answers with any status below 400 (a 2xx, or a 3xx whose `Location` could carry data)
  without a check of the gate's own action, the gate cancels that response and sends a fresh 500 without any header
  the handler set, and logs it at error (and reports it), in every environment.

A route with no record to check declares `permission(action, { scope: 'school-only' })`, which refuses
non-school-scoped principals with 403 (settings, audit and staff invites do).

**Field rules** (`field_permissions`: `salaries`, `fee_dues`, `guardian_phones`, `health_notes` × role): a response
goes through `hideFields(principal, body, { basicPayPaise: 'salaries' })`, which removes those properties at any depth
(a test checks every rule key is a real property of an allowed response, so a rename can't silently stop stripping).
The audit log's before/after use a key rule instead (`auditFieldOf`, AUDIT_FIELDS, by the key's whole words: salary,
pay, payroll, payslip, ctc, hra, wage, stipend → `salaries`; due, fee, balance, outstanding, arrears → `fee_dues`;
phone, mobile, whatsapp, contact, tel → `guardian_phones`; health… → `health_notes`), and an entry whose entity type
is pay or dues as a whole (`auditEntityFieldOf`: salary, payroll, payslip → `salaries`; fee, invoice → `fee_dues`)
shows no before/after at all to a role without that flag.
Defaults: the mock's two switches (teachers don't see fee status; "HM can see salaries", which covers admin and
principal), the accountant sees pay, parents their children's dues, phones and health notes, teachers and the
counsellor guardian phones and health notes. `/api/v1/me` returns the active role's `permissions` (scope, modules,
field flags, fixed actions), read again on every app load, so "Teachers can see fee status" reaches Priya after a
refresh.

| Endpoint                            | Permission                  | What                                                                                                                |
| ----------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/settings/permissions`  | `settings.permissions.view` | `{ matrix, fields }`                                                                                                |
| `PUT /api/v1/settings/permissions`  | `settings.permissions.edit` | `{ matrix?, fields? }` sets the named cells (Edit or Approve add View); idempotent, CSRF-checked; returns the table |
| `GET /api/v1/audit`                 | `audit.view`                | newest first; `actor`, `entity`, `action` (exact, or `prefix.*`), `from`/`to` (IST days), `limit` (≤ 200), `cursor` |
| `GET /api/v1/sections/:id/students` | `students.view` + scope     | a section's students and guardians (`phone` only with `guardian_phones`)                                            |
| `GET /api/v1/staff/:id`             | `hr.view` + scope           | a staff record (`basicPayPaise` only with `salaries`; Prompt 9 made it `ApiStaff`, see "People API")                |

**The tables** (migration 0005) are school tables with forced RLS, covered by the leak suite. `role_permissions` has
one row per role × module × level with `allowed` (180 per school), so a change is an UPDATE and nothing is deleted.
Every school gets the defaults (the cells of `shared/permissions.ts`; `db.test.ts` checks the SQL copy matches)
through `write_default_permissions(school, reset, platform user)`, a narrow `SECURITY DEFINER` function that only
`platform_app` may call (on the leak suite's allowlist, with tests): it writes one existing school's default cells and,
on reset, an audit entry (`permissions.reset_to_defaults`, actor `platform` with the platform user's id, or `system`
for the seed, which has none). `platform_app` has no write grant on the tables themselves. Callers: `db:seed`
(`seedDefaultPermissions`, in the same `withPlatform` transaction as the `schools` row), onboarding in Prompt 8
(`writeDefaultPermissions`), and migration 0005 for schools that already existed. A re-seed keeps a school's choices;
`--reset` restores the defaults after the reload has succeeded (so a failed reload leaves them as they were). Each
seed run adds one `seed.load` entry, and a reset adds the `permissions.reset_to_defaults` entry too. The app's mock
table reads the same defaults.

**Who may change them, twice.** The route requires `settings.permissions.edit`. For `app_user`, Postgres checks again:
RESTRICTIVE `INSERT` and `UPDATE` policies require `app_may_manage_permissions()`, true only when the transaction's
actor (`app.actor_id` / `app.actor_role`, set transaction-locally by `withSchool(db, school, fn, actor)` next to
`app.school_id`) is an enabled person (`users.disabled_at` is null) who holds admin or principal in this school
(`user_roles`, read through RLS). There is no system actor for `app_user`. A grant alone couldn't say "only admins":
the API is one database role for everyone. **What this defends against, plainly:** code bugs, such as a route that
forgets its check or a write run with the wrong actor (refused with `42501`). It does not defend against a
compromised `app_user`, which can set any actor it likes; and it ties the actor to school membership, not to a live
session. `app_user` has no `DELETE` and may `UPDATE` only `allowed`. A source scan keeps `app.actor_*` to
`withSchool`. The function is `SECURITY INVOKER` with a fixed `search_path`, so it isn't on the leak suite's
`SECURITY DEFINER` allowlist.

**`audit(scope, ctx, action, entity, before, after)`** (`src/audit/audit.ts`) takes the write's `SchoolScope`, so the
entry is in the same transaction: the change and its entry commit or roll back together, and an entry that fails
undoes the change (tested both ways). The actor is the session's person (`auditContextOf(c)`), plus the request id;
the time is the database's. before/after keep only the keys that changed; a no-op writes nothing. **Personal data is
never stored as written:** phone and contact fields keep the last 4 digits (`••••2187`), emails the first letter and
domain (`s•••@gmail.com`), so an admin can tell which number changed. Health, medical, allergies, conditions,
addresses, date of birth, blood group, disability, religion, caste, bank and account details, IFSC, PAN, Aadhaar,
APAAR, passport, notes, remarks, comments and counselling become `[redacted]`, including everything nested under such
a key (the key still shows it changed). Other text has phones, emails and Aadhaar masked like the logs, and any run of 10 or more digits in it becomes `[number]`. Names are kept (the log is for the school's own admins). Changes
are compared before masking. Sign-in events' details go through the same masker, and a sign-in event about an account
with no role at the school is a system entry without the account's id (reason `unknown`), so the log can't tell a
school about accounts elsewhere; GET `/api/v1/audit` shows an actor's id and name only if they belong to the school.
A member's wrong password is recorded against them as `wrong_password`. Ids (`*Id`, `*_id` keys and UUID-shaped
values) are never masked; numbers stay numbers unless their key is personal (phone, account, Aadhaar); PAN numbers in
text become `[pan]`. Key rules work on whole words, so `accountantId`, `counsellorId` and `conditionalRelease` are
left alone. **Accepted weak oracle:** lockouts count per sign-in name and per account across schools, so someone at
school A who fails five sign-ins for an email can tell, from the lockout, that an account exists for it somewhere
(the attempts and the lockout are logged at school A as system entries, without the account's id).
Permission changes write one entry per changed cell: `permissions.module_changed` (`entity_key` `counsellor.com`,
levels before and after) and `permissions.field_changed` (`fee_dues.teacher`, allowed before and after).

**In the app:** Settings → Roles & permissions and Settings → Audit log read and write the API for a signed-in
session (`src/lib/settingsApi.ts`), and the mock store for a dev-switcher session; controls are disabled with
`useCan('settings.permissions.edit')` (`src/lib/permissions.ts`), and while a save is in flight (saves run one at a
time). The staff student profile's fee section follows `fee_dues` from `/api/v1/me`. The other screens move to the
API in Prompt 9. The app's principal has no sections or children (`/me` doesn't send them), so a record-level
`useCan(action, record)` for a scoped role fails closed (hides); use role-level checks to hide controls and leave
records to the API.

## People API (Prompt 9; PRD CORE-2, CORE-3)

Students, guardians, enrolments, the student file and staff, under `/api/v1`. The contract (request and response
types) is `shared/people.ts`; the app moves its Students and Staff screens onto it (`docs/backend/ui-migration-pattern.md`).
Routes are `src/routes/students.ts`, `student-file.ts` and `staff.ts` (zod schemas in `people-schemas.ts`), and
queries live in `src/people/*`, which take a `SchoolScope`.

| Endpoint                                                                                    | Permission                                                                                                                                    | What                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /sections`                                                                             | `students.view` + scope                                                                                                                       | this year's sections the caller may see (`ApiSection[]`)                                                                                                                                                                                                                 |
| `GET /students`                                                                             | `students.view` + scope                                                                                                                       | `Page<ApiStudent>`: `q` (name, admission no, guardian name; phone digits only with `guardian_phones`), `sectionId`, `className`, `status` (default `active`, or `all`), `sort` (`name`, `admissionNo`, `class`, `rollNo`, `createdAt`), `order`, `page`, `limit` (≤ 500) |
| `GET /students/:id`                                                                         | `students.view` + scope                                                                                                                       | `ApiStudent` (enrolment this year, guardians primary first, `lastNoteOn`: the latest office note's date, `null` for roles without `students.notes.view`, in lists too)                                                                                                   |
| `POST /students`                                                                            | `students.edit`                                                                                                                               | student + guardians + active enrolment in one write; admission no `<letters>-<year>-NNNN` and the next roll number when left out (`pg_advisory_xact_lock` per school); 201                                                                                               |
| `PATCH /students/:id`                                                                       | `students.edit` + scope                                                                                                                       | fields and roll number; leaving `active` closes this year's enrolment; becoming `active` again or a roll number needs an active enrolment (409: place the student with `PUT .../enrolment` first)                                                                        |
| `PUT /students/:id/enrolment`                                                               | `students.edit` + scope (old and new section)                                                                                                 | moves section: the old enrolment closes as `transferred` today, a new one opens                                                                                                                                                                                          |
| `PATCH /guardians/:id`                                                                      | `students.edit` + scope via a child                                                                                                           | name, contact details (needs `guardian_phones`), language, WhatsApp; `relation` changes the links to children in the caller's scope (the audit shows `relation` only when those links agree)                                                                             |
| `GET`/`POST /students/:id/notes`                                                            | `students.notes.view` / `students.notes.edit` + scope (admin, principal, counsellor; never teachers or parents)                               | office notes and incidents, newest first; `date` defaults to today (IST), never in the future                                                                                                                                                                            |
| `GET`/`PUT /students/:id/health`                                                            | view / edit + `health_notes`                                                                                                                  | the health record; every property under `health_notes` (the emergency phone also `guardian_phones`). An emergency contact without `phone` keeps the stored number; `null` clears it, and setting or clearing it needs `guardian_phones`                                  |
| `GET`/`POST /students/:id/documents`, `POST .../:docId/complete`, `GET .../:docId/download` | `students.documents.view` (admin, principal, front office; a parent for their own children) / `students.documents.edit` (admin, front office) | documents (below)                                                                                                                                                                                                                                                        |
| `GET /staff`                                                                                | `hr.view` (own record for self-scoped roles)                                                                                                  | `Page<ApiStaff>`: `q`, `department`, `staffType`, `status` (default: all but `left`), `sort`, `order`, `page`, `limit`                                                                                                                                                   |
| `GET /staff/:id`                                                                            | `hr.view` + scope                                                                                                                             | `ApiStaff` with `classTeacherOf`; `basicPayPaise` only with `salaries`                                                                                                                                                                                                   |
| `POST /staff`                                                                               | `hr.edit`, whole-school roles                                                                                                                 | employee id from the type's series when left out (`APS-T-026`); setting pay needs `salaries`                                                                                                                                                                             |
| `PATCH /staff/:id`                                                                          | `hr.edit` + scope                                                                                                                             | fields, status (notice period and leaving need `lastWorkingDay`), pay (needs `salaries`)                                                                                                                                                                                 |
| `GET`/`POST /staff/:id/documents`, `.../complete`, `.../download`                           | `hr.view` / `hr.edit`                                                                                                                         | as for students                                                                                                                                                                                                                                                          |

- **Scope** is checked against the record before anything is answered: a teacher (own sections) or parent (own
  children) gets 403 for a student outside it whether or not the id exists, whole-school roles 404 for a missing one,
  and lists are filtered with `authorizeList`. Writes run in `withSchoolFor` with `authorize` on the record, are
  idempotent (`completeIdempotentIn`) and audited in the same transaction (`student.create`, `student.update`,
  `student.enrolment_change`, `guardian.update`, `student_note.create`, `student_health.update`,
  `student_document.upload`, `staff.create`, `staff.update`, `staff_document.upload`). The audit masker keeps
  phones as `••••2187` and redacts dates of birth, APAAR, notes (`note`) and the whole health record (`health`).
- **Field rules** (`hideFields`): guardian `phone` and `email` → `guardian_phones` (and in the audit log, keys named like phone or email: `auditFieldOf`); health properties →
  `health_notes`; `basicPayPaise` → `salaries`. A role can't write a field it can't see (403).
- **Lists** are a fixed number of statements whatever the page size (the page with its total, then the page's
  guardians, latest note dates or class-teacher sections, each one `= ANY(uuid[])` query).

**Migration 0007** adds `student_notes`, `student_health` (one row per student) and `student_documents` (one row per
document type per student; `file_key` is set only once an upload completes), school tables with forced RLS that the
leak suite covers. `app_user` gets DELETE only for the seed's `--reset`; no route deletes.

**Documents** (`src/storage`): files never pass through the API. `POST .../documents` (`docType`, `fileName`,
`contentType` PDF/JPEG/PNG, `sizeBytes` ≤ 10 MB, optional `maskedValue`, refused if it holds 8 or more digits in all, ignoring an IFSC) finds
or creates the row and returns an `uploadId` and a signed PUT link for the key
`schools/<school>/<students|staff>/<owner>/<doc>/<upload>/<file>` (15 minutes, bound to the type and size); the app PUTs
the file there, then calls `.../complete` with the same body plus the `uploadId`, and the API checks the stored file's
size and type (`head`) before the row points at it. Every upload has its own key, so the file the document points at
is never overwritten: it stays (and is what download serves) until a new upload completes. Files of uploads never
completed stay unreferenced (a bucket lifecycle rule can expire them: infrastructure follow-up). Downloads are 5-minute signed GET links (attachment).

| Store            | When                                                                            | How                                                                                                                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `S3FileStore`    | `FILE_STORE=s3` (staging, production), or `FILES_BUCKET` set outside production | the private bucket in `AWS_REGION`; links presigned locally with SigV4 (query encoded RFC 3986, as signed; `@smithy/signature-v4`, already shipped with `@aws-sdk/rds-signer`), credentials from the default Node provider chain (the instance role), `head` a signed HEAD request |
| `LocalFileStore` | development and tests (the default outside production)                          | files under `FILES_DIR` (default the temp directory; tests get their own, removed on close); links are HMAC-signed, expiring `/api/dev/files/<token>` URLs served by the dev routes, with a 10 MB body limit there only                                                            |
| none             | production without `FILE_STORE=s3`                                              | the server starts; document uploads and downloads answer `503 service_unavailable`                                                                                                                                                                                                 |

`FILE_STORE=local` is refused in production. **On AWS** the store is the existing private files bucket
(`school-os-<env>-files-<account>`, SSE-KMS with the AWS-managed `aws/s3` key, so no `kms:` grant is needed), switched on
per environment by `enable_document_store` in `infra/envs/<env>/terraform.tfvars` (staging: on; production: off until it
opts in). It writes `FILE_STORE=s3` next to the existing `FILES_BUCKET` and `AWS_REGION` parameters, narrows the
instance role's files-bucket grant to `s3:GetObject` + `s3:PutObject` on `schools/*` (no delete, no listing: a missing
key answers 403, read as "not uploaded"), and adds the bucket CORS rule: `PUT`, `GET`, `HEAD` from the app's origin only
(`APP_BASE_URL`; plus `https://*.<domain>` once a domain is attached), allowed header `content-type`, exposes `ETag`,
max age 3000 s. See `docs/backend/deploy.md`. Staging's bucket deletes every file 30 days after upload
(`files_expire_after_days`), documents included.

## Data imports (Prompt 10; PRD CORE-4)

The onboarding team loads a school's existing data from a spreadsheet. Kinds now: **students with their guardians** (one
sheet), **staff**, **opening fee balances** (Prompt 16; see "Fees") and **last year's marks** (Prompt 25; see "Exams and marks
entry"). The contract is `shared/imports.ts` (kinds, fields, header aliases, the template, API types), the
rules `shared/import-rules.ts` (pure, unit-tested), the server `src/imports/*` and `src/routes/imports.ts`, the app
`src/pages/admin/imports/ServerImportDialog.tsx` (the Students list's Import dialog in an API session, and the Staff
list's new Import button; a dev-switcher session keeps the demo's sample-file dialog unchanged).

**Flow.** Download the template → upload a CSV or XLSX (a signed PUT to the file store, like documents: S3 on staging,
local files in development; key `schools/<school>/imports/<batch>/<file>`) → **inspect** (read the header row, propose a
column per field: `matchColumns`, by normalised header names and aliases such as "Adm No", "Std", "Div", "DOB", "Parent
Mobile") → **dry run** (`validate`: apply the mapping, check every row, match the school's records, find duplicates) →
**report** (per-row problems with the row number and the file's own column name, `GET .../report` as CSV) →
**commit** (one transaction, one `import_batches` row) → **undo**.

| Endpoint (under `/api/v1`, per kind) | What                                                                                                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /imports/:kind`                 | the kind's 10 latest batches, newest first, with `undo` for committed ones                                                                            |
| `POST /imports/:kind`                | `{ fileName, contentType, sizeBytes }` (CSV or XLSX, ≤ 5 MB) → 201 `{ batch, upload }` (a 15-minute signed PUT)                                       |
| `GET /imports/:kind/:id`             | the batch: `status`, `columns`, `mapping`, `counts`, `progress`, `problem`, `created`, `undo`                                                         |
| `POST /imports/:kind/:id/uploaded`   | the file is up (checked with `head`: size and type as described) → inspect                                                                            |
| `POST /imports/:kind/:id/validate`   | `{ mapping }` (field → column index or null) → the dry run; 400 with `details` when the mapping misses a required field or uses a column twice        |
| `GET /imports/:kind/:id/rows`        | `?filter=all` or `errors`, `page`, `limit` (≤ 500): each row's `status` (`new`, `existing`, `error`), `cells` (what the file said), `errors`, `notes` |
| `GET /imports/:kind/:id/report`      | `{ fileName, csv }`: Row, Column, Value, Problem; a cell starting with `= + - @` gets a leading apostrophe (CSV injection)                            |
| `POST /imports/:kind/:id/commit`     | writes the rows that were new in the dry run and still are                                                                                            |
| `POST /imports/:kind/:id/undo`       | deletes what the commit created, if nothing depends on it (409 with `details.reasons` otherwise)                                                      |

- **Who:** `students.edit` for students, `hr.edit` for staff, whole-school roles only (`scope: 'school-only'`); by default
  the admin (students, staff) and the accountant (staff). A student import also needs `guardian_phones` (its rows and
  report show guardians' numbers). Pay (`basicPay` → `salaries`) is hidden from roles without the flag (rows, report,
  the column's sample), and they can't map or commit a pay column (403). Every write is idempotent (`Idempotency-Key`)
  and audited: `import.create`, `import.commit` (counts per table), `import.undo` (rows deleted per table); never the
  file's name, which can name a person. A role without `salaries` sees no pay at all: pay problems lose their value and
  wording, and only columns matched to a non-pay field show their first value.
- **Steps** move the batch `uploading → inspecting → mapped → validating → validated → committing → committed → undone`
  (`failed`: the file can't be read). A route claims a step with a conditional UPDATE; small work runs in the request
  (CSV files ≤ 64 KB, commits ≤ 300 rows: 200; an XLSX is always read by the job, since its compressed size says little
  about the work), larger work on the `import-batch` pg-boss queue (202; the job is enqueued in
  the claim's transaction, its payload the batch id only), and the app polls `GET .../:id` (with `progress` while the job
  runs). With no job queue running, the work runs in the request. A step that fails puts the batch back (dry run →
  `mapped`, commit → `validated`, unreadable file → `failed`) with the reason in `problem`; it never throws to pg-boss,
  so a step that would fail the same way isn't retried. A step with no sign of life for 15 minutes (its job died for
  good) counts as stuck, and the request that starts that step starts it again. Every step runs under `pg_advisory_xact_lock` on the batch.
- **Rules** (shared, unit-tested): Indian dates (`05/06/2012`, `5-6-12`, `05.06.2012`, `5 Jun 2012`, `June 5, 2012`,
  ISO, Excel serials; month-first dates are explained, not guessed), mobiles (any Indian format → E.164; numbers Excel
  shortened to `9.84502E+09` are explained), gender words, rupees to paise, class and section in one column or two
  (`10-A`, `X-A`, `Class 10 - A`, `10th A`, `LKG A`) matched against **this year's** sections. Duplicates inside the
  file (admission number, APAAR ID, roll number in a section, the same name and date of birth; staff: employee id,
  mobile, email) flag every row involved. Against the school's records: the same admission number for the same student
  (name and date of birth) is `existing` and left alone, any other clash an error; a guardian with the same name and
  number already on file is linked, not created again, and siblings in the file share one guardian. A student row
  matching a student on file by name and date of birth under another admission number, or none, is an error naming
  that student (the same child imported twice or renumbered, or a namesake: the person importing decides); a staff row
  without an employee id matching someone by name and joining date is `existing`. So a sheet imported twice never adds
  its people again. Numbers with a run of more than 15 digits are refused (the series counts in plain numbers). Blank admission
  numbers, employee ids and roll numbers take the next in the school's series at commit.
- **The commit checks again.** In its own transaction, under the `people.students` / `people.staff` series lock, it
  re-runs the rules over the stored rows against the records as they are then; if a row the dry run passed no longer
  passes (someone added a student with that admission number meanwhile), nothing is written and the batch goes back to
  `mapped` ("Records changed since the check … Check the file again."). Rows the dry run flagged are never written,
  even if they would pass now. Unique and foreign keys stay the last guard (same message).
- **Undo, and what "depends on the batch" means** (`src/imports/undo.ts`). `import_records` lists every row the commit
  created (`entity_table`, `entity_id`, and for `student_guardians` the guardian in `related_id`). The undo is refused
  while (1) any row anywhere refers to one of them, other than the batch's own rows: every foreign key into those
  tables is found from `pg_constraint`, so a later module's tables (attendance, fee entries, marks) are covered without a
  code change. Today that means an office note, health record or document; a move to another section (a new
  enrolment); a guardian also linked to a student from elsewhere (a later import); a class teacher, a reporting line, a
  document or an invite for imported staff; a parent who has signed in with an imported guardian's number (sign-in links
  by phone, so this is checked by name in `src/auth/users.ts`). Or (2) one of them was edited after the commit,
  links included (0010 gives `student_guardians` an `updated_at`) (`updated_at >
committed_at`, compared in SQL, to the microsecond). The undo locks the records (`FOR UPDATE`) before checking,
  deletes children first, clears the batch's records and marks it `undone`; an undone batch can be checked and
  committed again. The foreign keys are the last guard.
- **Reading files** (`src/imports/csv.ts`, `xlsx.ts`), **no new dependency**: CSV per RFC 4180 (quotes, line breaks in
  quotes, `,` `;` or tab, UTF-8, UTF-16 with a BOM, Windows-1252), one pass. XLSX: the ZIP's central directory read by
  hand and each part inflated with Node's `zlib.inflateRawSync` with `maxOutputLength` equal to the size it declares
  (≤ 16 MB a part, 24 MB in all, and at most 20,000 `<row>` elements scanned, blank ones included), so a zip bomb (a part that inflates past what it says, or past the budget) is refused
  as damaged; encrypted parts, ZIP64, more than 2,000 parts, old `.xls` files and any `<!DOCTYPE` or `<!ENTITY` are
  refused. The XML is scanned with `indexOf` inside bounded slices (linear whatever the markup; tested on hostile
  input), reading only the workbook, its relationships, the first visible sheet and the shared strings; formulas are
  never evaluated (a cell's stored value is used). Limits for both: 5 MB, 5,000 data rows, 60 columns, 500 characters
  a cell.

**Migration 0010** (`0010_imports.sql`, after 0008_onboarding and 0009_platform_enrolment) adds `import_batches` (kind, status,
file, mapping, counts, progress, problem, who and when for each step; `kind` already allows `opening_balances` and
`marks`, and `params` holds a kind's own options), `import_rows` (each row's verdict, replaced by every dry run) and
`import_records` (what a commit created, by table), and an `updated_at` (with its trigger) on `student_guardians`. School tables with forced RLS, `school_id`-leading keys, composite
foreign keys to their batch, covered by the leak suite (fixture rows for both schools). `app_user` may delete rows (dry
runs replace them, an undo clears the records, the seed's `--reset` deletes a school's); no route deletes a batch.
**Run `npm run db:migrate`** after pulling: it applies 0010 and creates the `import-batch` queue (until then the app
works imports in the request).

**Later kinds** (last year's marks in Prompt 25) add a kind definition in `shared/imports.ts`, its rules in `shared/`,
a `KINDS` entry (`check` and `write`) in `src/imports/steps.ts` and their tables in `UNDOABLE_TABLES`; no change to the
import tables. Opening balances (Prompt 16) did exactly that (`shared/opening-balance-rules.ts`,
`src/imports/opening-balances.ts`); being ledger entries, their undo writes reversals instead of deleting (the routes
branch on the kind, and `deleteRecords` refuses an append-only table). A kind's `check` gets the batch (its id and who
commits it) for the records that carry them.

**Trying it locally:** `docs/backend/import-samples/README.md` (ports, sign-in, and sample sheets with deliberate
errors).

## Attendance registers (Prompt 13; PRD ATT-1, ATT-2, ATT-3)

A teacher's registers: the morning (daily) register and period registers, under `/api/v1/attendance/registers`. The
contract and the pure rules (the pre-fill, counts, roster checks, correction diffs) are `shared/attendance.ts`; the
route is `src/routes/attendance.ts` (zod schemas in `attendance-schemas.ts`), and queries live in `src/attendance/*`,
which take a `SchoolScope`.

| Endpoint                                     | Permission                | What                                                                                                                                                                                                                      |
| -------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /attendance/registers/open`             | `attendance.view` + scope | `sectionId`, `date`, `period` (omit for the morning register): the roster on that date (roll order), the register if submitted, the morning register's marks (period registers), approved leave and `prefill` per student |
| `GET /attendance/registers`                  | `attendance.view` + scope | `Page<ApiRegisterSummary>` from `from` to `to` (≤ 400 days), optional `sectionId`, newest first, with counts and the number of corrections                                                                                |
| `GET /attendance/registers/:id`              | `attendance.view` + scope | `ApiRegister`: marks and corrections (oldest first)                                                                                                                                                                       |
| `POST /attendance/registers`                 | `attendance.edit` + scope | submit `{ sectionId, date, period \| null, marks }`: every student on the roster once; 201 `ApiRegister`, audited `attendance.submit`                                                                                     |
| `POST /attendance/registers/:id/corrections` | `attendance.edit` + scope | `{ reason, marks }`: changes the named marks, records a correction (who, when, from → to, why); audited `attendance.correct`                                                                                              |

- **Pre-fill (ATT-2)** (`startingStatus`, shared with the app's MarkAttendance): this register's mark, then approved
  leave, then the morning register's absence or leave carried into a period register, then present. **Approved
  leave is a seam** (`src/attendance/leave.ts`): student leave moves to the API in Prompt 14, so the server's source
  answers none until then; the app adds the leave it still keeps on the mock store (the demo school only).
- **Submitted once (ATT-1).** `attendance_registers_one_per_slot` (`UNIQUE NULLS NOT DISTINCT (school, section,
date, period)`) refuses a second register for the slot: the loser gets `409 conflict` with `details.reason =
'already_submitted'`, `registerId`, `markedBy` and `markedAt`. A resend of the same submission (same person, same
  `Idempotency-Key`) gets the first answer: from the key store within 24 hours (`Idempotent-Replayed: true`), and
  after that from the key kept on the register (`submission_key`, 200 with the same register); the same key for a
  different register is `422 idempotency_key_reused`. Two submissions at once: exactly one wins.
- **Checks:** the date has come (IST, the injected clock) and falls in the section's academic year; the period is
  in the bell schedule; the marks cover the section's roster on that date exactly (`400` with
  `details.reason = 'roster_mismatch'`, `missing`, `extra`, `duplicate`). A correction changes students on the
  register only, each once, needs a reason (≤ 200 characters) and must change something.
- **Scope:** a teacher (own sections) marks and reads every register of her class-teacher sections. Elsewhere, by
  Prompt 12's timetable (`src/attendance/teaching.ts`), she marks and corrects the period register of a period she
  takes: her lesson on that weekday, today only (the timetable has no history; the demo school, on its fixed date,
  is exempt), unless someone covers it for her that day, or a period she covers on its date (`substitutions`). She
  reads the period registers of sections she teaches (without the morning marks unless she may mark the period),
  the periods she covered and the registers she submitted. The
  morning register stays the class teacher's. Other modules' scopes are unchanged (`Principal.sectionIds` is still
  her class-teacher sections). A scoped role gets 403 for a section or register outside its scope whether or not it
  exists; whole-school roles get 404 for a missing one; parents see no registers (Prompt 14 gives them their
  children's days).
- **Today for real schools:** `GET /me` returns `today` (the server's IST date) and `now` (its clock); the app keeps
  the clock skew (`serverSkewMs`, not persisted), so attendance and the timetable use the server's day, not a wrong
  phone clock. The demo keeps the mock's 10 September 2026.
- **Opening her own register elsewhere** also returns that section's morning marks (the pre-fill needs them), though
  she can't open that morning register itself.
- **Corrections of an earlier day are locked:** a register dated before today (IST, the injected clock) is a `locked`
  record for `can()`, so only a role that may also approve attendance (the admin) corrects it; a teacher corrects
  today's only, as the app's "Edit (today only)". The demo school is exempt: it runs on the mock's fixed date.
- **Idempotent replays and scope.** `idempotent()` now counts a replay as the original run's scope check
  (`src/http/idempotency.ts`): the stored answer is the same person's, produced after the check. Before, the
  permission gate refused every replay for a scoped role with a 500, which would have broken a teacher's resend. The
  request hash now includes a school session's active role, so a request first run as admin never replays for the
  same person as teacher (a key in flight across this deploy answers `422 idempotency_key_reused` once).
- **Migration 0013** (`0013_attendance.sql`; numbered at merge) adds `attendance_registers` (who submitted: their
  account, their staff record and their name as it was), `attendance_marks` (one per student per register; `app_user`
  may update only `status`) and `attendance_corrections` (append-only: no UPDATE for anyone; the changes as
  `[{ studentId, from, to }]`), school tables with forced RLS, `school_id`-leading indexes for each foreign key and
  for the date (`(school_id, register_date)`), covered by the leak suite. `app_user` has DELETE only for the seed's
  `--reset`; no route deletes. It also replaces `reset_training_sandbox` so a sandbox's reset deletes its attendance
  before the students it refers to.
- **Seed:** Aarambh's registers come from the mock (`npm run seed:export`): 60 school days of morning registers for
  the four sections, today's (10-A 8:55, 9-B 8:50, 8-A 9:02, 6-B 9:10; Ananya absent, Kiara Agarwal on leave, the
  three absent-streak students absent), and Priya's P2 9-B (9:20) and P3 8-A (10:05): 246 registers, 9,840 marks.
  The mock's history has no times, so each section's history takes the time its class teacher marked today. A
  re-seed keeps the registers and marks it finds (no UPDATE on registers; a corrected mark stays corrected) and adds
  missing ones; `--reset` deletes all three
  tables first.

## Attendance for the office and the parents (Prompt 14; PRD ATT-4, ATT-5, ATT-6)

The console's attendance, the parent's days and leave, and staff check-ins. The contract and the pure rules (the
daily view's `latestOfDay`, `attendancePercent`, `sectionsMarked`, leave dates, `checkInStatus`) are
`shared/attendance-office.ts`; routes `src/routes/attendance-office.ts`, `attendance-leave.ts` and
`staff-attendance.ts` (zod schemas in `attendance-office-schemas.ts`); queries in `src/attendance/daily.ts`,
`office.ts`, `leave.ts` and `staff-days.ts`, which take a `SchoolScope`.

| Endpoint                                                | Permission                           | What                                                                                                                                    |
| ------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /attendance/overview?date=`                        | `attendance.view`, whole school      | every section this year: class teacher, roster size, morning register or head count; and who is absent in the daily view                |
| `GET /attendance/sections/:id/month?month=`             | `attendance.view` + scope            | the monthly register: the month's roster, each student's day, approved leave overlapping                                                |
| `GET /attendance/students/:id/days?from=&to=`           | `attendance.view` + scope            | a student's days (≤ 400): a parent's own children, a teacher's class-teacher sections                                                   |
| `PUT /attendance/headcounts`                            | `attendance.edit` + scope            | `{ sectionId, date, present, total }` for a section with no roster that day; a re-count replaces it; audited `attendance.headcount`     |
| `GET /attendance/corrections?from=&to=`                 | `attendance.view`, whole school      | `Page<ApiCorrectionEntry>`: each correction with its register and students, newest first                                                |
| `GET /attendance/leave`                                 | `attendance.view` + scope            | requests (`studentId`, `status`), newest first: a parent's children's, a teacher's class's                                              |
| `POST /attendance/leave`                                | `attendance.leave.apply` (parents)   | `{ studentId, from, to, reason, note? }` for an own child: pending, 201; audited `student_leave.apply` (the note is redacted)           |
| `POST /attendance/leave/:id/decision`                   | `attendance.leave.decide` (teachers) | `{ decision: approved \| declined }`, the class teacher of the student's section only, once (409 after); audited `student_leave.decide` |
| `GET /attendance/staff-days?from=&to=&staffId=`         | `attendance.view`, whole school      | staff days (≤ 62 days for everyone, ≤ 400 for one person)                                                                               |
| `GET /attendance/staff-days/me?from=&to=`               | `attendance.checkin`                 | the signed-in person's own days                                                                                                         |
| `POST /attendance/staff-days/me/check-in`, `/check-out` | `attendance.checkin`                 | `{ date }`: today (IST) only, at the server's time; late after the first bell; once each (409); audited                                 |
| `PUT /attendance/staff-days/:staffId/:date`             | `attendance.edit`, whole school      | the office's manual entry `{ status, checkIn?, checkOut?, reason }`, replacing the day; audited `staff_attendance.manual_entry`         |

- **The daily view (ATT-5):** a student's day is the latest register of that day, the highest period's, else the
  morning register's (`DISTINCT ON … ORDER BY period DESC NULLS LAST`; the app uses the same rule on the mock). So a
  period absence marked by Priya makes the day absent on the parent's Home.
- **"Sections marked" (ATT-4)** is one rule, `sectionsMarked`: a section counts once its morning register or its head
  count for the day is in. The overview reports both in one read, and the console's Today, the dashboard and the
  principal's screens all count from it, so the number is exactly the registers'.
- **Marking on a teacher's behalf** uses Prompt 13's register endpoints with the office's own scope (the admin is a
  whole-school role): the register and its `attendance.submit` / `attendance.correct` entries name the admin, and the
  absent alert (Prompt 15) is queued on the same path as a teacher's.
- **Head counts** are for sections with no students on School OS that day (409 `has_roster` otherwise); the date has
  come and is in the section's year.
- **Student leave:** `attendance.leave.apply` (parents, own children; also needs Attendance view) and
  `attendance.leave.decide` (teachers, scoped to her class-teacher sections; also needs Attendance edit) are fixed
  actions. A request spans at most 32 days, from up to 60 days back (explaining an absence) to 90 days ahead (the demo
  school, on its fixed date, checks only the range), and may not overlap the child's pending or approved request (409).
  **Approved leave pre-fills registers** (ATT-2): `src/attendance/leave.ts` `approvedLeave` is Prompt 13's seam,
  now a query. Deciding notifies nobody yet (TODO for Prompt 21's messaging).
- **Check-in rules:** a real school checks in for today only (the demo school, any day up to today); the time is the
  server's IST clock; after the school's first bell (else 08:30) is late; a day the office recorded as leave refuses a
  check-in; check-out needs a check-in and happens once. Someone without a staff record here gets 403.
- **Migration 0015** adds `section_headcounts` (one per section and day), `student_leave_requests` (pending → approved
  or declined, with who and when) and `staff_attendance` (one per person and day; source app, device or manual with a
  reason), school tables with forced RLS, `school_id`-leading indexes and grants limited to the columns a write
  changes, covered by the leak suite (`leak/attendance-fixture.ts`). It lets `attendance_corrections.corrected_by` be
  null when a staff record is named (the seed's history), and replaces `reset_training_sandbox` (0014's version) so a
  sandbox reset deletes the three tables too. The seed's `--reset` and the demo reset delete them (`RESET_ORDER`).
- **Seed:** the rest of Aarambh's sections (32 in all; the 28 outside the sample four have no students), today's head
  counts for 26 of them (9-C and 3-B still unmarked: 30 of 32 marked), the mock's four corrections, its three leave
  requests (Rahul's approved 27 Aug and pending 12 Aug, Kiara's approved 10–11 Sep) and 61 days of check-ins for the 36
  staff (Priya's today from the app at 8:21). A re-seed keeps what it finds.

## Fees: setup, accounts and the ledger (Prompt 16; PRD FEE-1, FEE-2, CORE-4)

The fee structures behind Fees → Structure, an account for every enrolled student, and the append-only ledger every
later fee prompt (the counter, concessions, online payment, reports) writes to. The contract is `shared/fee-setup.ts`;
the money rules are `shared/fee-ledger.ts` (pure, unit-tested); routes `src/routes/fees.ts` (zod schemas in
`fees-schemas.ts`); queries `src/fees/setup.ts` and `src/fees/accounts.ts`, which take a `SchoolScope`. Amounts are
integer paise everywhere (bigint columns with CHECKs, at most ₹1 crore an amount).

| Endpoint                              | Permission                                | What                                                                                                                                                      |
| ------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /fees/setup?year=`               | `finance.view`, whole school              | `ApiFeeSetup`: every class with a section this year and its latest structure, last year's heads, route fees with riders, one-time heads, the sibling rule |
| `PUT /fees/structures/:classId`       | `finance.edit`, whole school              | `{ baseVersion, heads, instalments?, copiedFrom? }` → a new version (409 when `baseVersion` isn't the current one); audited                               |
| `PUT /fees/route-fees/:id`            | `finance.edit`, whole school              | `{ amountPaise }`; audited `route_fee.update`                                                                                                             |
| `POST /fees/accounts/generate`        | `finance.edit`, whole school              | `{ classId? }` → `{ created, existing, siblingDiscounts, missingStructure }`; audited `fee_accounts.generate`                                             |
| `GET /fees/accounts/:studentId?year=` | `finance.view` + `fee_dues`, whole school | `ApiFeeAccount`: heads, concessions, instalments with what is paid and due, the balance and the ledger, read from the ledger every time                   |

On the Structure tab (an API session, `finance.edit`): inline edits, "Add head", the instalment plan's Edit (a new
version; a class with no structure yet keeps the plan until its first head is saved), "Copy from previous year",
"Generate fee accounts" and "Import opening balances" (once accounts exist). By default the accountant edits (Finance
view, edit, approve), the admin and the principal read; teachers and parents
get 403 (parents' own fee screen is Prompt 20). Every write is one transaction with an `Idempotency-Key` and its audit
entry (`fee_structure.update`, `fee_structure.copy`, `route_fee.update`, `fee_accounts.generate`).

- **Structures are versioned per year and class.** An edit never changes a version: it writes the next one (every head
  and the instalment plan copied, the change applied; the plan is kept unless the body sends one, and a class's first
  structure must). An account names the version it was made from and its charges are already in the ledger, so
  **changes apply to new accounts only** by construction. "Copy from previous year" is the same write with
  `copiedFrom` (only the year before is accepted), recorded on the version (`source = 'copy_previous_year'`). Checks: at
  most one tuition and one transport head, names unique, instalments falling due one after another within the year.
- **Route fees** (`route_fees`) are a simple route → annual amount table for the year (the transport module stays
  v1.1); `student_routes` says who rides which route this year (the demo's from the mock; a real school's assignments
  arrive with transport or onboarding). A route's fee changes in place (audited); accounts keep the transport fee they
  were made with (`fee_accounts.transport_paise`).
- **Generating accounts** (`generateAccounts`): every student with an active enrolment this year and no account gets one
  from their class's latest structure: transport only for bus users, at their route's fee; the **sibling rule**
  (`concession_rules` keyed `sibling`, versioned per year, set per school: 10% of tuition capped at ₹3,000 for the demo)
  for every child of a family but the eldest (a family is the students linked through any shared guardian; the eldest
  is the earliest date of birth, then the higher class, then the admission number). The annual fee after concessions is
  split into ₹100 parts with the rest on the last instalment (Ananya: ₹45,000 is three terms of ₹15,000); annual and
  one-time heads go with the first. The ledger gets one `charge` per instalment and each concession's share of each
  instalment (`concession`, naming its rule version), adding up to the heads, and the concessions to the concessions, to
  the paisa. A class without a structure is reported (`missingStructure`) and its students get none. Serialised per
  school; the one-account-per-student-per-year key is the last guard.
- **The ledger** (`ledger_entries`) is **append-only**: statement-level triggers refuse UPDATE and TRUNCATE and a
  row-level trigger refuses DELETE, for every role including the owner and superusers, `ENABLE ALWAYS` (so
  `session_replication_role = replica` doesn't skip them); `app_user` has no UPDATE grant. Types: `charge`,
  `concession`, `opening_balance` (imported, below), `imported_payment` (a payment made before School OS, loaded with a
  school's records; **never a receipt**: receipts are Prompt 17's gapless series), and `reversal`, which names the entry
  it cancels: a composite foreign key ties it to the same account, the exact amount and the entry's type (never a
  reversal: a reversal is never reversed), a CHECK makes it the opposite sign with a reason, and a unique key lets an
  entry be reversed once. A charge's or concession's instalment must belong to its account's structure (a composite
  key through `structure_id`). `entry_no` (an identity, assigned at insert) is the order entries went in. **There is no balance column anywhere**: a
  balance is the sum of the account's entries. `allocateLedger` reads an account back: reversals cancel their entry;
  credits (payments, advances) go to the oldest dues first (an opening balance is the oldest); it checks its own figures
  against the sum of the ledger before answering (a property test runs it over generated ledgers).
- **Every fee table is a financial record.** The ledger's row-level DELETE guard is on all nine fee tables (structures,
  heads, instalments, routes, riders, one-time heads, rules, accounts), and TRUNCATE is refused on each. So in a live
  school nothing here is ever deleted: a later "change route" (transport) or "remove a one-time head" needs end-dated or
  versioned rows, not DELETE.
- **The one bypass of append-only, and the resets.** A DELETE of a ledger (or other fee) row is allowed only when the transaction has
  set `app.ledger_purge` to that row's school and the school is the demo school, a training sandbox or a draft school
  that hasn't started setup (fee data that isn't real money). The seed's `--reset` and the platform's demo reset
  (`deleteSchoolRows` in `src/db/seed/load.ts`) set it for the fee tables alone (from the ledger to the rules, in that order), transaction-locally, and clear it;
  `reset_training_sandbox` does the same inside the database (0017 replaces 0015's version; 0016_messaging did not replace it). A source scan
  (`school-setting.test.ts`) keeps the setting to the seed's reset. Any role can set a custom setting, so the flag only
  stops accidents; the school check is the guarantee: a school in setup, UAT, handover, live, suspended or offboarded
  never loses a ledger row (a reset of such a school fails and rolls back whole). DDL (dropping a trigger) stays
  possible for the owner, `migrator`, as for `audit_log`: migrations are reviewed.
- **Writers lock the accounts they add to** (`lockAccounts`: advisory locks per account in id order, one statement; `app_user` has no
  UPDATE on `fee_accounts`, so no row locks): the opening-balance import and its undo, the counter and receipt
  cancellations (Prompt 17), and concessions and refunds (Prompt 18) must too, so a check made on an account still holds when the entries go in.
- **Opening balances** are an import kind on Prompt 10's tooling (`opening_balances`: `finance.edit` plus the
  `fee_dues` field rule; see "Data imports"): admission number (required), student name (checked when given), the
  amount (₹; a minus sign, brackets or "Cr" for an advance held), as of (default today), a note. One live opening balance
  per student: the same amount again is `existing`, a different one an error ("undo that import first"). Students need
  a fee account this year (generate accounts first). The commit writes one `opening_balance` entry per row on the
  student's account, tagged with the batch. **Undo writes reversals, never deletes** ("Opening balance import undone"),
  and only while nothing depends on the batch: no other entry on any of its accounts since the commit (a payment, a
  concession, a charge: any entry with a higher `entry_no` than the batch's, so a writer whose transaction began before the
  commit still counts) and none of its entries already reversed. "Existing" needs the same amount and the same date. An undone batch can be checked and committed again.
- **Migration 0017** (`0017_fees.sql`) adds `fee_structures`, `fee_heads`, `instalments`,
  `route_fees`, `student_routes`, `one_time_heads`, `concession_rules`, `fee_accounts` and `ledger_entries`, school
  tables with forced RLS, `school_id`-leading indexes for every foreign key, grants limited to what the code does (only
  `route_fees.amount_paise` is ever updated), covered by the leak suite (`leak/fees-fixture.ts`). The seed's `--reset`,
  the demo reset and `reset_training_sandbox` delete them.
- **Seed:** Aarambh's fees come from the mock (`npm run seed:export`): Classes 1–10 this year and last (for "Copy from
  previous year"), six routes with their 77 riders, the two one-time heads, the five concession rules (the sibling rule
  10% of tuition capped at ₹3,000), and an account for each of the 160 students through `generateAccounts` itself, with
  the three merit scholarships approved when the year opened; then the mock's 335 payments as `imported_payment`
  entries ("Term 1 · paid before School OS"). Rahul: ₹60,000 a year, ₹40,000 paid (Terms 1 and 2), ₹20,000 due on
  15 Sep; Ananya: ₹45,000 after the ₹3,000 sibling discount. `scripts/seed/fee-figures.ts` (run by the export test)
  checks that the rules give all 160 accounts exactly the mock's figures; `seed.test.ts` checks the database's. A
  re-seed adds only what is missing (a structure, rule or route fee the school changed stays).

## Fees: the counter, gapless receipts and day-end (Prompt 17; PRD FEE-2, FEE-3, FEE-4, FEE-5)

Collecting fees at the counter, receipts numbered without gaps, cancelling a receipt, closing the day and matching bank
deposits. The contract is `shared/fee-counter.ts` (with `dayTotals`, the one sum of a day the app and the API share);
the money rules `shared/fee-ledger.ts` (`allocatePayment`); routes `src/routes/fees-counter.ts`; queries
`src/fees/counter.ts` and `src/fees/day-end.ts`.

| Endpoint                                | Permission                              | What                                                                                                                |
| --------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `POST /fees/counter/collect`            | `finance.edit`, whole school            | `{ studentId, amountPaise, mode, reference?, bank?, remarks? }` → `ApiReceipt` (201); audited `fee_payment.collect` |
| `GET /fees/receipts/:id`                | `finance.view` (a parent: own children) | `ApiReceipt`; `balanceAfterPaise` needs the `fee_dues` field rule; someone else's is 404                            |
| `POST /fees/receipts/:id/cancel`        | `finance.approve`, whole school         | `{ reason }` (5–500 characters) → the receipt, cancelled; 409 when it already is; audited `fee_receipt.cancel`      |
| `GET /fees/day-end?date=`               | `finance.view`, whole school            | `ApiDayEnd`: the day's receipts (cancelled ones marked), totals by mode, expected cash; frozen once closed          |
| `POST /fees/day-end/close`              | `finance.edit`, whole school            | closes today's counter → `ApiDayEnd`; 409 when already closed; audited `day.close`                                  |
| `GET /fees/day-closings?before=&limit=` | `finance.view`, whole school            | `ApiClosingsPage`: closings newest first with their bank deposits                                                   |
| `POST /fees/day-closings/:id/deposits`  | `finance.edit`, whole school            | `{ depositedOn, amountPaise, reference, note? }` → the closing (201); audited `bank_deposit.record`                 |

By default the accountant collects, closes and records deposits (Finance view, edit, approve) and may cancel; the
principal (view, approve) may cancel but not collect; the admin (view) sees the counter and day-end only. Since this
prompt `GET /fees/accounts/:studentId` is also open to a parent for their own children (with `payments`, and each
instalment's `receiptNo`), so the parent portal shows what the counter collected.

- **Collecting is one transaction** (`collectPayment`): a replayed `Idempotency-Key` finds its first payment (the key is
  also kept on `fee_payments`, unique per school, so a retry after the 24-hour key store has forgotten it still finds
  the payment and takes no money twice); the counter day's advisory lock, shared (closing takes it exclusively), then
  "is today closed?" (409 `counter_closed`); the student's account this year, locked with `lockAccounts`, read with
  `allocateLedger`; the amount split over the oldest dues first (`allocatePayment`: a brought-forward balance, then the
  instalments by due date; "(part)" when it doesn't finish one); more than the account owes is held as credit (since
  Prompt 18: an "Advance (credit)" part; it was refused before); then the receipt number, last; then the payment, its receipt and one
  `payment` ledger entry per due it paid. The day is always the server's IST date: money records never take a date
  from the browser (the demo school included).
- **Gapless receipt numbers.** The series is `number_series` (migration 0008: one row per school, kind and financial
  year, the next number to give; this prompt uses it rather than a second counter table). The counter inserts the
  financial year's row if missing (`ON CONFLICT DO NOTHING`, opening it at 1), takes it `FOR UPDATE`, and moves it one
  step, inside the payment's transaction, so the row stays locked until commit: two collections never get one number,
  and a collection that fails after taking a number (any error, anywhere before commit) rolls the increment back. The
  financial year is the payment day's April–March year (31 March is `AY26-…`, 1 April opens `AY27-0001`); the format is
  `schools.number_formats.receipt` (`AY{YY}-{SEQ4}`). Tested with 20 collections at once, six of them failing inside
  their transaction (three refused, three rolled back after taking a number): the rest are consecutive.
- **Who may change a series:** `app_user` has `UPDATE (next_value)` only, and a trigger (`ENABLE ALWAYS`, every role)
  lets a row move exactly one step forward and nothing else change: no rewind (a number reissued), no skip. A series
  `app_user` opens starts at 1, unless the school is the demo, a sandbox or a draft school (a restrictive RLS policy):
  the demo's seed continues the mock's series (`fees.receiptSeries` in the seed file: the mock's last receipt was
  AY26-0335, so the counter's first is AY26-0336). Series rows are never deleted, by resets either.
- **Cancelling a receipt** (`cancelReceipt`, Finance approve and a reason): a `fee_receipt_cancellations` row and, in the
  same transaction under the account's lock, one `reversal` entry per payment entry (the reason on each). The balance is
  back where it was (the sum of the ledger), the receipt stays, shown as cancelled (in the dialog, the day's list and
  the print page), and its number is spent. Money that came later moves to the older due it now finds open (credits
  always go to the oldest dues first). A receipt is cancelled once (a unique key; a second is 409).
- **Day-end** (`closeDay`): the receipts issued today that aren't cancelled, by mode (`dayTotals`): expected cash,
  cheques and DDs to deposit, digital. Closing writes a `day_closings` row with those totals frozen; its existence locks
  the counter for the day. The deposit slip is the closing's (`DS-YYMMDD`). A cheque or DD is "received" (pending
  clearance) until its day closes, then "in clearing" (it went to the bank); recording clearance or a bounce is later
  work (a bounce cancels the receipt, with its reason). A cancellation after the day closed doesn't change the frozen
  totals.
- **Bank deposits** (`recordDeposit`) are matched to a closing: dated from the closing's day to today, and never more in
  all than the closing had to deposit (cash plus cheques and DDs); serialised per closing.
- **Append-only, like the ledger.** No state is ever updated: cancelled, closed and deposited are rows of their own, so
  `fee_payments`, `fee_receipts`, `fee_receipt_cancellations`, `day_closings` and `bank_deposits` refuse UPDATE and
  TRUNCATE (statement-level triggers) and DELETE (0017's row guard, with the same purge bypass for the demo, a sandbox or
  a draft school), all `ENABLE ALWAYS`; `app_user` has SELECT, INSERT and DELETE (for the resets) only.
- **Migration 0019** (`0019_counter.sql`; 0018 is the circulars branch's) adds the five tables (forced RLS,
  `school_id`-leading indexes for every foreign key, leak-suite fixture rows), the ledger's `payment` type and
  `payment_id` (a composite key to the payment of the same account), the counter's grant, trigger and policies on
  `number_series`, and replaces `reset_training_sandbox` (0017's, plus the counter's tables). The seed's `--reset`, the
  demo reset and the sandbox reset delete the counter's records after the ledger and before the accounts.
- **In the app** (`src/data/fees/counter-*.ts`): the Counter, Day-end, the receipt dialog (with "Cancel receipt" for
  Finance approve), the print page and the parent's Home and Fees read the API in an API session; see
  `docs/backend/ui-migration-pattern.md`.

## Fees: concessions, late fees, credits and refunds (Prompt 18; PRD FEE-6, FEE-7)

The fee cases the office deals with every week. The contract is `shared/fee-concessions.ts`; the money rules
`shared/fee-adjustments.ts` (`allocateConcession`, `lateFeeCharges`) and `shared/fee-ledger.ts` (`allocateLedger`,
`allocatePayment`); routes `src/routes/fees-concessions.ts`; queries `src/fees/concessions.ts`, `late-fees.ts`,
`late-fee-job.ts` and `refunds.ts`.

| Endpoint                                     | Permission                      | What                                                                                                                      |
| -------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `GET /fees/concessions`                      | `finance.view`, whole school    | `ApiConcessions`: the rules (latest versions), the requests (pending first) and the register, this year                   |
| `POST /fees/concessions/requests`            | `finance.edit`, whole school    | `{ studentId, ruleKey, amountPaise?, reason }` → the request (201), waiting; audited `concession.request`                 |
| `POST /fees/concessions/requests/:id/decide` | `finance.approve`, whole school | `{ decision, note? }`; approving takes it off the unpaid instalments, latest first; audited `concession.approve`/`reject` |
| `PUT /fees/concession-rules/:key/active`     | `finance.edit`, whole school    | `{ active }` → the rule's next version (unchanged when it already is); audited `concession_rule.update`                   |
| `GET /fees/late-fee-rule`                    | `finance.view`, whole school    | `ApiLateFeeRule` or null                                                                                                  |
| `PUT /fees/late-fee-rule`                    | `finance.edit`, whole school    | `{ baseVersion, kind, amountPaise?, percentBp?, per, graceDays, capPaise?, active }` → next version; audited              |
| `POST /fees/late-fees/run`                   | `finance.edit`, whole school    | today's late fees for the school now (what the daily job does; a second run charges nothing); audited `late_fees.charge`  |
| `GET /fees/refunds?status=`                  | `finance.view`, whole school    | `ApiRefund[]` this year, waiting first                                                                                    |
| `POST /fees/refunds`                         | `finance.edit`, whole school    | `{ receiptId, amountPaise, mode, reference?, reason }` → the refund (201), waiting; audited `fee_refund.request`          |
| `POST /fees/refunds/:id/decide`              | `finance.approve`, whole school | `{ decision, note? }`; approving writes the refund entry; audited `fee_refund.approve`/`reject`                           |

`POST /fees/counter/collect` takes `payerGuardianId` (one of the student's guardians), and `GET /fees/accounts/:id`
now carries `kind` and `paidBy` on each due, `lateFeePaise`, `refundedPaise`, the student's `guardians` and the
`payers`, and on each ledger entry the receipt it names and the payer. By default the accountant asks and approves
(Finance view, edit, approve), the principal approves (view, approve), the admin reads.

- **Concessions.** A request names a student's account this year, a rule and why (5–500 characters). Percentage and
  fixed rules work the amount out from the account (`percentConcession`: Staff ward 50% of tuition); a discretionary
  rule takes the amount asked for. The sibling rule (automatic) is never requested; a paused rule takes no new requests
  (its pending ones can still be decided); a second request for a rule the student has, or is waiting for, is a 409.
  Deciding is once per request (`concession_decisions`, a unique key, checked again under `lockAccounts`). Approving
  reads the account's ledger and takes the amount off the **unpaid instalments, latest first** (`allocateConcession`:
  Term 3 before Term 2; a paid term never, a part-paid one only what is still owed; balances brought forward and late
  fees never), never more than is unpaid (the decision records what came off, `applied_paise`): one `concession`
  entry per instalment, naming the rule version and the request. The register is the concession entries standing on
  accounts this year, one row per student and rule, with the approver (the decision's, or whoever generated the
  account). The mock's three pending requests (Staff ward, Merit, Management ₹8,000) are seeded.
- **Rule switches** write the rule's next version (`concession_rules` is versioned per year; nothing is edited), so an
  account keeps naming the version it got. The sibling rule's switch decides whether accounts generated from then on
  get it. The tab lists the rules in the order they were first made.
- **Late fees** (`late_fee_rules`, versioned per year: a fixed amount or a percentage of what is still owed on the
  instalment, per day or per week, after grace days, up to a cap per instalment, on or off; a change takes effect the
  day it is made). The daily job `late-fees` (00:30 IST) asks `late_fee_schools()` (0022: SECURITY DEFINER, app_user,
  ids only) which schools have an active rule and works each in its own `withSchool`: one run per school at a time
  (an advisory lock), every account read back as of the school's IST date (the injected clock), the late fees
  `lateFeeCharges` asks for (only on what is still owed today; never on a holiday, from the one holiday list, 0008,
  nor on a Sunday; never a period already in the ledger, waived ones included; never past the cap; a missed day is
  caught up, never before the rule took effect, and never for days before money was last taken back from the account
  by a refund or a cancelled receipt, so an instalment that stood paid is late from the day after it was opened again,
  with no back-dated backlog; only for students still at the school, never one withdrawn or graduated), then the accounts that get one locked and read again, and one `late_fee` entry per
  instalment and period, at most 200 accounts per transaction (each account lock is held until commit; the run goes
  on in a new transaction while accounts are left, `runLateFeesInChunks`). A unique key on (account, instalment,
  period) is the last guard: **run twice the same day, or at the same moment, it charges once.** A new period must also
  start after the last day an earlier charge on the instalment covers, so changing the rule (per day ↔ per week, other
  grace days) never charges the same days twice; a weekly rule skips the week it took effect in. A school whose run fails is logged and the job fails at the end, so pg-boss
  retries (safely). The job's audit entry is `late_fees.charge` as the system; `POST /fees/late-fees/run` does the same
  for the caller's school (audited as them), which is how to try it in dev. An instalment's late fees are a due of their
  own ("Term 3 late fee", after the instalment), paid oldest dues first like everything else. The demo's rule (₹50 a
  day after 7 days' grace, at most ₹500 an instalment) is seeded **off**, so the demo's figures only move when someone
  switches it on.
- **Advance and excess payments.** The counter no longer refuses more than is owed: the rest is an `Advance (credit)`
  part of the payment (a receipt line, a `payment` entry on no instalment), the receipt's `balance_after_paise` is
  negative (0022 relaxed its CHECK), and the account shows `advancePaise`. Credit is not a separate balance: credits
  apply to the dues oldest first every time the ledger is read, so **the next charge (a late fee, a balance brought
  forward) uses it up** with nothing written.
- **Refunds.** Asked for against the receipt the money came in on (the receipt, its payment and its account are tied
  by composite keys), with the amount, how it is handed back (cash, UPI, card, cheque, net banking) and why; never more
  than the receipt took, counting every refund on it that isn't rejected (checked under `lockAccounts`). Not against a
  cheque or DD receipt: it may still bounce (clearing isn't recorded yet), and a bounce cancels the receipt. Approved (once),
  it is one `refund` entry (positive), naming the refund: what was handed back comes out of the payment it was paid
  in (that payment's newest part first: the advance before the dues), so another guardian's payment still stands and
  still pays the oldest due; a due that payment had paid is owed again. This is how cash, UPI or card money is handed back **after its day was closed** (a receipt can't
  be cancelled then), and how credit is paid back. A receipt with a refund waiting or given can't be cancelled, and a
  cancelled receipt can't be refunded, so money is never returned twice. Nothing is deleted. `GET /fees/refunds` lists
  this year's and every refund still waiting, whatever its year. Known limits (open decisions): cash handed back isn't
  taken out of any day's counter totals (the refund form says so); one person holding Finance edit and approve (the
  default accountant) may ask for and approve the same refund or concession; and a concession rule's `approverRole` is
  a label for the office, not a gate (anyone with Finance approve decides any rule's requests).
- **What a family sees.** A parent reads their child's account and receipts (Prompts 16–17) without the office's side
  of them: ledger notes (why a concession or refund was asked for) are blank, `guardians` and `payers` are empty, and a
  receipt's refunds carry the amount, mode, days and status but not the reason, the note or who asked and decided;
  which guardian paid (`paidBy`, `payerName`) is blank too.
- **Two guardians paying parts of one instalment.** A payment may name one of the student's guardians as the payer
  (kept on `fee_payments` with the name as it was). The account shows each payer's share of each due (`paidBy`, from
  the credits that paid it as the ledger reads, oldest dues first) and each payer's total (`payers`).
- **Append-only.** `concession_requests`, `concession_decisions`, `late_fee_rules`, `fee_refunds` and
  `fee_refund_decisions` refuse UPDATE and TRUNCATE and (outside 0017's purge bypass) DELETE, for every role, `ENABLE
ALWAYS`; `app_user` has SELECT, INSERT and DELETE (for the resets) only. A decision is a row of its own; a rule change
  a version; a waived late fee would be a reversal.
- **Migration 0022** (`0022_concessions.sql`; numbered on its branch, 0021 is homework's) adds the five tables (forced
  RLS, `school_id`-leading indexes for every foreign key, leak-suite fixture rows), the ledger's `late_fee` and `refund`
  types with `concession_request_id`, `late_fee_rule_id`, `late_fee_period` and `refund_id` (composite keys to the same
  account), the unique keys above, the payer on `fee_payments`, `late_fee_schools()`, and replaces
  `reset_training_sandbox` (0021's, plus this migration's tables, right after the ledger). The seed's `--reset`, the
  demo reset and the sandbox reset delete them right after the ledger.
- **In the app** (`src/data/fees/concessions.ts`; the counter's actions and readers): the Concessions tab, the
  counter's credit, "Paid by" and per-payer shares, refunds in the receipt dialog, and the student profile's Fees ledger
  read the API in an API session; see `docs/backend/ui-migration-pattern.md`.

## Fees: defaulters, reminders, reports and exports (Prompt 20; PRD FEE-9, FEE-10)

Who is behind, telling their families, and the office's reports, under `/api/v1/fees`. The contract and the pure rules
(ageing buckets, an account's dues from its ledger reading, the exact split of a receipt over fee heads, CSV cells) are
`shared/fee-reports.ts`; routes `src/routes/fees-reports.ts` (zod schemas in `fees-reports-schemas.ts`); queries
`src/fees/readings.ts`, `defaulters.ts`, `reports.ts`, `reminders.ts`, `exports.ts` and `tally.ts`.

| Endpoint                                  | Permission                               | What                                                                                                                 |
| ----------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `GET /fees/summary`                       | `finance.view`, whole school             | `ApiFeeSummary`: collected today, this month and this year, the last 60 days, and (with `fee_dues`) the dues figures |
| `GET /fees/defaulters?…`                  | `finance.view` + `fee_dues`              | accounts with something overdue, longest first, paged, with the totals of everything the filters match               |
| `POST /fees/reminders/estimate`           | `finance.remind` + `fee_dues`            | who a send would remind now, why the others would not be, and the billed estimate; writes nothing                    |
| `POST /fees/reminders`                    | `finance.remind` + `fee_dues`            | 201 `ApiReminderRun`; audited `fee_reminders.sent`                                                                   |
| `GET /fees/reports/collections?from=&to=` | `finance.view`, whole school             | by day, mode, class, section and head, each adding up to the same total                                              |
| `GET /fees/reports/outstanding`           | `finance.view` + `fee_dues`              | what each section owes today, with the overdue part aged                                                             |
| `GET /fees/reports/concessions` etc.      | `finance.view`, whole school             | `concessions`, `cancelled-receipts`, `cheques`, `refunds` over `from`/`to` (at most 1,000 rows; `truncated` says so) |
| `POST /fees/exports`                      | `finance.export` (+ `fee_dues` for dues) | a CSV file, or Tally XML (`kind`); audited `fee_report.export`                                                       |

Every route is whole-school only: a teacher, the counsellor, the front office and a parent get 403. A family reads its
own child's account through `GET /fees/accounts/:studentId` and its receipts through `GET /fees/receipts/:id` (Prompts 16–18). Prompt 20 tightened both for a family: no office notes, no refund or cancellation reasons, no cashier's remarks, no staff names (who took a payment, wrote an entry or cancelled a receipt), no guardian list and no payer. Nothing else here is parent-facing.

- **Nothing is stored.** Dues, ageing and the defaulters list are worked out when asked for, from each account's ledger
  (`readings.ts`: `allocateLedger` per account, the very reading the counter shows, then `accountDues`). Accounts are
  read 500 at a time, so only a few numbers per account are ever held. A defaulter is an account with something past
  its due date and unpaid; each overdue due is aged by its own due date (1–30, 31–60, 61–90, over 90 days), and the
  account's "since" is the oldest. The integration test adds a report, a list and an export up and compares each with
  the accounts' balances and with `SUM(ledger_entries.amount_paise)`.
- **Collections** count the receipts that stand (issued, not cancelled), exactly as day-end does, so a day in a report
  is that day's day-end total while the day is open. A closed day keeps its frozen closing total, which still includes a cheque or DD that bounced after the close (the only receipts that can be cancelled then): each day in the report and in the by-day export therefore also says what was cancelled of it, and closing total = the day's total + `cancelledAfterClosePaise` ("Cancelled after day-end"; a receipt cancelled before the close was never in the closing). A refund is reported on its own and never taken off a day's collections. A receipt's
  money **by head** comes from its own ledger payment entries: a part that paid a term is split over the account's
  heads in proportion to their annual amounts (largest remainders get the odd paise, so it adds up exactly); late fees,
  a balance brought forward and an advance are heads of their own.
- **Reports cover at most 400 days** (`REPORT_LIMITS.maxDays`); without dates, this academic year to the server's day.
- **Reminders** go only through the message gateway (`src/messaging/gateway.ts`: the school's channels, test mode,
  the monthly cap, `message_log`, purpose `fee_reminder`). A family gets a bell item (`notice.feeReminder`: the
  child's first name and the amount overdue) for every guardian with an account, pushed to their devices; and, when the
  sender asks for the paid channels, **one** WhatsApp or SMS per family phone (the student's first guardian) naming
  every child of theirs the run reminds, as the platform's `fee_reminder` template in their language.
  - **Never twice for the same instalment on a day:** each due reminded about is a `fee_reminders` row, unique on
    (account, due, day). An account is reminded only if the run was first to write one of its overdue dues today; two
    requests racing never both remind an account. An instalment's late fees share its key.
  - **Never a family that owes nothing:** an account whose balance is zero or in credit, or with nothing overdue, is
    skipped when the run is written, and checked **again** when the messages go (the `fee-reminder-send` job, or the
    request after its commit when the queue isn't running): an account paid in between gets no message and no push.
  - **"Sent" means somebody could receive it.** A family nobody can be told (no guardian has the app, and no paid message would go: `skipped.not_reachable`) is not reminded, nothing is recorded for it, and it is not locked out for the day; the defaulters list says "Not reachable" for it (`ApiDefaulter.reachable`, worked out live). After the messages go, the record is corrected against `message_log`: a family whose paid message did not go keeps "in the app" if it has the bell item, otherwise its rows are removed (so it can be reminded again); a family that was sent a message keeps its rows.
  - **The estimate is the send:** `estimate` runs the same plan without writing and prices the paid messages with
    `MessageGateway.estimate`, so the cost shown before sending is what the send bills while the quotes hold. At the
    cap the paid message is `suppressed_cap` and the push still goes.
  - The run is claimed once (`dispatched_at`): a retried job never sends twice; a crash between the claim and the gateway loses that run's paid messages and pushes (the bell items stay), as for circulars. Pushes go first (items the push sender released after a passing failure are tried up to three times; nothing in the push phase can stop the paid messages); a paid batch the gateway refuses before sending is tried three times, and if the very first batch can't be handed over the claim is given back for the job's retry (after any batch has gone it never is: the rest is logged, not sent).
- **Exports** are planned first (the row count; over 50,000 rows is refused with "choose a shorter period", never cut
  short silently), then audited (who, which report, which dates, how many rows), then streamed: each page of 500 rows is
  read in its own short transaction and written before the next is read. CSV is UTF-8 with a byte-order mark, CRLF,
  amounts as plain rupees with two decimals, and text cells that a spreadsheet would run as a formula (a leading
  `=`, `+`, `-`, `@`) get a leading apostrophe. Guardian phones appear only with the `guardian_phones` field rule.
- **Tally** (`kind: 'tally'`): one Receipt voucher per receipt that stands, numbered and dated as the receipt, debiting
  "Cash" or "School Bank Account" and crediting one ledger per fee head ("Fees - Tuition"), preceded by the ledger
  masters it names. Written from Tally's published XML import format and unit-tested for structure and balance; **not
  yet opened in a real Tally** (none is available to the build). Refunds are not exported.
- **Permissions:** two fixed actions, `finance.remind` and `finance.export` (the admin, the principal and the
  accountant; both also need the school's Finance view).
- **Migration 0025** (`0025_fee_reports.sql`) adds `fee_reminder_runs` and `fee_reminders` (forced RLS,
  `school_id`-leading indexes, leak-suite fixture rows; not financial records: no amount is stored), widens
  `notifications.title_key` (`notice.feeReminder`), `message_log.purpose` (`fee_reminder`) and
  `platform_message_templates.key` (`fee_reminder`, with its en/hi/kn rows) keeping every earlier value (a guard stops
  the migration if a value merged in between would be dropped), and replaces `reset_training_sandbox` (0023's, plus
  the two tables, inside the fee purge before the accounts). The seed's `--reset` deletes them first.
- **In the app** (`src/data/fees/reports.ts`, `reports-read.ts`): the Defaulters and Reports tabs, the dashboard's fee
  tiles and 30-day line, the principal's Today and Money, and the parent's fee screen read the API in an API session;
  see `docs/backend/ui-migration-pattern.md`.

## Fees: online payment through the school's gateway (Prompt 19; PRD FEE-8)

Parents pay online and the money goes straight to the school's own gateway account. The contract is
`shared/fee-online.ts`; the code `src/payments/*`; the routes `src/routes/fees-online.ts`, `payment-webhooks.ts`,
`settings-gateway.ts` and `sim-gateway.ts`.

| Endpoint                                           | Who                                                    | What                                                                                                                            |
| -------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/fees/online/config`                   | signed in                                              | whether the school takes online payments now, with which gateway, in which mode                                                 |
| `POST /api/v1/fees/online/orders`                  | `finance.pay_online` (a parent, own children)          | `{ studentId, amountPaise }` → an order at the school's gateway (₹1 up to what is due) and what the browser needs for checkout  |
| `GET /api/v1/fees/online/orders/:id`               | `finance.pay_online`                                   | the order's status: created, processing, paid (with its receipt), held, failed, expired                                         |
| `POST /api/v1/fees/online/orders/:id/return`       | `finance.pay_online`                                   | the browser came back from checkout (signed by the gateway): stored as an event; **never recorded as a payment**                |
| `POST /api/webhooks/payments/:provider/:token`     | public; the signature is the permission                | the gateway's events for one school's gateway account                                                                           |
| `GET /api/v1/fees/online/reconciliation`           | `finance.view`, whole school                           | open mismatches (held payments first) and the latest reconciliation runs                                                        |
| `POST /api/v1/fees/online/reconcile`               | `finance.edit`, whole school                           | reconcile with the gateway now (the nightly job's work, for this school)                                                        |
| `POST /api/v1/fees/online/mismatches/:id/resolve`  | `finance.approve`, whole school                        | `{ action: post \| dismiss, note }`: put a held payment on the account as the gateway captured it, or dismiss with a note; once |
| `GET /api/v1/settings/payment-gateway`             | `settings.gateway.view` (admin, principal, accountant) | the school's test and live accounts: provider, masked key id, webhook address, last test. **Never a secret**                    |
| `PUT /api/v1/settings/payment-gateway/:mode`       | `settings.gateway.edit` (admin)                        | connect, change keys, switch on or off                                                                                          |
| `POST /api/v1/settings/payment-gateway/:mode/test` | `settings.gateway.edit` (admin)                        | "test connection": a harmless authenticated call to the gateway, its answer recorded                                            |
| `/api/sim-gateway/*`                               | public; an order-scoped token                          | the simulated gateway's pay page API. **Not mounted in production**                                                             |

- **When a payment is recorded.** Only when the gateway itself says it was captured: a webhook whose signature checks
  out, or reconciliation asking the gateway with the school's key. The browser returning with "success" is stored as an
  event (the dialog then says "processing") and proves nothing. `recordCaptured` (`src/payments/record.ts`) is the one
  place this happens, in one transaction: the order by the gateway's order id among _that gateway account's_ orders;
  the counter day's shared lock, then the fee account's lock (the counter's order, `lockAccounts`); "is there already a
  row for this gateway payment id?"; the amount and currency against the **server's order record**; then the gateway
  payment row and, through the counter's own `postPayment` (`src/fees/counter.ts`: the one receipt path, the gapless
  `number_series`), the fee payment, its ledger entries and the receipt.
- **Exactly once.** However many times the webhook, the browser's return and reconciliation report a payment, at the
  same moment or a week apart. The code checks under the account's lock; the database repeats the promise with unique
  keys: one `gateway_payments` row per (school, provider, gateway payment id), one fee payment per gateway payment
  (`fee_payments_one_per_gateway_payment`), one receipt per fee payment, one recorded payment per order, and one stored
  event per gateway event id (a replay answers `duplicate`).
- **A webhook has no session**, so it has its own route outside `/api/v1` (no cookies, so no CSRF check), rate-limited
  per address, and the school is never taken from what the request says: the URL's token names one gateway account
  (`gateway_webhook_account()`, SECURITY DEFINER, ids only, on the leak suite's allowlist); inside that school's
  `withSchool` the account's webhook secret is opened and the signature checked over the exact bytes received, before the
  body is read; and the order is then looked up among that account's orders only. A webhook for school A's order sent to
  school B's address with B's signature finds nothing (`ignored`); with A's address and B's signature it is a 401. A
  verified event is answered 200 whatever was done with it; an error of ours is a 5xx and the gateway retries, safely.
- **Held, not posted.** A captured amount or currency that isn't the order's, or a second capture on an order already
  paid, is kept off the account: a `gateway_payments` row with status `held`, a mismatch for the office and a bell item
  for the family ("the school office is checking a payment"). Someone with Finance approve posts it as the gateway
  captured it (after checking the gateway's dashboard) or dismisses it with a note, once.
- **Another mode's order.** An order made in test mode and paid after the school went live (a validly signed test
  webhook: no money moved), or any order whose mode isn't the school's now, is held as `mode_mismatch` and can only be dismissed while the modes differ: the office can post a held payment only while the school is in the mode its order
  was made in, whatever it was held for. **Staging forces test mode** (`APP_ENV=staging`): every school there uses its test account
  whatever its lifecycle says, and no live account can be connected.
- **One payment at a time.** While a payment the parent came back from is still unconfirmed (no capture, no failure,
  inside the order's half hour), a new order for that account is refused (`409 payment_pending`), so a family isn't led
  into paying twice; the dialog waits for the server's word and never believes an earlier attempt's failure within 45
  seconds of the checkout reporting a payment.
- **Paid at the counter meanwhile.** A payment that arrives after its dues were paid some other way is real money: it is
  recorded, with a receipt, and held on the account as credit ("Advance (credit)"), as the counter does with an excess
  payment (Prompt 18). The office refunds it if the family asks.
- **A closed day.** An online payment that arrives after today's counter was closed is booked on the next day (its
  receipt's date and day-end; when the money arrived stays on the payment): a closed day's totals are frozen. The day's
  totals carry `onlinePaise` and `onlineCount` (part of the digital total), frozen in `day_closings` like the rest.
- **An online receipt can't be cancelled** (409): the money is with the gateway. Handing it back is a refund (Prompt 18).
- **Reconciliation** (`src/payments/reconcile.ts`): the `gateway-reconcile` job, nightly at 01:15 IST, for every school
  with a gateway switched on (`gateway_schools()`, ids only), and "Reconcile now" on the Day-end tab. It asks the gateway
  what it captured and settled in the last 7 days. A payment captured on one of our orders that we have no row for (the
  webhook never arrived) is recorded now, through `recordCaptured`. A recorded payment the gateway doesn't list, lists as
  not captured or has refunded, and one not settled three days on, becomes a mismatch (once per kind and payment).
  Settlements are noted (`gateway_settlements`: id, UTR, the gateway's fee and tax), and an "unsettled" mismatch closes
  itself when its settlement arrives. A gateway that can't be reached is a failed run with the reason, and the job fails
  so pg-boss tries again.
- **The school's keys** (`src/payments/accounts.ts`, the only file that touches them): one account per mode (test,
  live). The key secret and the webhook secret are sealed before they reach the database with the helper that seals
  TOTP secrets (`encryptSecret`: AES-256-GCM under a key derived from `AUTH_SECRET`; `AUTH_SECRET_PREVIOUS` keeps them
  readable through a rotation), bound to the school (a sealed value copied to another school's row opens for nobody).
  They are write-only: no answer, audit entry or log line carries one (the audit records a masked key id and that they
  changed), `platform_app` has no grant on the sealed columns, and a secret is opened only in memory for the one call
  that needs it. A Razorpay key belongs to its mode (`rzp_test_…` in the test account, `rzp_live_…` in the live one; a
  CHECK too), and which account a school uses is the database's decision (`schools.payment_mode_effective`,
  `src/payments/mode.ts`): UAT, handover, training and everything before go-live can only ever reach the test account.
- **The gateway adapters** (`src/payments/gateway.ts` is the interface):
  - `razorpay.ts`, written to Razorpay's documented API (orders, payments, the settlement report, the webhook's
    `X-Razorpay-Signature` and `X-Razorpay-Event-Id`, Checkout's `order_id|payment_id` signature). **Never called in
    tests or development**: it is wired only with `NODE_ENV=production`, and used only for a school that saved its own
    keys. Its tests pass a stub `fetch`. Only ids go to the gateway with an order, never a name or a phone number.
  - `simulated.ts`, the simulated gateway: it makes orders, has a local pay page (the app's `/sim-gateway/pay`: Pay,
    Fail, or "pay but lose the confirmation"), keeps its own book (`sim_gateway_payments`), and sends our own webhook
    endpoint a signed webhook through the app itself, so a simulated payment is recorded by exactly the path a real one
    takes. Development, tests and the demo school. **Production refuses it**: it isn't wired there
    (`PAYMENT_SIMULATED_GATEWAY=true` switches it on for staging only and stops the server with `APP_ENV=production`),
    a production build mounts no `/api/sim-gateway`, and the database refuses a live simulated account.
- **Messages to the family** (received with the receipt number, failed, being checked): a bell item written with the
  payment and pushed to the family's devices, only ever through the message gateway (`src/notifications/push.ts`,
  purpose `fee_payment`; the `fee-payment-push` queue, or inline when the queue isn't running).
- **Migration 0024** (`0024_online_payments.sql`) adds `gateway_accounts` (the one table here that changes in place),
  and, append-only like every fee record, `gateway_orders`, `gateway_payments`, `gateway_events`, `gateway_mismatches`,
  `gateway_mismatch_resolutions`, `gateway_settlements`, `gateway_reconciliation_runs` and `sim_gateway_payments`
  (forced RLS, `school_id`-leading indexes, leak-suite fixture rows); `fee_payments.gateway_payment_id` with its
  unique key and shape CHECKs; `day_closings.online_paise` / `online_count`; the three notification kinds and the
  `fee_payment` purpose (every earlier value kept); `gateway_webhook_account()` and `gateway_schools()`; and replaces
  `reset_training_sandbox` (0023's, plus this migration's tables, inside the ledger purge). The seed's `--reset`, the
  demo reset and the sandbox reset delete them with the fee records.
- **Seed.** The demo school gets the simulated gateway as its test account (`src/payments/demo-gateway.ts`, wherever the
  simulated gateway is allowed); Test School B has none, so its parents see "pay at the fee counter".
- **In the app**: see "Online payment (Prompt 19)" in `docs/backend/ui-migration-pattern.md`.
- **For the school's Razorpay account:** payments must be captured automatically (Razorpay's default; with manual
  capture a payment stays `authorized`, is never recorded here and is refunded by Razorpay after a few days), and the
  webhook (the address shown in Settings, with the same secret) must send `payment.captured`, `payment.failed`,
  `order.paid` and `refund.processed`.
- **Known gaps:** "test connection" checks the key, not the webhook secret (a wrong one shows only as 401s in the log,
  and payments then arrive with the nightly reconciliation); replacing an account's key id in place leaves payments
  made under the old key to be checked by hand (they show as "not found at the gateway"); a school suspended for more
  than the 7-day window misses reconciliation for captures made meanwhile; a payment approved after the parent closed
  the checkout (a UPI request answered later) isn't known as pending, so a second order is allowed and the second
  payment becomes credit; on staging the school banner still shows the database's mode while payments are forced to
  test.
- **Not built yet:** Cashfree (the PRD names it beside Razorpay; the adapter interface is where it goes); refunds through
  the gateway's API (a refund is recorded by the office, Prompt 18, and paid back by hand or from the gateway's
  dashboard); the settlement report as a screen (settlements are stored, and only a missing one is shown).

## Timetable and substitutions (Prompt 12; PRD ATT-7)

The week, its settings, who teaches each subject in each section, and cover for teachers who are away, under
`/api/v1/timetable`. The contract and the pure rules (clashes, free teachers, settings) are `shared/timetable.ts`;
routes `src/routes/timetable.ts` (zod schemas in `timetable-schemas.ts`), queries in `src/timetable/` (`read.ts`,
`writes.ts`), which take a `SchoolScope`. Lessons belong to the current academic year.

| Endpoint                               | Permission                           | What                                                                                                                      |
| -------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `GET /timetable`                       | `academics.view`, whole-school roles | `SchoolTimetable`: settings (defaults until saved), bells, sections, subjects, teachers, lessons, subject teachers, cover |
| `GET /timetable/sections/:id`          | `academics.view` + scope             | one section's week; a parent only through a child enrolled in it, and without cover arrangements                          |
| `GET /timetable/me`                    | `academics.view` + own record        | the signed-in teacher's week, the cover she gives or gets (`from`/`to`, at most 62 days) and the lessons she covers       |
| `GET /timetable/teachers/:id`          | `academics.view` + scope             | the same for any teacher (a teacher: only herself)                                                                        |
| `GET /timetable/substitutions?date=`   | `academics.view`, whole-school roles | a date's substitutions                                                                                                    |
| `GET /timetable/free-teachers`         | `academics.view`, whole-school roles | `date`, `period`, `subjectId`: teachers free then, same subject first, then the lowest load (week + cover that day)       |
| `PUT /timetable/cells`                 | `timetable.edit`                     | `{ cells, clear }` in one save (a swap is one save); a clash is `409 timetable_clash` with the clashes in `details`       |
| `PUT /timetable/subject-teachers`      | `timetable.edit`                     | `{ sectionId, subjectId, teacherId }`; `teacherId: null` removes the mapping                                              |
| `PUT /timetable/settings`              | `timetable.edit`                     | periods, timings, lunch, working days; `400` with the problems when they don't add up                                     |
| `POST /timetable/substitutions`        | `timetable.edit`                     | `{ date, sectionId, period, substituteId }`; replaces the lesson's earlier substitute that day; 201                       |
| `DELETE /timetable/substitutions/:id`  | `timetable.edit`                     | removes one                                                                                                               |
| `POST /timetable/substitutions/notify` | `timetable.edit`                     | `{ date }`: marks the date's unsent substitutions sent and tells each substitute once, through the message gateway        |

- **`timetable.edit`** is a fixed action for the admin that also needs the school's Academics edit (teachers edit
  Academics for their classes' syllabus and homework, never the week). Reads use `academics.view` and its scope.
- **Clashes** are refused three times: the console as you edit, the API on every save (`findClashes` over the week the
  save would leave, under a per-school advisory lock, so two saves can't both pass), and the database (a unique
  index on `academic_year_id, teacher_id, day, period`, mapped to the same 409). Only clashes involving the saved
  cells are reported, so an old problem elsewhere never blocks an unrelated edit. A lesson's teacher must be teaching
  staff who hasn't left; a period must be inside the settings' school day.
- **Substitutes** must be teachers who are free then: not teaching that period, not already covering it (also a unique
  index), and not away that day (covered themselves). The subject and the teacher away are copied from the lesson when
  assigned. Sundays and dates outside the current academic year are refused. Leave and staff check-ins are still
  session-only in the app (Prompt 14 moves them), so the API's "away" is "being covered that day"; the app removes the
  people it knows are away from the free list.
- **Notify teachers** commits the "sent" marks, the audit entry and the idempotency record, then hands one message per
  substitute (purpose `substitution`: WhatsApp to their phone, else email) to `messaging.gateway`, which applies the
  school's channels (WhatsApp off falls back to email), cap and UAT whitelist and logs each send in `message_log`. A
  gateway failure after the commit is logged and reported; the marks stay (follow-up: an outbox job, with push, in
  Prompts 15 and 21).
- **Writes** are one transaction each with an idempotency key and an audit entry: `timetable.cells_saved` (one per
  section, cells keyed "Thu P6"), `timetable.subject_teacher_set`, `timetable.settings_saved`, `substitution.assigned`,
  `substitution.removed`, `substitution.notified`.
- **Times:** lessons carry their times from the school's bell schedule (`bell_periods`), else the builder's settings.
  The settings' timings shape the builder's grid only.

**Migration 0012** adds `timetable_settings` (one row per school and year), `subject_teachers`, `timetable_slots` and
`substitutions`, school tables with forced RLS and `school_id`-leading indexes that the leak suite covers
(`leak/timetable-fixture.ts`); adds `substitution` to `message_log.purpose`; and replaces `reset_training_sandbox` so a
sandbox reset deletes the lessons, subject teachers and substitutions with the staff they name (the settings stay with
the structure). The seed's `--reset` and the demo reset delete all four (`RESET_ORDER`).

**In the app** (`docs/backend/ui-migration-pattern.md`): `src/data/timetable/*` and `src/store/timetableCache.ts`. The
readers keep their names (`getSectionTimetable`, `getTodayPeriods` with the day's substitutes, `getTeacherTimetable`,
`getSubstitutions`, `getFreeTeachers` …) and read the cache in a real session: `/admin/timetable` (all tabs), Teacher
Today's periods, parent Learning → Timetable, staff Me → Timetable and the print timetable. A real school with no
timetable reads as empty (never the demo's week) and its screens show their empty states with the next step.

## The platform console and the school lifecycle (Prompt 7; PRD PLAT-2, PLAT-3, PLAT-8, PLAT-9)

**The state machine** is `shared/lifecycle.ts`: Draft → Setup → UAT → Handover → Live, Live ⇄ Suspended, and any
state but Offboarded → Offboarded (final). UAT → Setup and Handover → UAT are allowed back-steps: before go-live
nothing irreversible has happened (whitelisted messages, test-mode payments), so a school that finds a data problem in
UAT can go back and fix it; once Live it can only be suspended or offboarded. Checks, from facts the API loads:
Draft → Setup needs the plan and monthly price; Setup → UAT and UAT → Handover need an enabled school admin and
active students; Handover → Live needs the admin's handover sign-off (`handoverSignedAt`), which nothing records until
Prompt 11, so the console shows that reason. Suspend needs a reason; Offboard a reason and the subdomain typed again.
The demo school is a permanent tenant (PLAT-8): it can never be offboarded (`LC004`); suspending it is reversible and
allowed (the demo of read-only mode), but resume it before `db:seed` or a reset, which write as the school and fail
while it is read-only. Only the `owner` role moves schools; `support` reads the console but gets 403 (the function
checks the role too), and a disabled team member's open sessions stop at once.

**One way to move a school:** `transition_school(school, expected state, new state, platform user, reason, request
id, now)` (migration 0006), `SECURITY DEFINER`, `EXECUTE` for `platform_app` only, on the leak suite's allowlist.
`platform_app` has no `UPDATE` on `lifecycle_state` any more. In one `withPlatform` transaction the API
(`src/platform/schools.ts`) locks the school row (`FOR UPDATE`), loads the facts, checks with the shared rules, then
calls the function, which locks the same row, refuses a stale expected state (`LC001` → 409 `conflict`), re-checks the
pair against its SQL mirror of the state machine (`LC002`; `lifecycle.test.ts` compares all 49 pairs), requires the
reason (`LC003`), stamps `lifecycle_changed_at` (and `go_live_on`, in IST, on Handover → Live only) from the API's
injected clock (`now`) and writes the `platform_audit` row (`school.lifecycle_changed`, before/after state, reason). Concurrent moves serialise on the row
lock. The timeline is that audit (no second history table that could disagree with it).

**Read-only schools.** Suspended and offboarded schools take no writes from their people, twice:

- the API: `readOnlyWhenSuspended()` (`src/http/read-only.ts`, installed on every `/api/v1` route after sign-in)
  answers every POST/PUT/PATCH/DELETE with 423 `{ "error": { "code": "school_suspended" } }`, reading the state
  fresh; only the sign-in and session routes in `SUSPENDED_ALLOWED_WRITES` are exempt (pinned in
  `suspended.test.ts`, which also sends every other write route in the app's route table and expects 423);
- the database: a RESTRICTIVE policy on every `app_user` write to every school table (`app_school_writable()`, one
  primary-key lookup per statement) except `audit_log`; `enable_school_isolation` adds it to tables created later,
  and `lifecycle.test.ts` fails if a writable school table lacks it.

People still sign in to a suspended school (read-only, with a banner in the app); never to a Draft or Offboarded one.
A parent who has signed in there before keeps working (no role row is written); one signing in for the first time while
it is suspended gets 403 `school_unavailable`, since their parent role can't be recorded.
`SchoolDirectory` caches a school's state for a minute per instance (the instance that moved it forgets it at once).

**v1.1 modules** (admissions, operations = transport, library and gate, and Ask AI; `shared/modules.ts`) are off for
every school except the demo school (`schools.is_demo`, exactly one: Aarambh, set by the seed and backfilled by 0006).
A CHECK on `schools` keeps `settings.modules` from switching them on elsewhere, and `PUT /api/v1/settings/modules`
refuses with 409 `module_unavailable`.

| Endpoint                                     | Permission                  | What                                                                                                                                                                                                 |
| -------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/school`                         | `signed_in`                 | the school's state, `readOnly`, `isDemo`, `modules` (on) and `available` (the shell and Settings)                                                                                                    |
| `PUT /api/v1/settings/modules`               | `settings.modules.edit`     | `{ modules: { fin: false } }`; idempotent; audited as `settings.modules_changed`                                                                                                                     |
| `PUT /api/v1/settings/menus`                 | `settings.permissions.edit` | `{ menus: { stu: { accountant: true } } }`: which roles get a module's menus (`shared/menus.ts`); giving one also gives View when the role had none; idempotent; audited as `settings.menus_changed` |
| `GET /api/platform/schools`                  | `platform`                  | `?q=&state=&page=&pageSize=`: state, plan, students, active users (7 days), last activity, go-live                                                                                                   |
| `GET /api/platform/schools/:id`              | `platform`                  | overview, facts, transitions with blocking reasons, timeline, settings, staff accounts                                                                                                               |
| `POST /api/platform/schools/:id/transitions` | `platform`                  | `{ to, reason?, confirm? }`; idempotent; 409 `transition_blocked` with `details.reasons`                                                                                                             |
| `GET /api/platform/audit`                    | `platform`                  | `?school=&actor=&action=&realm=&from=&to=&limit=&cursor=`, newest first                                                                                                                              |

`school_activity(since)` (`SECURITY DEFINER`, `platform_app` only) gives the list its active users and last activity
from `sessions` as counts and times only. The console reads names and roles of a school's accounts through
`src/auth/platform-directory.ts` (the identity tables stay sign-in's). `platform_audit` now has a `school_id`, so the
leak suite lists it in `NOT_SCHOOL_TABLES`: `app_user` never reads it and may only add entries with `school_id` NULL.

## Onboarding and school settings (Prompt 8; PRD PLAT-4, PLAT-5, CORE-7)

**Onboarding** (Platform → Schools → Onboard school; `src/platform/onboarding.ts`) is one `withPlatform` transaction:

1. `create_school(id, platform user, request id, school, seed)` (migration 0008, `SECURITY DEFINER`, `EXECUTE` for
   `platform_app` only, an enabled **owner**; on the leak suite's allowlist) inserts the `schools` row **always in
   Draft and never as the demo school**, then the seed `shared/onboarding.ts buildOnboardingSeed` builds: academic
   year 2026-27 (1 April to 31 March, current), classes and sections from a template (`CLASS_TEMPLATES`: Nursery–10 ×
   2, 1–10 × 2, 1–12 × 3, Nursery–12 × 2), the board's subjects with the state's language (and senior subjects for
   11–12), the state's holidays (Karnataka's full 2026-27 list; other states the fixed-date national days plus their
   own state day; `shared/onboarding-catalog.ts`), the six EN/HI/KN message templates (`shared/message-templates.ts`,
   which the demo school's Communication → Templates also reads), the receipt / TC / invoice number series (counters
   at 1 for 2026-27), and the default permission table (`write_default_permissions`). The grading scheme follows the
   board (`schools.grading_scheme`: CBSE's 8-point scale, ICSE-style A–F or the state board's A+–D; the bands are in
   `shared/onboarding-catalog.ts GRADING_SCHEMES`). One `platform_audit` row per step (`school.created`,
   `school.seeded.*`).
   _Why a function:_ `platform_app` has no write grant on school tables (the leak suite's mutation check fails on any
   `platform_app` write policy), `app_user` can't create schools, and one transaction can't span the two pools.
2. With `startSetup` (the wizard's default), Draft → Setup through `transition_school` with the console's own checks,
   because nobody signs in to a Draft school. A school left in Draft gets no invite: the owner moves it to Setup and
   invites the admin from School detail → Settings.
3. The first admin is invited (`src/auth/platform-invites.ts`, `invite_school_admin`, owner only): the admin's staff
   record and an `admin` invite with `staff_invites.created_by_platform` (a CHECK allows exactly one inviter, and a
   platform invite hands out only `admin`; a RESTRICTIVE policy stops `app_user` writing one; a trigger lets an
   invite, any invite, only be accepted or revoked, once each: its inviter, roles, token, address and expiry never
   change). The token, its hash and the address HMAC are made exactly as for a school's own
   invites, and the link goes out through the `OtpSender` after the commit (the log on staging with
   `AUTH_LOG_CODES=true`, the dev outbox locally). Accepting is the normal `/api/v1/auth/invites/accept`; for a
   platform invite it checks the sender is still an enabled owner through `platform_user_enabled(id)` (`SECURITY
DEFINER`, `app_user` only, a boolean). `invite_school_admin` locks the school row, refuses Draft, suspended and
   offboarded schools, refuses once the school has an enabled admin (the platform invites only the first; then the
   school invites its own people), and only updates a staff record an earlier platform invite made.

Idempotent: the wizard makes the school id when it opens, so a retried Create finds that school (`create_school`
returns false, nothing is written again, no second invite); the `Idempotency-Key` replays on top of that. A taken
subdomain is `409 subdomain_taken` (the database's `UNIQUE` is the real guard). `platform_app` keeps 0002's `INSERT`
on `schools` for `db:seed` (which creates the demo school live); a source scan in `onboarding.test.ts` fails if
anything in `server/src` outside the seed inserts into `schools`.

**Per-school settings** (platform side, `src/platform/school-settings.ts`) are `schools` columns that only
`platform_app` may change and the school reads: `brand_accent` (the design system's role accents only),
`logo_key` (unused until Prompt 9's FileStore: the console shows a disabled "Upload logo"), `grading_scheme`,
`number_formats` (`{YY}`, `{YYYY}`, `{FY}`, one `{SEQn}`; `numberFormatProblem`), `languages` (en always, hi, kn),
`messaging_channels` (sms, whatsapp), `messaging_cap_paise`, `messaging_markup_pct` (default 20) and
`uat_whitelist` (E.164 mobiles and emails, 50 each). A save writes one `school.settings_changed` row with the
changed keys before and after (the whitelist as counts). Owners edit; support reads.

**The school's own setup** (`src/settings/setup.ts`): `school_setup_steps` holds one row per completed step of
/admin/setup (profile, year, classes, staff, students, fees, messages) with what it saved. Steps go in order (409
before the earlier ones are done), so the wizard opens at the school's real progress after a reload; RESTRICTIVE
policies let only the school's admin or principal write them (`app_may_manage_permissions()`). Settings → School
profile reads and saves the `schools` row and `settings.profile`. Both audited (`setup.step_completed`,
`settings.profile_changed`). Fixed actions `settings.school.view` / `settings.school.edit`: admin and principal.

| Endpoint                                      | Permission             | What                                                                        |
| --------------------------------------------- | ---------------------- | --------------------------------------------------------------------------- |
| `GET /api/platform/subdomain-availability`    | `platform`             | `?name=` → `{ subdomain, available, problem }` (format, reserved, taken)    |
| `POST /api/platform/schools`                  | `platform` (owner)     | onboard; 201, or 200 `created: false` on a retry; idempotent                |
| `POST /api/platform/schools/:id/admin-invite` | `platform` (owner)     | `{ name, channel, email?, phone? }`; 409 once the school has an admin       |
| `GET /api/platform/schools/:id/settings`      | `platform`             | the settings and the first admin's invite (pending, accepted or expired)    |
| `PUT /api/platform/schools/:id/settings`      | `platform` (owner)     | partial settings; validated; audited; idempotent                            |
| `GET /api/v1/setup`                           | `settings.school.view` | progress, and what the school was seeded with (classes, subjects, channels) |
| `PUT /api/v1/setup/steps/:step`               | `settings.school.edit` | `{ data }` (checked per step); idempotent                                   |
| `GET`, `PUT /api/v1/settings/profile`         | `settings.school.*`    | the school profile                                                          |

## Notifications and web push (Prompt 15; PRD COM-2, ATT-8)

Contract: `shared/notifications.ts`. Code: `src/notifications/` (queries, the push sender, the absent alert),
`src/routes/notifications.ts`, `src/auth/push-recipients.ts` (the identity-table reads), migration 0014.

| Endpoint (`/api/v1`, anyone signed in, for themselves)         | What                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /notifications?limit=1..50&cursor=`                       | the person's items, newest first (keyset pages), with `unread`                                                                                                                                                                                                     |
| `GET /notifications/unread-count`                              | `{ unread }`                                                                                                                                                                                                                                                       |
| `POST /notifications/:id/read`, `POST /notifications/read-all` | mark read (idempotent; another person's id is a 404)                                                                                                                                                                                                               |
| `GET /push/config`                                             | `{ publicKey }`: the VAPID public key, or `null` when this server has no push                                                                                                                                                                                      |
| `POST /push/subscriptions`                                     | this device's `PushSubscription.toJSON()`, for the person and their session (201). The same browser (same keys) moves to whoever signs in on it; another person's endpoint with other keys is a 409. 20 an hour per person; a person keeps their newest 10 devices |
| `POST /push/subscriptions/remove`                              | `{ endpoint }`: unsubscribe this device (only the person's own)                                                                                                                                                                                                    |

- **Tables.** `notifications`: one row per person (`title_key` + `title_vars` translated by the reader, `params` ids, an
  app-path `link`, `module`, the person's `language` for the push, `read_at`, `pushed_at`, and a `dedupe_key` unique per
  person). `push_subscriptions`: one row per device (endpoint and keys), tied to the session it was made in. Both have
  forced RLS by school; `notifications` also has a RESTRICTIVE policy keeping a transaction that names its actor to
  that person's rows, and every query filters by the session's user.
- **One way out.** A push is a message on the gateway's `push` channel (`src/messaging`), so the UAT whitelist (the
  person's phone or email), the school's channels (push is always allowed and never capped) and `message_log` (purpose
  `absent_alert`, recipient `push ••••<last 4 of the subscription id>`) all apply. Only `messaging/transports.ts` imports
  `web-push` (pinned 3.6.7: the maintained reference implementation of RFC 8291 payload encryption and RFC 8292 VAPID,
  used by the browsers' own samples; `npm audit` clean). `PUSH_DELIVERY=log` (the default outside production) writes the
  push to the log and the dev outbox instead.
- **Payload.** `{ title, body, url, tag }` only: the item's title in the person's language, one sentence (an absent
  alert names the child by first name, as the parent sees in the app), an app path and the item's id as the tag (a
  repeat replaces the notification on screen). Never a phone, an email, a code or another family's data. The service
  worker (`public/sw.js`) shows it and, on a click, opens the path only if it stays on the app's origin (else `/`).
- **Who gets it.** Devices whose session is still live (active, not revoked, inside its idle and absolute limits).
  Sign-out deletes the session's devices; the hourly auth cleanup deleting an ended session deletes its devices too
  (`ON DELETE CASCADE`); a push service answering 404 or 410 deletes the device (the gateway returns it in `gone`).
  Endpoints must be one of the browsers' push service hosts over https (`isPushEndpoint`, exact hosts; the DB CHECK
  mirrors it): the server POSTs to them, so nothing else is accepted.
- **Delivery.** The sender claims items (`pushed_at` set in one `UPDATE ... RETURNING`, so concurrent runs never push
  an item twice), the gateway sends pushes 8 at a time, and an item whose push failed transiently (a timeout, network
  error, 429 or 5xx) is released and the job throws `PushRetryError`, so pg-boss retries just those items (a device
  that already had it shows it once: same tag). A push the service refuses for good (another 4xx, e.g. 403 after a
  VAPID key rotation) is logged as failed and not retried; the app re-subscribes devices that already allowed
  notifications when their subscription changes (on load). A crash between the claim and the dispatch loses that run's
  pushes (the items stay in the bell), chosen over pushing twice.

**Absent alerts** (`src/notifications/absent-alert.ts`). The job `absent-alert` (`{ schoolId, registerId }`) reads the
register's date and absent students through the `AbsenceSource` seam (`src/notifications/absence-source.ts`), finds
each student's guardians (phone, language) and the parent accounts behind those phones (a guardian who has never signed
in gets nothing yet; WhatsApp for them comes with Prompt 21), writes one `notice.absent` item per parent per student with
`dedupe_key = absent:<date>:<student>`, and pushes the items not pushed yet. So a retry, a corrected register or a later
period register the same day never alerts twice about the same child that day. A read-only school is skipped.

How it is wired to the registers (Prompt 13): `src/attendance/absences.ts` `registerAbsenceSource` reads the
register's date and the students marked `absent` (leave, late and half day don't alert) from `attendance_registers` and
`attendance_marks` inside the job's school scope, and `createRuntime` uses it. `POST /attendance/registers` enqueues
`absent-alert` in its own transaction when a new register has anyone absent (a resent submission enqueues nothing), and
`POST /attendance/registers/:id/corrections` does when a correction newly marks someone absent. If the job queue isn't
running yet, the register is still saved and the skipped alert is logged.

## Messaging: costs, caps and providers (Prompt 21; PRD COM-3, COM-4, COM-5, COM-9, AUTH-1)

The one outbound gateway (`src/messaging/gateway.ts`) now prices, bills and caps paid messages, holds every live adapter
to staging's `OUTBOUND_ALLOWLIST`, and sends SMS and WhatsApp as platform templates. Full notes:
`docs/backend/messaging.md` (billing rule, cap, callbacks, wiring a provider) and `docs/backend/email.md` (SES, SPF,
DKIM, DMARC).

- **Adapters** (`src/messaging`): `transports.ts` (the logging stub, web push), `ses.ts` (Amazon SES over SigV4, no SDK),
  `providers.ts` (the `SmsProvider` / `WhatsAppProvider` interfaces, their transports, callback verifiers; no vendor is
  built). Config: `messaging-config.ts`; an adapter is wired only in production, configured and approved.
- **Costs and caps:** `costs.ts` (the IST month's billed spend, the admins' 80% warning); rules in
  `shared/messaging.ts` (`billedPaise`, `capAllowsSend`, `capWarningDue`, `istMonthBounds`, `nextDeliveryStatus`).
- **Templates:** `platform_message_templates` (migration 0016), read through `templates.ts`.
- **Callbacks:** `routes/messaging-callbacks.ts` → `record_message_delivery` (SECURITY DEFINER; moves `delivery_status`
  forward only). Locally, the logging stub's sends can be acknowledged with a stub signature (`X-Stub-Signature`,
  `providers.ts LogCallbackVerifier`).

## Circulars, templates and the calendar (Prompt 22; PRD COM-1, COM-7)

Contract: `shared/circulars.ts`. Code: `src/circulars/` (audience resolution, the send and dispatch, the estimate,
stats and inboxes, attachments, templates, the calendar), `src/routes/circulars.ts`, `src/routes/calendar.ts`,
`src/auth/circular-accounts.ts` (the identity-table reads), migration 0018.

| Endpoint (`/api/v1`)                                         | Who                                                      | What                                                                                                                                                                                                                                       |
| ------------------------------------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /circulars/estimate`                                   | `communication.circulars.manage`                         | who an audience reaches now (`recipients`, `inApp`), the paid messages that would go by channel, and the billed estimate (writes nothing)                                                                                                  |
| `GET /circulars/channels`                                    | `communication.circulars.manage`                         | the school's paid channels `{ whatsapp, sms, writer }` (Compose's switches start from them)                                                                                                                                                |
| `POST /circulars/draft`                                      | `communication.circulars.manage`                         | "Write with AI": `{ title, body, source }` for the Compose form (writes nothing). The AI provider when wired (`src/ai/ai-config.ts`; 30 per person per 10 minutes, 200 per school per day), the sample writer in the demo school, else 503 |
| `POST /circulars/attachments`                                | `communication.circulars.manage`                         | 201 a signed PUT link for `schools/<school>/circulars/<upload>/<name>` (PDF, JPG, PNG, ≤ 10 MB)                                                                                                                                            |
| `POST /circulars`                                            | `communication.circulars.manage`                         | 201 send now, or schedule with `scheduledFor` (audited `circular.sent` / `circular.scheduled`)                                                                                                                                             |
| `GET /circulars`, `GET /circulars/:id`                       | `communication.view`, whole-school only                  | the console's list (scheduled first, then sent) with delivered, read, failed, paid counts and billed paise                                                                                                                                 |
| `GET /circulars/:id/recipients`                              | `communication.view`, whole-school only                  | who it went to, each read, delivered, failed or resent                                                                                                                                                                                     |
| `POST /circulars/:id/send-now`, `POST /circulars/:id/cancel` | `communication.circulars.manage`                         | a scheduled circular, sent now or cancelled (audited; 409 once it went or was cancelled)                                                                                                                                                   |
| `POST /circulars/:id/resend`                                 | `communication.circulars.manage`                         | SMS the recipients it reached on no channel, in a new `message_log` batch (audited `circular.resent`; 409 when nobody is waiting)                                                                                                          |
| `GET /circulars/inbox`                                       | `communication.view`                                     | the caller's own circulars and unread count: a parent's (by their account's phone), or a staff member's notices                                                                                                                            |
| `POST /circulars/:id/read`                                   | `communication.view`                                     | the caller opened it: their copy and its bell item are read (404 when it isn't in their inbox)                                                                                                                                             |
| `GET /circulars/:id/attachment`                              | `communication.view`                                     | a 5-minute signed download link, for the console (whole-school roles) or a recipient only; anyone else gets the same 404 as a missing one                                                                                                  |
| `GET /templates`, `PUT /templates/:key`                      | view: whole-school; edit: `communication.templates.edit` | the school's templates in EN/HI/KN; saving keeps every English variable in each language (audited `message_template.update`)                                                                                                               |
| `GET /calendar?from&to`                                      | anyone signed in at the school                           | the calendar's events and the school's holidays (the one holiday list) overlapping the range                                                                                                                                               |
| `POST /calendar/events`                                      | `communication.calendar.edit`                            | 201 an event, or a holiday into the holiday list; with `notify`, a circular to the parents it is for, in the same transaction                                                                                                              |

- **Audience.** Resolved when a circular goes (a scheduled one at its time): every guardian of an active student
  enrolled this year in the matching sections, **one copy per guardian** (a parent of 10-A and 6-B gets one "All
  parents" circular, listing both children; guardian records sharing a phone are one person), every staff member who
  hasn't left, or each number of a custom list (a guardian's own number is that guardian). Routes are refused (`409
module_unavailable`): transport isn't on the API yet.
- **Sending.** The request (or the scheduled job) writes the recipients, a bell item `notice.circular` (dedupe
  `circular:<id>`) for everyone with an account, and enqueues `circular-send`, all in one transaction. The job hands
  the paid messages (WhatsApp for guardians on it, else SMS when chosen, and only on channels the school has switched
  on; the platform's `circular` template in each person's language) to the **gateway in batches of 500, all in the
  circular's `message_log` batch**, claiming each recipient once just before its batch goes
  (`paid_dispatched_at`; a batch the gateway refuses before sending is given back, so the job's retry sends it), then
  pushes the bell items through Prompt 15's sender and marks the circular settled (`dispatch_settled_at`). "Resend to
  failed" waits (409) until the send and any earlier resend have settled, so nobody whose message is on its way is
  texted again. A circular settles only when no claimed batch is still with the gateway (`paid_handed_at`; an
  overlapping run settles it when done); a send or resend that failed with nothing left to retry it is settled at once,
  and one stopped for good (no retry left, or a run that crashed mid-batch) counts as settled an hour on; a resend
  never texts anyone whose message a run claimed within that hour and may still be sending. Without a running queue the request dispatches after its commit; scheduling then refuses with 503 (it
  would never fire). The demo school's scheduled circulars wait for "Send now" (its clock is the mock's). A scheduled
  circular whose audience no longer exists at its time is cancelled (logged), not retried.
- **Figures.** Read: the person opened it in the app (a staff member also by opening its bell item). Delivered: read,
  in their app (an account), or a paid message the provider took (`message_log` in the circular's batches, matched by
  the number's HMAC, not reported failed by a callback). Failed: neither, though a paid message was meant for them (a
  real delivery failure, which "Resend to failed" retries). Not reachable: no app account and no WhatsApp or SMS for
  them (not chosen, switched off for the school, or no number); reported apart, never resent. The billed figure is the batches' `billed_paise`.
- **Cost estimate.** `MessageGateway.estimate` runs the dispatch's own plan without sending (channels, test mode,
  staging, the cap against the month's spend and live holds, each message's quote plus the school's markup), so it is
  what the send bills while the quotes hold (`circulars.test.ts` checks it against the logged billing).
- **Visibility.** A parent's inbox has only circulars they were a recipient of, never a staff notice; a staff member's
  only the staff notices sent to them; the console's list and figures need a whole-school role.
- **Templates.** "Translate": a circular from a template keeps `template_id` and `template_vars`; the inbox carries the
  template's Hindi and Kannada text, which the app fills for the family (`getCircularTranslation`).
- **Calendar.** Holidays are read from `holidays` (0008; HR's list, which attendance skips): the calendar keeps no copy,
  and a holiday added in Communication → Calendar joins that list.
- **Jobs.** `circular-send` (`{ circularId }`: a scheduled circular at its time, or a sent one's dispatch) and
  `circular-resend` (`{ circularId, batchId }`, each recipient claimed once).

## Homework and syllabus (Prompt 24; PRD COM-8)

Contract and rules: `shared/learning.ts` (expected and actual %, the gap, "behind" = more than 10 points, "not updated
this week" = last update before this week's Monday, Recalculate's even spread). Code: `src/learning/` (the school's
day, who teaches a class-subject, homework, plans, attachments, the pushes), `src/routes/homework.ts`,
`src/routes/syllabus.ts`, migration 0021 (renumbered at merge).

| Endpoint (`/api/v1`)                                    | Who                                                    | What                                                                                                                                         |
| ------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /homework?sectionId=&subjectId=`                   | `academics.view`: whole school, or a teacher's classes | a section's homework, newest first, with `seen` / `total` ("seen by N of M") and the students ticked done                                    |
| `GET /homework/child/:studentId`                        | `academics.view`: a parent's own children              | the child's class's homework, each with the child's `done`                                                                                   |
| `POST /homework/attachments`                            | `academics.homework.post` (teacher)                    | 201 a signed PUT link for `schools/<school>/homework/<upload>/<name>` (PDF, JPG, PNG, ≤ 10 MB)                                               |
| `POST /homework`                                        | `academics.homework.post`, her own class-subjects only | 201 posted (audited `homework.post`); a bell item `notice.homework` for every parent account of the class, pushed through the gateway        |
| `POST /homework/:id/seen`                               | `academics.homework.seen` (parent, own child)          | the parent opened it: one read per guardian per child, written once (not audited, like a circular's read)                                    |
| `PUT /homework/:id/done`                                | `academics.homework.done` (parent, own child)          | `{ studentId, done }`: the tick for that child (audited `homework.done` / `homework.undone` when it changes)                                 |
| `GET /homework/:id/attachment`                          | `academics.view`, anyone who may read the homework     | a 5-minute signed download link; another school's or another class's homework is a 404 / 403                                                 |
| `GET /syllabus/plans`, `GET /syllabus/plans/:id`        | `academics.view`                                       | plans with figures for the school's day (`today`, `weekStart`): every plan (whole school), a teacher's own and taught ones, none for parents |
| `POST /syllabus/plans`                                  | `academics.syllabus.plan` (admin)                      | 201 Create plan, counted as updated today; 409 when the class-subject has one (audited)                                                      |
| `PATCH /syllabus/plans/:id/chapters/:chapterId`         | `academics.syllabus.plan`                              | the console's inline edit (dates, progress, completed on); the teacher's last update stays (audited)                                         |
| `POST /syllabus/plans/:id/recalculate`                  | `academics.syllabus.plan`                              | spreads the unfinished chapters from today to the last target date; 409 when all are done (audited)                                          |
| `POST /syllabus/plans/:id/chapters/:chapterId/progress` | `academics.syllabus.progress`, her own class-subjects  | the teacher's update with an optional note; moves the plan's last update to today (audited)                                                  |
| `POST /syllabus/plans/:id/nudge`                        | `academics.syllabus.nudge` (admin, principal)          | a bell item `notice.syllabusNudge` and a push to the plan's teacher, once per plan per day (audited)                                         |

- **Her own class-subjects** are the timetable's (Prompt 12): her `subject_teachers` rows, or a lesson of hers in this
  year's timetable (and a plan assigned to her). A class teacher who doesn't teach a subject in her class may read its
  homework and plan, but not post or update it (403, the same for one that doesn't exist).
- **The school's day:** the IST date (the injected clock), or for the demo school (`is_demo`) the mock's fixed day,
  10 September 2026, which its data was seeded around; new homework there is stamped that day at the time now, never
  before 1:10 PM, so it sorts first as in the mock. Due dates can't be in the past.
- **"Seen by N of M":** M is the class (active students enrolled in the section this year); N the class's students at
  least one of whose parents opened it. A student counts once however many of their parents open it, however often
  (siblings in one class count as two students, as the mock's "N of 40" counts the class's students).
- **Pages:** both homework lists are keyset pages (`limit` ≤ 500, `cursor` = the previous page's `nextCursor`, newest
  first); the app loads every page.
- **Writes follow the timetable:** progress updates need her to teach the class-subject now; the plan's named teacher
  keeps read access. Recalculate refuses a plan whose last target date has passed (409), and doesn't pull a plan that
  hasn't started yet forward. A nudge is once per plan per real IST day (the demo too).
- **Pushes:** the bell items are written in the post's (or nudge's) transaction; the `homework-push` and
  `syllabus-nudge-push` jobs push them through Prompt 15's sender (purposes `homework`, `syllabus_nudge` in
  `message_log`), or the request does after its commit when the queue isn't running.
- **Tracked plans:** `syllabus_plans.tracked_*` hold the figures of a class-subject with no chapter plan on School OS
  (the demo school's other classes, from the mock's `syllabusSnapshots`); real schools' plans always have chapters.
- **Seed:** the demo's twelve homework posts with their readers (hw-1: 31 of 40; the Sharma family has opened none),
  no Done ticks (the mock starts with none), Priya's three Maths plans with their chapters (10-A: 61% against 75%) and
  the six tracked class-subjects, so the dashboard shows 3 behind and 4 teachers not updated this week. A re-seed
  inserts only (the school's own posts, reads, ticks and progress stay); `--reset` loads them again.

## Exams and marks entry (Prompt 25; PRD ACA-1, ACA-2, ACA-3, CORE-4)

Contract and rules: `shared/exams.ts` (statuses, marks against the paper's max, the exam cell's stage of a paper,
grades per scheme, the marks sheet) and `shared/past-marks-rules.ts` (last year's marks). Code: `src/exams/` (reads,
writes, the sheet preview), `src/routes/exams.ts`, `src/imports/past-marks.ts`, migration 0023 (renumbered at merge;
0022 is Prompt 18's).

| Endpoint (`/api/v1`)                    | Who                                                                 | What                                                                                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /exams`                            | `academics.view`: whole school, or a teacher's own class-subjects   | this year's exams, oldest first, each with its papers (`entered` / `total`, status, who submitted it and when), the school's `gradingScheme` and day (`today`); 403 for parents          |
| `POST /exams`                           | `academics.exams.manage` (the exam cell: admin)                     | 201 Create exam: a draft with a paper for every section × subject; dates from the school's day, on a school day; one name per year (409) (audited `exam.create`)                         |
| `POST /exams/:id/open`                  | `academics.exams.manage`                                            | Open marks entry: draft → `marks_entry`; 409 otherwise (audited `exam.open`)                                                                                                             |
| `GET /exam-papers/:id/marks`            | `academics.view`: whole school, her class-subjects or her own class | the paper with its exam, its class in roll order, the marks (marks or absent; a blank has none), the grading scheme                                                                      |
| `PUT /exam-papers/:id/marks`            | `academics.marks.enter`: a teacher's own class-subjects; the admin  | save a draft: `{ rows: [{ studentId, marks, absent }] }`, any part of the class; a blank row clears a mark; unchanged rows change nothing (audited `marks.save`, by student)             |
| `POST /exam-papers/:id/submit`          | `academics.marks.enter`                                             | the final rows, then lock the paper for moderation (`submitted`, by whom, when); a blank blocks it (audited `marks.submit`)                                                              |
| `POST /exam-papers/:id/import-preview`  | `academics.marks.enter`                                             | `{ fileName, contentBase64 }` (.xlsx or .csv, ≤ 512 KB): the sheet matched to the class, every row with its problem; nothing is written. At most 500 rows, 20 previews a minute per user |
| `/imports/marks/*` (see "Data imports") | `academics.exams.manage`                                            | last year's marks: dry run, report, commit, undo                                                                                                                                         |

- **Statuses.** An exam is `draft` → `marks_entry` → `moderation` → `published`; a paper `draft` → `submitted` →
  `moderated` / `approved` → `published`. Marks entry writes `draft` and `submitted`; what moves a paper on from
  there is the next section ("Moderation, publishing and report cards").
- **Marks entry takes marks only while the exam is in `marks_entry` and the paper is a `draft`.** Anything else is
  `409 paper_locked`, for every role: a submitted paper refuses saves, submits and sheet previews server-side, the
  teacher's and the exam cell's alike. The paper row is taken `FOR UPDATE` (its exam `FOR SHARE`) in each write, so a
  save and a submit never interleave.
- **Validation** (`400 marks_invalid`, `details` naming each row): whole or half marks from 0 to the paper's max
  (`over_max`, `not_a_mark`), a student of the class (`not_in_class`), once per save (`repeated`), never marks and
  absent together (`absent_with_marks`); on submit, every student needs marks or absent (`blank`). Nothing of a refused
  request is kept. The database checks the max too (trigger `marks_within_max`) and the half-mark rule (a CHECK).
- **Who.** A teacher enters marks on papers of the class-subjects she teaches (her `subject_teachers` rows or a lesson
  in this year's timetable, as homework); as class teacher she may read her class's other papers, not enter them (403,
  the same as for a paper that doesn't exist). The exam cell is the admin (whole school): any paper still open. The
  principal reads. Parents get 403 until Prompt 26 publishes results.
- **The exam cell's stage** (`paperStage`): published with its exam; moderated once approved; submitted when
  someone submitted it; a draft when some marks are in (a complete draft is still a draft: since Prompt 26 only a
  submitted paper can be approved); otherwise not started.
- **Grades** come from the school's `grading_scheme` (Prompt 8: CBSE 8-point, ICSE A–F, state board), with the bands in
  `shared/onboarding-catalog.ts`; the pill colour follows the band (`gradeVariantFor`; for CBSE the app's
  `gradeVariant`).
- **The marks sheet** (Import from Excel on the teacher's screen): read with Prompt 10's readers and limits; the
  header row must have a roll column and a marks column (a name column is optional and, when there, must match the
  roll's student, or the row is "Roll 17 not found"); `AB` is absent; a roll twice is flagged on both rows. The
  teacher's screen fills the valid rows, and she saves or submits them as typed marks.
- **Last year's marks** (import kind `marks`, `past_marks`): one row per student, earlier academic year (default: the
  year before this one), exam and subject (by code, name or short name), with the max marks and the class last year;
  `AB` is absent. The same marks again are "existing"; different marks for the same student, exam and subject are an
  error (undo first). Undone by the generic undo (deletes the rows), refused once a row has changed.
- **Seed:** the demo's June Class Test (out of 20) and Unit Test 1 (out of 25), published on 3 Jul and 28 Aug with every
  mark in and a frozen report card per student (the seed publishes them through the API's own publish, as of their
  day, telling nobody), and the Mid-term in marks entry: the 17 papers with every mark in are submitted by the teacher
  who takes each (so the exam cell opens at 17 of 24 with something to approve), Maths is entered up to roll 32 for
  10-A ("32 of 40 entered", Priya's to finish) and blank for 9-B and 8-A, Social Science is blank. Every student has
  a term remark and co-scholastic grades for the card. A re-seed adds only what is missing (an exam or paper the
  school doesn't have; never a mark on a paper it does, and never anything on a paper someone approved), and gives a
  published exam seeded before 0026 its report cards; `--reset` and the training sandbox's reset clear them.

## Moderation, publishing and report cards (Prompt 26; PRD ACA-3, ACA-4, ACA-5)

Contract and rules: `shared/exams.ts` (the paper's state machine `PAPER_TRANSITIONS`, `examStatusFor`,
`moderationKind`, `publishBlockers`) and `shared/report-cards.ts` (a result's maths: totals, grades, rank, class
averages, attendance; the frozen card; the analysis). Code: `src/exams/moderation.ts`, `publish.ts`, `cards.ts`,
`results.ts`; `src/routes/exam-moderation.ts`, `report-cards.ts`; migration `0026_moderation.sql`.

| Endpoint (`/api/v1`)                              | Who                                                       | What                                                                                                                                                                                        |
| ------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT /exam-papers/:id/moderation`                 | `academics.marks.moderate` (the exam cell: admin)         | `{ reason, rows: [{ studentId, marks, absent, expected }] }`: changes marks on a submitted paper (moderation) or a published one (a correction); audited `marks.moderate` / `marks.correct` |
| `POST /exam-papers/:id/approve`                   | `academics.marks.approve` (admin, principal)              | submitted → `approved`, or `moderated` when a mark was changed in moderation; every student needs marks or absent (audited `marks.approve`)                                                 |
| `POST /exam-papers/:id/send-back`                 | `academics.marks.approve`                                 | `{ reason? }`: submitted → draft, the submitter cleared, the reason kept for the teacher (audited `marks.send_back`)                                                                        |
| `POST /exam-papers/:id/reopen`                    | `academics.marks.approve`                                 | approved or moderated → submitted: the approval withdrawn (audited `marks.reopen`)                                                                                                          |
| `POST /exams/:id/approve-all`                     | `academics.marks.approve`                                 | `{ paperIds }`: exactly those papers, all or none (409 `transition_blocked` names each that has moved on or has a blank)                                                                    |
| `POST /exams/:id/publish`                         | `academics.results.publish` (admin, principal)            | all or nothing: every paper approved; a frozen report card per student; papers and exam published; families told (audited `exam.results_published`)                                         |
| `GET /students/:id/results`                       | `academics.view`: own children, own class, or the school  | the student's published results this year, each with its frozen card, and the class's exams still to come (name and dates only)                                                             |
| `GET /exams/:id/report-cards?sectionId=`          | `academics.view`: the school, or a class teacher's class  | a class's cards in roll order: the frozen ones (the print run), or before publishing a preview for those who may publish (`published: false`, version 0)                                    |
| `GET /exams/:id/analysis`                         | `academics.view`, whole-school roles                      | a published exam from its frozen cards: every student's score, class and subject averages, and the published exam before it (for the drops)                                                 |
| `PUT /exams/:examId/report-card-notes/:studentId` | `academics.marks.enter`: the class teacher, the exam cell | `{ remark?, coScholastic? }` for the student's card, until the exam is published (audited `report_card.note`)                                                                               |
| `POST /exams/:id/report-cards/reissue`            | `academics.results.publish`                               | `{ studentIds, reason }`: a new version of each card whose result a correction changed; the old one kept, retired; families told (audited `report_card.reissue`)                            |

- **The state machine.** A paper moves only `draft → submitted → approved | moderated → published`, back by
  `send-back` (submitted → draft) and `reopen` (approved | moderated → submitted). Anything else is
  `409 transition_not_allowed`, and the database refuses it too (trigger `exam_papers_guard_status`, SQLSTATE `EX001`).
  An exam is in `moderation` exactly while none of its papers is a draft (set by the writes themselves; a send-back
  puts it back in `marks_entry`) and never leaves `published` (trigger `exams_guard_status`, `EX002`, which also
  refuses to publish an exam that has a paper not published).
- **Locks, so two decisions never both win.** Every write takes the exam's row first (`FOR SHARE` when it leaves every
  status alone: a draft save, a moderation edit; `FOR UPDATE` when it may move one: submit, send back, approve, reopen,
  publish), then the paper(s) `FOR UPDATE` in id order. An approve and a send-back of one paper at the same moment:
  one answers 200, the other 409.
- **The marks lock is in the database** (trigger `marks_guard`, `EX003`). A mark is inserted, changed or deleted only
  (a) while its exam is in marks entry and its paper a draft, or (b) on a submitted paper, or a published one, by an
  `INSERT`/`UPDATE` whose transaction carries a moderation context (`app.marks_moderation`: who and why), in which
  case the trigger itself writes the change to `mark_moderations` (who, when, old, new, the reason, `moderation` or
  `correction`). So no route, job or hand-written SQL as `app_user` changes a locked mark without its trail, and an
  approved paper takes no change at all until it is reopened. `mark_moderations` is append-only and takes rows only
  from that trigger.
- **The exam cell on a draft fills blanks only.** On a paper the teacher still has, anyone but a teacher
  (`PUT …/marks`, `POST …/submit`) may enter a mark where there is none; changing or clearing one already entered is
  `409 conflict` (except a mark the caller entered itself: a typo in its own fill-in). A teacher's mark changes only
  by her own hand, or after she submits, as a moderation edit.
- **Never over a mark you didn't see.** Every row of a moderation edit names the mark it was made on (`expected`:
  marks or absent; `null` for "no mark"). If the saved mark is anything else the request is `409 marks_changed` with
  each conflict in `details`, and nothing is written. The exam cell's entry on a draft paper (`PUT …/marks`) sends
  `expected` too; a teacher's own entry doesn't have to.
- **Who.** A teacher holds none of the three actions (403). The exam cell (admin) moderates, approves and publishes;
  the principal approves, sends back, reopens and publishes but never changes a mark. Each also needs the school's
  Academics level for the role (Edit for the admin, Approve for the principal), so Settings can switch them off.
- **Publishing** (`src/exams/publish.ts`) is one transaction: the exam and every paper locked; every paper approved
  with a mark or absent for every student of its class, else `409 transition_blocked` listing each blocker and nothing
  changes; a card frozen per student (version 1); the papers, then the exam, published on the school's day; a bell
  item `notice.results` per parent account and child (it names the child and the exam, never a mark), pushed through
  the message gateway by the `results-push` job (or the request, when the queue isn't running). Nothing unpublishes
  an exam.
- **The frozen card** (`report_cards.data`, `ReportCardData`): the school's letterhead, the student, guardians, class
  teacher and principal as they were; each subject's marks, grade (the school's scheme) and class average; total,
  percentage, rank among classmates with marks in every paper (ties share a rank; absent from a paper: no rank);
  attendance from the start of the year to the publishing day (a half day counts 0.5); co-scholastic grades and the
  class teacher's remark (`report_card_notes`). A card's content never changes and a card is never deleted
  (trigger `report_cards_guard`).
- **Rank "of N" and the published date.** `rankOf` is the number of students ranked (marks in every paper), not the
  class size; the card also carries `classSize`, and the screens print both ("Rank 3 of 24 ranked · class of 40").
  `published_on` and a card's `issued_at` are the real day and time (the server's clock in IST) for every school, the
  demo included: its fixed day is for its seeded data, not for when someone presses Publish.
- **A correction after publishing** is a moderation edit on a published paper (kind `correction`), made for the
  class the cards were issued to (a student who has left the section since still has a card to correct). The cards
  stay as issued (staff see `outdated: true` on a card whose result would differ now) until
  `POST …/report-cards/reissue` writes the next version for the students named: only the result changes, ranked
  among the same classmates the card was issued with, the old version stays in the table (`is_current false`), and
  the family gets a new bell item. A correction that moves a classmate's rank leaves that classmate's card
  `outdated` too, until it is reissued as well.
- **What a family can read:** only `GET /students/:id/results`, only for their own children (anyone else's, or no
  student at all, is the same 403), and only cards of published exams (the query joins on the exam's status). Their
  copy leaves out the class averages and the staff's `outdated` flag (`forFamily`); the rank stays, as on the card
  the school hands out. The marks table, moderation notes and other students' results have no route for a parent.
- **The purge.** A locked mark, a trail row or a report card is deleted only under `app.exam_purge` for a demo,
  training or draft school (`exam_purge_allowed`), as the fee ledger is under `app.ledger_purge`: the seed's
  `--reset`, the demo reset and `reset_training_sandbox` set it around the exam tables. A live school's never go.

## Staff leave, holidays and claims (Prompt 28; PRD HR-1, HR-2)

Contract and rules: `shared/hr.ts` (counting a request's days on the school's calendar, the year's entitlement, the
balance derived from the ledger, who decides and who cancels, a claim's states). Code: `src/hr/` (`common.ts`,
`balances.ts`, `leave.ts`, `holidays.ts`, `claims.ts`, `notify.ts`), `src/routes/hr-leave.ts`, `hr-holidays.ts`,
`hr-claims.ts` (zod in `hr-schemas.ts`), migration 0027.

Prompt 14 made `student_leave_requests` (a parent applies for a child) and `staff_attendance`; it made no staff leave
table. Staff leave has a type, a balance, pay and a different approver, so it has its own tables; the two Prompt 14
tables are unchanged.

| Endpoint (`/api/v1`)                      | Who                                             | What                                                                                                                                                              |
| ----------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /hr/leave/me`                        | `hr.leave.apply`, own staff record              | `ApiMyLeave`: the year, the school's day, leave types, the calendar (working weekdays, holidays), the person's balances and requests                              |
| `POST /hr/leave/requests`                 | `hr.leave.apply`, own staff record              | apply (`typeCode`, `from`, `to`, `halfDay?`, `reason`): 201, pending; audited `staff_leave.apply`; the deciders' bells                                            |
| `POST /hr/leave/requests/:id/decision`    | `hr.leave.decide` (principal, admin)            | approve or reject with a note; never one's own (403 `own_request`); once (409 `already_decided`); audited `staff_leave.approve` / `.reject`; the applicant's bell |
| `POST /hr/leave/requests/:id/cancel`      | `hr.leave.apply`                                | the applicant (pending, or approved and not started), or someone who decides leave (anyone else's, at any time); audited `staff_leave.cancel`                     |
| `GET /hr/leave/requests`                  | `hr.view`, whole school                         | `Page<ApiStaffLeaveRequest>`, waiting first: `status`, `staffId`, `from`, `to`, `page`, `limit`                                                                   |
| `GET /hr/leave/balances`                  | `hr.view`, whole school                         | every current staff member's balance per type                                                                                                                     |
| `POST /hr/leave/adjustments`              | `hr.edit`, whole school                         | an adjustment entry (`staffId`, `typeCode`, signed `halfDays`, `reason`); never one's own balance; audited `leave_balance.adjust`                                 |
| `GET /hr/leave/away?from=&to=`            | `hr.view`, whole school                         | who is on approved leave on which days (≤ 62 days): the who's-away calendar and the timetable's cover list. Never a reason                                        |
| `GET /hr/leave/unpaid?month=YYYY-MM`      | `hr.view`, whole school                         | approved leave without pay in the month, per person: payroll's loss of pay (Prompt 29)                                                                            |
| `GET /hr/holidays`                        | anyone signed in at the school                  | the current year's holiday list and working weekdays                                                                                                              |
| `POST /hr/holidays`, `PUT`/`DELETE …/:id` | `hr.edit`, whole school                         | add, change, remove a holiday; each answers `{ holiday, recounted }`; audited `holiday.create` / `.update` / `.delete`                                            |
| `POST /hr/claims/receipt-uploads`         | `hr.claims.submit`, own staff record            | a signed PUT link for the bill (PDF, JPEG or PNG, ≤ 10 MB)                                                                                                        |
| `POST /hr/claims`                         | `hr.claims.submit`, own staff record            | submit (`type`, `amountPaise`, `expenseDate`, `description`, `receipt?`): 201, `CLM-0001` …; audited `staff_claim.submit`; the deciders' bells                    |
| `GET /hr/claims/me`                       | `hr.claims.submit`, own staff record            | the person's own claims                                                                                                                                           |
| `GET /hr/claims`                          | `hr.view`, whole school                         | `Page<ApiClaim>`, waiting first: `status`, `staffId`, `payrollMonth`, `page`, `limit`                                                                             |
| `POST /hr/claims/:id/decision`            | `hr.claims.decide` (principal, admin)           | approve or reject with a note; never one's own (403 `own_claim`); once (409); audited `staff_claim.approve` / `.reject`                                           |
| `POST /hr/claims/:id/payout`              | `hr.claims.pay` (admin, accountant)             | `{ method: 'payroll', payrollMonth }` (stays approved: ready for that run) or `{ method: 'separate', paidOn?, reference? }` (paid now); audited                   |
| `GET /hr/claims/:id/receipt`              | `hr.claims.submit` (the claimant), or `hr.view` | a 5-minute signed download link                                                                                                                                   |

- **Permissions.** Fixed actions (`shared/permissions.ts`): anyone on the staff applies for their own leave and
  submits their own claims (their own staff record only; non-teaching staff too, who have no table column). The
  principal and the admin decide (they also need the school's HR view). The admin and the accountant pay a claim (with
  HR edit). Holiday edits and balance adjustments are the table's `hr.edit`. A role limited to its own records gets 403
  for someone else's request, claim or bill whether or not the id exists.
- **Nobody decides their own, or pays their own claim.** The route refuses it, and for decisions so does the row: a CHECK on `staff_leave_requests` and
  `staff_claims` (the decider's staff record and account must differ from the applicant's). So the principal's own
  request goes to an admin, and an admin's to the principal or another admin.
- **A balance is never stored.** It is the sum of `leave_balance_entries` for the person, type and year: `grant` (the
  type's quota, pro rata by the months left for someone who joins during the year), `carry_forward` (posted at the year
  rollover, Prompt 34; the type's cap and the rule `carryForwardHalfDays` are here), `adjustment` (HR, with a reason),
  `leave` (an approved request's debit), `leave_reversal` (its cancellation) and `leave_recount` (a holiday changed).
  The table is append-only for every role (UPDATE and TRUNCATE refused by trigger; DELETE only at the demo school, a
  training sandbox or a draft school). The year's grant is posted the first time anything is written for the person
  (one per person, type and year: a unique index); until then a read adds it from the same rule, so reads never write.
  Days are **half days as integers** (a full day is 2).
- **Day counts** use the school's real calendar: its working weekdays (the timetable's settings; Monday to Saturday
  until saved; Sunday never) and the one holiday list. A request stays inside one academic year, is at most 92 days,
  may be applied for up to 7 days after it was taken, and must have at least one working day. Pending requests hold
  their days: a new request can take only `available − pending`, and HR can't adjust a balance below what is waiting.
  An approval counts the days again and needs the balance itself to cover them (two waiting requests that no longer
  both fit: the first approved takes the days, the second gets 409). Leave for a day the person is assigned to cover a
  class isn't approved until that cover is moved (409 `covering`).
- **Concurrency.** Every write on one person's leave takes that person's advisory lock, and counts days under the
  calendar's shared lock; a holiday change takes the calendar's exclusive lock. So two applications can't both take the
  last days of a balance, two approvals of one request can't both debit it (the second gets 409), and no count is made
  on a holiday list that is changing. Backstops in the database: one `leave` entry per request, and one approved leave
  per person per day (`staff_leave_days`' primary key).
- **A calendar change counts leave again.** Adding, moving or removing a holiday (here, or a holiday added from
  Communication → Calendar), or changing the working weekdays in the timetable's settings, counts the requests it
  touches again in the same transaction: an approved request's days are rewritten whenever the set of days differs (a
  holiday moved inside a leave changes the dates, not the count) and a `leave_recount` entry is posted for any
  difference in the count; pending requests get their new count. A change of the working weekdays has no date of its
  own, so it counts only days from the school's day onward: leave already taken stays as it was taken and debited. A working day that comes back is debited even when
  the balance can't cover it (the leave was approved); the answer and the audit entry say how many balances went below
  zero (`overdrawn`, `leaveOverdrawn`) so HR can adjust.
- **Approved leave elsewhere.** `staff_leave_days` has one row per working day of an approved request. Staff
  attendance reads them with its own rows (`src/attendance/staff-days.ts`: a day of leave without a check-in reads as
  `leave`, or `halfday`; a check-in on a day of leave is refused), the timetable leaves a teacher on leave for the
  whole day out of the free teachers and refuses them as cover, and payroll reads the unpaid rows
  (`unpaidLeaveIn(scope, month)`). Nothing is copied into `staff_attendance`, so a cancelled leave simply stops showing.
- **Leave types** are per school (`leave_types`); a school with none has the defaults of `shared/hr.ts` (CL 12 days,
  SL 10, EL 15, LOP unpaid), written the first time the school writes leave. There is no editor yet.
- **Claims** are integer paise and never change once submitted: `app_user` may update only the decision, payout and
  payment columns, and a claim (like a leave request and a ledger entry) is never deleted at a real school. An expense
  is claimed within 365 days; a separate payment is dated between the claim's submission and today; one bill backs one
  claim (a unique key). The bill is uploaded to
  `schools/<school>/claims/<claimant's staff id>/<upload id>/<file name>`; the claim names the upload and the API
  rebuilds the key from the session's school and the claimant (never from the request) and checks the stored file's
  size and type. A CHECK keeps a key inside its school's prefix. For payroll: `claimsForPayroll(scope, month)` lists
  approved claims set for the month, and `settlePayrollClaims(scope, clock, month, paidOn, actor)` marks them paid in
  the run's own transaction (`src/hr/claims.ts`).
- **Notifications** (`src/hr/notify.ts`, through `src/notifications` and the message gateway only): a request or claim
  reaches the principal's and the admins' bells (`notice.leave`, `notice.claim`), its outcome the applicant's
  (`notice.leaveApproved` / `Rejected` / `Cancelled`, `notice.claimApproved` / `Rejected` / `Paid`), pushed by the
  `staff-notice-push` job (purposes `staff_leave`, `staff_claim`). They carry the type and first day, or the claim's
  number and amount: never a reason or a description.
- **The school's day** is the IST date, or the demo school's fixed day (10 September 2026).
- **Seed:** the demo's four leave types, every staff member's balance as a ledger (grant, the seeded approved
  requests, and a "Leave taken before School OS" adjustment, so Priya reads CL 8 of 12, SL 10 of 10, EL 11 of 15), the
  mock's seven leave requests (two waiting) and eight claims (three waiting; bills are placeholders locally). Test
  School B has one waiting request and one waiting claim.

## Usage, cost and margin per school (Prompt 31; PRD BILL-1, BILL-2)

Platform → Usage & cost shows, for an IST month, what each school used, cost and earned, and the platform totals.
Rules and contract: `shared/usage.ts`; queries and writes: `src/platform/usage.ts`; routes: `src/routes/platform-usage.ts`;
tables: migration `0028_usage.sql`; screen: `src/pages/platform/UsageCost.tsx`.

**Who can reach it.** The platform team only: every route is `permission('platform')` and runs in `withPlatform` as
`platform_app`. A school session gets 401, and `app_user` has no grant and no policy on the three tables, so no school
request can read or write a row whatever it sends. `platform_app` has no BYPASSRLS: it reads `message_log`, `students`
and the file tables through its ordinary cross-school SELECT policies, and counts sessions (which it can't read)
through 0006's `school_activity`. The migration adds no SECURITY DEFINER function. Responses carry counts and amounts
per school, never a person.

| Route                                 | Who   | What                                                                          |
| ------------------------------------- | ----- | ----------------------------------------------------------------------------- |
| `GET /api/platform/usage`             | team  | `?month=YYYY-MM` (default: this month) → `UsageReport`                        |
| `GET /api/platform/usage/schools/:id` | team  | one school's month, day by day, next to its message log's sums                |
| `POST /api/platform/usage/refresh`    | team  | `{ month }`: record an open month again now                                   |
| `PUT /api/platform/usage/costs`       | owner | `{ month, category, amountPaise, note? }`; audited (`usage.cost_changed`)     |
| `POST /api/platform/usage/close`      | owner | `{ month, confirm, acceptedWarnings }`; audited (`usage.month_closed`); final |

**Where each figure comes from.**

- **Messages, messaging cost, billed messaging:** `usage_daily`, one row per school and IST day, per channel (sms,
  whatsapp, email, push): messages handed to the provider (`status = 'delivered'`), `SUM(provider_cost_paise)` and
  `SUM(billed_paise)` of the `message_log` rows created that day. `recordUsage` rebuilds these in full from
  `message_log` each time (a day whose rows are gone goes back to zero), so while a month is open they can't drift;
  the report also carries the live `message_log` sums per school and says when they differ (messages newer than the
  last recording). A message belongs to the IST day it was created on: 23:59:59 on the 30th is that month, midnight
  is the next.
- **Students, files, price, billing:** each school's facts on a day, recorded for the current IST day only (they
  describe the present and are never rebuilt for a past day): active students, the recorded sizes of uploaded files
  (student and staff documents, import sheets, circular and homework attachments, claim bills; not read from S3), the
  lifecycle state, the monthly price, and whether billing had started (a real school, live or suspended, with a price
  and `billing_starts_on` on or before the day). A month uses the latest day that has facts.
- **Active users:** people with a session seen since the month began, as counted when the day's facts were recorded;
  the month shows the highest such count (ended sessions are deleted, so later counts can only lose people).
- **Shared running costs:** `platform_costs`, typed in by an owner per month (`aws`, `other`), in paise. Nothing calls
  AWS. A month with nothing entered uses the latest earlier month's amount and says "carried forward".
- **Infrastructure share:** the month's total split across the listed schools in proportion to their students
  (`allocateByWeight`: largest remainder, so the shares add up to the total to the paisa; equal shares if no school
  has students). Every listed school takes a share, the demo school and sandboxes included, so the platform total
  carries the whole bill.
- **Revenue:** for a school being billed, its monthly price (in full, not prorated) plus its billed messaging. The
  demo school, a training sandbox and a school whose billing has not started earn nothing; their costs still show.
- **Margin** = revenue − messaging cost − infrastructure share; **margin %** = margin ÷ revenue (none without
  revenue), shown with words against the 80% target (On target, Below target, Loss, No revenue).
- **Platform totals** are the sums of the school rows (`buildUsageMonth`), so they always equal the schools.

**The daily job** (`usage-daily`, 23:55 IST, `runUsageJob`): records today's facts for every school that isn't
offboarded and rebuilds the message figures from the first of the month a week ago to today. A run that starts late,
in the first six hours of the next day, records the day that has just ended (`usageJobInstant`), so a restart at
midnight doesn't leave the day, or the month, without facts. Without a platform database the job logs an error and
records nothing. "Record usage now" records one open month on demand (today's facts only if it is this month).

**Closing a month.** From six hours after a month ends (IST; `CLOSE_GRACE_MS`, so the last messages, which are logged
a little after they are dispatched, are in `message_log`) an owner can close it. Under the month's advisory lock
(`usage_month_lock`) its message figures are rebuilt one last time, every cost category gets the month's own row (the
amount carried from the latest earlier month, with `carried_from`, or ₹0 if never entered), and the month goes into
`usage_months`. From then on 0028's triggers refuse every insert, update and delete on that month's `usage_daily`
and `platform_costs` rows (`UM001`), whoever asks, `usage_months` is append-only, and the report reads only the
month's own rows: a cost entered later for an earlier month, or a late `message_log` row, changes nothing in it (the
report then says the log has changed). A close needs an AWS amount (entered or carried) and the month typed again.
What the close would fix for good and the owner may not intend is listed as `closeWarnings` (a carried or missing
cost; a school whose billing has started but which the month's recorded figures don't bill; a school with no facts).
The owner sends back exactly the list they were shown (`acceptedWarnings`); if it has changed, the close is refused
with the new list. The audit entry is written from the same closed report that is returned. Messages logged later for
a school outside the closed figures are reported as `loggedAfterClose` (they are in no closed month).
There is no reopen. Costs can be entered for the last 24 months only.

**Invoices (Prompt 32).** A closed month is billed from its frozen `usage_daily` rows ("Billing and GST invoices"
below). Once a school's month is invoiced, its revenue on this page is what the invoices charged before GST, net of
credit notes; until then it is the estimate above. Each row says which.

**Local demo.** `npm run db:seed` with `DEMO_PLATFORM_PASSWORD` set adds, on a developer's machine only
(`src/db/seed/usage-demo.ts`): "Pilot School One" (60 students, taken live through the real handover functions, billing
from the first of last month), made-up `message_log` rows for Aarambh and the pilot for last month and this month,
and last month's costs (only if none are entered yet). The current month's costs are left to be carried forward. The
made-up billed messages count towards Aarambh's messaging cap like real ones.

## Billing and GST invoices (Prompt 32; PRD BILL-3, BILL-4)

Platform → Billing issues the platform's GST invoices to schools. Rules and contract: `shared/billing.ts`; queries and
writes: `src/platform/billing-*.ts`; routes: `src/routes/platform-billing.ts`; tables: migration `0030_billing.sql`;
screens: `src/pages/platform/billing/`.

**Who can reach it.** The platform team only: every route is `permission('platform')` and runs in `withPlatform` as
`platform_app` (no BYPASSRLS). A school session gets 401; `app_user` has no grant and no policy on any `billing_*`
table, and can't set `schools.billing_email`. Schools have no billing page: an invoice reaches a school by email and
as the PDF the owner prints. The migration adds no SECURITY DEFINER function. Owners write; support reads.

| Route                                              | Who         | What                                                          |
| -------------------------------------------------- | ----------- | ------------------------------------------------------------- |
| `GET`, `PUT /api/platform/billing/settings`        | team, owner | the supplier's details (audited `billing.settings_changed`)   |
| `GET`, `PUT /api/platform/billing/schools/:id`     | team, owner | a school's plan, price, discount, billing email, GSTIN        |
| `GET /api/platform/billing/month`                  | team        | `?month=` (default last month): every school and its invoices |
| `POST /api/platform/billing/drafts`                | owner       | `{ month }`: prepare the closed month's drafts                |
| `GET /api/platform/billing/drafts/:school/:month`  | team        | the draft as it would be issued now (not a tax invoice)       |
| `POST /api/platform/billing/invoices`              | owner       | `{ schoolId, month, contentHash }`: issue (201)               |
| `GET /api/platform/billing/invoices[/:id]`         | team        | the list (`?filter=all                                        | outstanding                                    | overdue | paid`), one invoice |
| `POST .../invoices/:id/payments`                   | owner       | `{ amountPaise, paidOn, mode, reference, note? }`             |
| `POST /api/platform/billing/payments/:id/reversal` | owner       | `{ reason }`                                                  |
| `POST .../invoices/:id/credit-notes`               | owner       | `{ reason, lines? }` (no lines: everything left)              |
| `GET /api/platform/billing/credit-notes/:id`       | team        | one credit note (the print view)                              |
| `POST .../invoices/:id/notices`                    | owner       | `{ kind: invoice                                              | reminder }`: email through the message gateway |
| `POST .../invoices/:id/suspend-school`             | owner       | `{ confirm: the invoice number }`; never automatic            |

**The rules** (each is a tested function in `shared/billing.ts`, and the page states them):

- **What is invoiced.** One invoice per school per month, from the **closed** usage month: the subscription, plus one
  line per channel with what `usage_daily` says the school was billed (cost + markup, frozen by the close) from the
  day its billing started (messages of UAT and handover days are never invoiced). The demo school, training sandboxes
  and schools whose billing has not started are never invoiced (`billableWindow`, and the database's own BL001).
- **No day twice.** The database refuses a subscription line over days another standing line of the school covers
  (BL008), whatever order months are issued in. A subscription line "stands" until it is credited in full; a partly
  credited line still covers its days (to re-bill a subscription, credit the whole invoice and issue the month
  again). An annual term is not started while an earlier month that was never invoiced still has subscription days
  to invoice (the draft says which month comes first); a month whose annual term would overlap a later invoice is
  shown as "can't be invoiced" with the way out (credit that invoice in full, or change the plan). A month credited
  in full and not re-billed holds nothing up. An offboarded school starts no new annual term: its last days are
  charged by the day.
- **Price.** The monthly price is the one `usage_daily` recorded on the month's latest day with facts (a price
  changed mid-month applies to the whole month); when the month recorded none, the school's price now, and the
  invoice says so. The plan and the annual discount are the school's when the draft is built.
- **Monthly plan.** Price × days on the service ÷ days in the month, rounded half up to the paisa
  (`prorateMonthly`); the days run from `billing_starts_on` to the offboarding day, both included; a full month is
  exactly the price; suspended days are charged. Neither the prompt nor the PRD gives a proration rule: this one is
  ours, stated on the page and on a prorated invoice.
- **Annual prepay.** 12 × the price less `annual_discount_pct` (`annualPrepay`), invoiced with the first month of each
  12-month term; the term's other months carry messaging only (no invoice when there is none). Which days are already
  paid for is read from the standing invoices' subscription lines (`cover_from`, `cover_to`), so a plan change
  mid-term never bills a day twice.
- **GST.** 18% on every line (`GST_RATE_BP`; the migration CHECKs `rate_bp = 1800`). Place of supply = the school's
  state; the supplier's state gives CGST 9% + SGST 9%, any other IGST 18% (`taxRegimeOf`). Tax is per line, each
  component rounded half up on its own (`lineTax`); totals are the sums of the lines (`sumLines`), never rounded to
  the rupee. GSTINs are checked for format, check digit and state (`gstinProblem`); nothing calls the GST portal. A
  school without a GSTIN is invoiced as unregistered, and the invoice says so.
- **Numbers.** `INV/26-27/00001`, `CRN/26-27/00001`: one series per financial year (April–March) of the document's
  own date, in `billing_number_series`, taken `FOR UPDATE` last in the document's transaction (gapless, never reused).
- **Corrections.** Only by credit note (`creditForLine`: part of a line at the line's rate; everything left credits
  exactly the tax left). An invoice credited in full can be replaced by a new revision with a new number.
- **Balance.** Total − credit notes − payments not reversed (`invoiceBalance`). Never stored. Standing in words:
  Unpaid, Part paid, Paid, Overdue, Credited in full. A payment is dated from the invoice date to today; for a
  replacement, from the date of the month's first invoice, so a payment made against the invoice it replaces is
  reversed there and recorded on the replacement with its true date. A credit due to a school (credit notes after
  payment) is shown, and refunded outside School OS.
- **Amount in words.** From whole paise, Indian system, paise named before their number: "Rupees eleven thousand
  eight hundred and paise fifty only" (`amountInWordsPaise`).

**Drafts, then Issue.** A draft (`billing_invoice_drafts`) is the document as it would be issued now, stored with a
content hash by the daily job (`billing-drafts`, 06:30 IST) or "Prepare drafts". It is not a financial record: no
number, rebuilt or removed freely. Issue rebuilds the document, and refuses unless it is exactly the stored draft the
owner sent back (so what is issued is what was read), nothing blocks it (the supplier's details are complete, the
school has an address, a state and a valid GSTIN or none), and the month has no standing invoice. Under the
school-month advisory lock (`billing_lock`), with `UNIQUE (school_id, period_month, revision)` as the guarantee, two
issues of one month can't both succeed.

**What the database enforces** (0030; every trigger `ENABLE ALWAYS`): issued invoices, lines, credit notes, payments,
reversals and notices are append-only for every role (UPDATE, DELETE, TRUNCATE refused; `platform_app` has only SELECT
and INSERT); a series moves one step at a time; an invoice's number is the series' own and follows the one before it
(BL002); never a demo, training or not-yet-billing school (BL001); a replacement only of an invoice credited in full
(BL003); each line's GST arithmetic, and each messaging line equal to the closed month's `usage_daily` (BL005);
totals equal the sums of the lines at commit, so a line can't be added later (BL004); a credit never exceeds what is
left on a line and carries exactly the rule's tax (BL006); a payment never exceeds what is outstanding (BL007).
`platform_app` can move a series one step (it has to, to take a number): a step taken with no document, which only
direct SQL could do, would make every later issue of that year fail BL002, and needs a new migration to repair.

**Supplier details** are whatever an owner typed into Billing → Supplier details (legal name, address, state, GSTIN,
bank account, SAC codes, payment terms, grace days), audited with the account number masked. Nothing in the code names
a company or a SAC code. Until they are complete, invoices are drafted and not issued. An issued invoice keeps the
details it was issued with (`billing_invoices.particulars`).

**Sending, overdue, suspend.** "Send invoice" and "Send reminder" email the school's `billing_email` through the
message gateway with purpose `platform_invoice` (a system purpose: never billed to the school, logged in its
`message_log`); the email transport is the logging stub unless SES is configured. There is no payment gateway and no
payment link: a payment is recorded by hand. Reminders are an owner's button, not a timer (payments are entered by
hand, so a timer would chase schools that have paid). An invoice is overdue the day after `due_on`; once the grace
period is over and a reminder went out after the due date, an owner may press "Suspend school", which moves the school
Live → Suspended through `transition_school` with the invoice as the reason. Nothing suspends a school by itself.
Each notice records whether a real provider took it (`billing_notices.live`): with the logging stub the page says
"Logged only, not sent", and Suspend then also needs the owner's confirmation that they contacted the school
themselves (written into the suspension's reason). The email carries the invoice's particulars in text, not the PDF:
the owner prints the invoice and sends the signed PDF.

**Usage & cost.** Once a school's month is invoiced, its revenue there is what the invoices charged before GST and
after credit notes (`recognisedInMonth` spreads an annual line over its term by the day); until then it is Prompt
31's estimate. Each row says which (`revenueSource`), and the platform totals remain the sums of the rows. So a
closed month's revenue (not its usage or costs) still moves when its invoice or a credit note is issued later.

**Local demo.** `npm run db:seed` (with `DEMO_PLATFORM_PASSWORD`, a developer's machine only) also enters placeholder
supplier details that are plainly not a real company (`src/db/seed/billing-demo.ts`) and gives Pilot School One an
address, a made-up GSTIN and a billing email. It closes no month and issues nothing.

**Not built** (decisions for the owner): a Razorpay payment link for the platform's own invoices; e-invoicing (IRN);
a PDF attached to the email (the PDF is the print view); TDS on payments; refunds of a credit due.

## Dashboards and reports on real data (Prompt 27; PRD ACA-6, CMP-5)

The whole-school figures behind the admin dashboard and the principal's screens, per-person attendance and fee
status, the reports the viewer reads from the server, the compliance checks, and report exports. The contract and the
pure rules (attendance percentages and the "below" rule, the school's attendance from the day's registers, fee status
from an account's dues, the syllabus averages, the "Needs attention" list) are `shared/dashboards.ts`; the route is
`src/routes/dashboards.ts` (zod schemas in `dashboards-schemas.ts`); the queries are `src/dashboards/` (`facts.ts`,
`cache.ts`, `directory.ts`, `reports.ts`, `exports.ts`, `compliance.ts`). No migration: nothing is stored.

| Endpoint (`/api/v1`)                        | Permission                      | What                                                                                                           |
| ------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GET /dashboard/school`                     | `dashboard.view`, whole school  | `ApiSchoolDashboard`: the tiles and the alerts; each block needs its own module's View (dues: `fee_dues`)      |
| `GET /dashboard/students`                   | `students.view` + scope         | each student's attendance this year (`attendance.view`) and fee status (`finance.view` + `fee_dues`), in scope |
| `GET /dashboard/staff`                      | `attendance.view`, whole school | each staff member's attendance this year                                                                       |
| `GET /reports/below-threshold?threshold=&…` | `reports.view`, whole school    | students under 75 / 80 / 85 / 90 % this year, lowest first (+ `attendance.view`, `students.view`)              |
| `GET /reports/data-gaps?className=`         | `reports.view`, whole school    | active students with no APAAR id (+ `students.view`)                                                           |
| `GET /compliance`                           | `reports.view`, whole school    | the six filings' readiness checks from the school's own records                                                |
| `POST /reports/exports`                     | `reports.export`, whole school  | a CSV file (attendance register, below-threshold, syllabus pacing, data gaps); audited `report.export`         |

- **Every figure is its source's.** `computeSchoolFacts` reads each figure with the query or rule its own screen
  uses: `overviewOn` for today's registers and head counts (the console's Today), `listPlans` for the syllabus (the
  academics screens), `schoolDues` for the ledger (the fee summary and the defaulters list), `staff_attendance` for the
  staff day. So a tile and the screen behind it agree by construction; `dashboards.test.ts` compares each figure with
  the module's own endpoint **and** with a direct database query, listed beside it.
  - Attendance today = present ÷ strength over the sections whose morning register or head count is in (`null` until
    one is: the tile prints "—"). "Sections marked" is Prompt 14's `sectionsMarked`.
  - A student's attendance % is the daily view over the academic year: the latest register of each day, present and
    late one, a half day half (`attendancePercent`'s rule, added up by the database). "Below 75%" counts whole
    percentages under 75 among students with at least one register day.
  - Staff present = present, late or a half day today, of the staff on the rolls; no rate until anyone's day is
    recorded.
  - Syllabus = the average of the plans' actual and expected %, with the plans' own figures for the school's day.
  - Fees = the receipts that stand (today, this month) and the ledger's overdue total, on the server's real IST day.
- **The school's day.** Attendance, staff and syllabus figures are for `schoolDay()` (the IST date; the demo school's
  fixed 10 September 2026, with its clock at 13:10); fee figures are always for the real IST date, as everywhere in
  fees. The response says both (`today`, `fees.today`).
- **"Needs attention"** (`buildAttentionAlerts`): classes more than 10 points behind, students below 75%, teachers with
  a plan not updated this week, students with fees overdue (with the calendar's next fee-due event), and morning
  registers still open. The last appears only after 10:30 IST on a day the school is open (one of its working days,
  not in the holiday list), and names registers submitted after 10:30 as "marked late". An alert whose module the role
  may not see is left out.
- **Hidden, never zero.** A block the role's row of the permission table doesn't give is absent from the response and
  named in `hidden`; fee dues are absent without the `fee_dues` rule; a per-student figure the role may not see is
  absent on every row and `shows` says so. Teachers, the counsellor, the front office and parents get 403 from
  `/dashboard/school`, `/dashboard/staff`, the reports, compliance and exports; `/dashboard/students` gives a teacher
  her class-teacher sections' students and a parent their own children only.
- **Cached per school for 60 seconds** (`cache.ts`, in this process's memory; each API server has its own, there is no
  Redis). Both a short TTL and explicit invalidation:
  - an entry is used for at most 60 s by the injected clock, and never across the IST day changing;
  - a successful write by someone at the school to a module the figures are made of (attendance, fees, students, sections, guardians, enrolments, staff, syllabus, the calendar, the timetable,
    imports, setup, HR's holidays and leave, but not their exports, estimates, reminders, nudges or notes;
    `writesFigures`) through this server
    drops the school's entry at once (`invalidateOnWrite`, a reviewed middleware on `/api/v1`), so whoever marked a
    register or took a payment sees it on the dashboard straight away. A refused or failed write, and a write to
    anything else (a message, a notification, a homework tick, an export), leaves it alone, so ordinary traffic
    doesn't cost the school its aggregate. A write through the other server, a job or a gateway webhook shows
    within 60 s;
  - a computation that was running when the school wrote is never stored (a generation check), and requests that
    arrive while one runs share it (one computation per school at a time).
    The cached value is role-independent; the route cuts it down per request. Only whole-school callers use it: a
    teacher's or a parent's `/dashboard/students` reads just their own students' marks and accounts
    (`scopedStudentFigures`, by the student index), and an export other than below-threshold reads only the school's
    day, so neither works the whole school out. Nothing is persisted, so nothing can
    drift from the registers or the ledger. The fee tiles on the screens still read `GET /fees/summary` (never cached).
- **Cost.** A fixed number of statements whatever the school's size (about a dozen, plus the ledger reading's one per
  500 accounts, as the fee summary does); no per-student or per-section query. The one statement that grows with the
  school is the year's attendance aggregate: it reads the year's marks once through
  `attendance_marks_student_idx (school_id, student_id)` with a memoized lookup of each register by primary key and an
  incremental sort (presorted by student). Measured on the seeded demo school (160 students, 9,840 marks): 13 ms for
  the statement, about 110 ms for the whole uncached dashboard and 12 ms cached. With the demo grown to 2,000 students
  and 180 register days each (341,040 marks, in a rolled-back transaction): 460 ms for the statement, which is why it
  is computed once a minute per school rather than per request.
- **Reports and exports.** A report and its export are built by the same function (`reports.ts`), and each file ends
  with the screen's totals row, so a file opens with the same totals as the screen. Exports follow Prompt 20's
  pattern: `POST`, `reports.export` (a fixed action for the admin, the principal and the accountant; it also needs
  the school's Reports view) plus the report's own module, planned first (rows counted; over 50,000 refused, never cut
  short), **audited before the first byte** (`report.export`: who, which report, as of which day, how many rows, the
  filters), then written a page of 500 at a time (the missing-data file lists its students' ids once, then reads a page
  per transaction by id, so a record changed meanwhile can't shift the pages; its totals row counts the rows written). CSV is UTF-8
  with a byte-order mark, CRLF, and text cells that a spreadsheet would run as a formula get a leading apostrophe
  (`csvCell`). Guardian phones appear only with the `guardian_phones` field rule. The fee reports keep their own
  exports (`POST /fees/exports`).
- **Compliance** (`compliance.ts`): one statement of counts plus the dashboard's facts. A check about something School
  OS doesn't hold (the UDISE and affiliation codes, RTE seats, payroll, audited accounts, admissions and library
  registers) is `attention` and says so; a check whose module the role may not read says "Not shown for your role".
- **Permissions added:** `dashboard.view` and `reports.export`, both fixed for the admin, the principal and the
  accountant (`shared/permissions.ts`).

## Payroll runs and payslips (Prompt 29; PRD HR-3, HR-4, HR-6)

Contract and rules: `shared/payroll.ts` (a structure's lines, pro-rating and its rounding, a month's loss of pay, a
payslip's lines, settling a locked month in a later run, a run's states). Code: `src/payroll/` (`structures.ts`,
`bank.ts`, `calculate.ts`, `runs.ts`, `payslips.ts`, `entries.ts`, `export.ts`, `notify.ts`), `src/routes/payroll.ts`
and `payroll-setup.ts` (zod in `payroll-schemas.ts`), migration 0029.

| Endpoint (`/api/v1`)                                    | Who                         | What                                                                                                                                       |
| ------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /payroll/structures`                               | `payroll.view` + salaries   | `ApiSalarySetup`: templates as they stand this month, what is scheduled, everyone's structure, the earliest month a change may take effect |
| `PUT /payroll/templates/:key`                           | `payroll.manage` + salaries | a template's components from a month; audited `salary_template.change`                                                                     |
| `PUT /payroll/structures/:staffId`                      | `payroll.manage` + salaries | a person's template, basic pay and monthly TDS from a month; never one's own (403 `own_pay`); audited `salary_structure.assign`            |
| `GET /payroll/bank-accounts`                            | `payroll.manage` + salaries | salary accounts, masked (last four digits)                                                                                                 |
| `PUT /payroll/bank-accounts/:staffId`                   | `payroll.manage` + salaries | set an account; the number is sealed; audited `staff_bank.update` (never the number)                                                       |
| `POST /payroll/bank-accounts/:staffId/reveal`           | `payroll.manage` + salaries | one full number; audited `staff_bank.reveal` in the same transaction; 30 per 10 minutes per user                                           |
| `GET /payroll/loans`, `POST`, `POST …/:id/cancel`       | view / manage               | loans and advances repaid from pay; never one's own; audited                                                                               |
| `GET /payroll/adjustments`, `POST`, `POST …/:id/cancel` | view / manage               | one-off earnings and deductions waiting for the next run; never one's own; audited                                                         |
| `GET /payroll/runs`                                     | `payroll.view` + salaries   | every run, the school's month, and the month that can be run next                                                                          |
| `GET /payroll/preview?month=`                           | `payroll.view` + salaries   | the month worked out as it stands; writes nothing                                                                                          |
| `POST /payroll/runs`                                    | `payroll.manage` + salaries | start a month: 201, or 200 with that month's open run as it is; 409 `payroll_locked`, `run_open`, `month_passed`, `month_skipped`          |
| `GET /payroll/runs/:id`                                 | `payroll.view` + salaries   | the run and its register (one row per payslip, with its lines)                                                                             |
| `POST /payroll/runs/:id/calculate`                      | `payroll.manage` + salaries | work the month out and replace the run's payslips; audited `payroll_run.calculate`                                                         |
| `DELETE /payroll/runs/:id`                              | `payroll.manage` + salaries | discard an open run; audited `payroll_run.discard`                                                                                         |
| `POST /payroll/runs/:id/lock`                           | `payroll.lock` + salaries   | `{ expectedDigest, expectedNetPaise, expectedHeadcount, payDate? }`; 409 `changed`, `stale`, `blocked`; audited `payroll_run.lock`         |
| `POST /payroll/runs/:id/publish`                        | `payroll.lock` + salaries   | payslips to the staff, the month's claims paid; audited `payroll_run.payslips_published`; the staff's bells                                |
| `POST /payroll/exports/bank-file`                       | `payroll.export` + salaries | `{ runId }`: the bank transfer sheet of a locked run (CSV); audited `payroll.bank_file.export` before the first byte                       |
| `GET /payroll/payslips/me`                              | `payroll.payslips.own`      | the person's own published payslips                                                                                                        |
| `GET /payroll/payslips?staffId=`                        | `payroll.view` + salaries   | a staff member's locked payslips (the office)                                                                                              |
| `GET /payroll/payslips/:id`                             | `payroll.payslips.own`      | one's own once published; the office reads anyone's; anyone else's is 403 whether or not it exists                                         |

- **Permissions.** Fixed actions (`shared/permissions.ts`): the admin and the accountant manage, lock and export (with
  the school's HR edit); the principal views (HR view); anyone on the staff reads their own published payslips. Every
  office route also needs the **salaries field rule**: with "HM can see salaries" off, the admin and the principal get
  403 `salaries_hidden`. Nobody sets their own structure, loan or adjustment. Whoever calculated and whoever locked are
  both on the run and in the audit log (the prompt asks for no separation; a school can keep them apart by role).
- **The rules** (all in `shared/payroll.ts`, unit-tested):
  - A month is paid by its calendar days (September: 30). Loss of pay is counted on working days only, in half days:
    approved leave without pay (`staff_leave_days` where not paid), a day staff attendance recorded as absent, and a
    day recorded as leave that nobody approved; a recorded half day loses half. Paid approved leave loses nothing;
    holidays and weekly offs lose nothing whatever was recorded on them. A day with no record is paid, and flagged
    while it is in the past ("Attendance not locked").
  - A full month pays every amount as written. A part month pays amount × paid half days ÷ (2 × days in the month),
    rounded to the nearest rupee, halves up, line by line. A percentage of basic is rounded to the rupee. A percentage
    deduction (PF) is taken on the basic actually paid, up to its cap; a deduction with a threshold (PT) applies only
    when the month's regular gross reaches it; TDS is the monthly amount entered on the person's structure.
  - Gross is the sum of the earning lines, deductions the sum of the deduction lines, net = gross − deductions. Loan
    instalments are taken last and never beyond what is left to pay (the rest stays owed). If the other deductions
    exceed the pay the payslip says so and the run cannot be locked.
- **Statutory deductions are worked out by dated rules** (Prompt 30; "Statutory deductions and exports" below): a
  template's `pf` or `pt` component now only says that the structure carries the deduction, the amount is the rule's,
  ESI covers whoever its rule covers, and TDS is what was entered for the month. `structureDeductions()` is still the
  one place the lines are made, and `rowColumns()` gives the register its PF / ESI / PT / TDS columns.
- **Structures have history.** A template version and a person's structure are in force from a month; the one that
  applies to a payroll month is the latest at or before it. Nothing in force in a locked month can be inserted,
  changed or deleted (409 `payroll_locked` from the API; a trigger for every writer), so a change always takes effect
  from a month after the latest locked run. A school with no template rows has the defaults (PGT, TGT, PRT, Office,
  Support), written the first time it writes payroll. When a structure in force this month is saved, the staff
  record's `basic_pay_paise` follows it.
- **A run is a state machine: draft → calculated → locked → published**, enforced by the routes and by a trigger on
  `payroll_runs`. One run per school per month (a unique key), one open run per school (a partial unique index), months
  only forward. Every payroll write takes the school's advisory lock (`lockPayroll`), so two clicks can't make two
  runs, or lock or publish twice (tested with concurrent requests).
  - **Calculate** replaces the run's payslips and lines and stores a digest of everything a payslip pays, takes or is
    paid to.
  - **Lock** works the month out again and compares: if anything differs from what was calculated (409 `stale`: the
    digest covers every line, the days, who the run does not pay, and the account each payslip goes to, by a keyed
    hash of its number: another number is a change, the same account saved again is not) or the digest and
    totals are not the ones the approver was shown and sent back (409 `changed`), nothing is locked. The trigger then checks, in the
    database, that every payslip's lines add up to its gross and deductions, that no payslip pays less than nothing,
    that the run's totals are the sum of its payslips, that every claim on a payslip is still approved and set for
    this month, and that no loan is recovered beyond its principal.
  - **A locked run never changes.** Its row accepts one more change (publishing); its payslips and lines accept no
    insert, update or delete from anyone, the owner and superusers included (`ENABLE ALWAYS` triggers; `app_user` has no
    UPDATE on them at all). TRUNCATE is refused on every payroll table.
  - **Publish** shows the payslips to the staff (`notice.payslip`: the month, never an amount), and marks the month's
    claims paid on salary day through `settlePayrollClaims`: only the claims on the run's payslips, which must all
    settle or the publish rolls back. A claim set for the month whose owner has no payslip stays approved, to be given
    another month or paid separately.
  - **Discard** deletes an open run's working figures. Nothing was paid: its claims, adjustments and loans wait for
    the next calculation.
- **A claim is paid once.** A claim is in at most one payslip line, ever (a unique index). Once its run is locked a
  claim can only be marked paid by that run: it can't be moved to another month or paid separately (409
  `in_locked_payroll`; a trigger on `staff_claims`), and no claim can be set for, or settled with, a month whose
  payroll is locked without it (409 `payroll_locked`). `POST /hr/claims/:id/payout` takes the payroll lock, and accepts
  an earlier month while its payroll is still to be locked here (September's run made in October).
- **Corrections go in a later run** (the answer to Prompt 28's open rule). Leave without pay in a locked month can
  still be approved late, cancelled or counted again, and staff attendance of a locked month can still be recorded or
  corrected: the locked payslips do not move, and the next run adds one line per month, `lop_trueup` ("Loss of pay
  returned for September 2026 (1 day)"), for exactly the difference between what the month's fixed earnings should now
  have been and what they were (`lopTrueUpPaise`; any number of such lines add up to one fresh calculation of the
  month). The leave routes record `lockedPayrollMonths` in the audit entry of such a change. What it covers and what
  it does not:
  - It is worked out from the payslip's own record of the structure's full monthly earnings (`payslips.full_earnings`),
    so a month that paid nothing is settled too; and on unpaid half days as a whole (days lost plus days not on the
    staff), so a joining date or last working day corrected after the lock moves pay as well.
  - A locked month is settled on the working week it was calculated on (`payroll_runs.working_weekdays`): changing the
    school's working days later never rewrites it. Its holidays are today's: one declared afterwards gives the day back.
  - Someone on the staff: pay to recover is taken only when the month's pay covers it; otherwise it waits, whole, for
    a run that can (flagged each time).
  - Someone who has left: everything owed either way is netted, never part of it (and no loan instalment is taken). A
    net of nothing or more is a payslip that records every line. A shortfall is no payslip and the whole amount
    reported on the run (`notOnPayroll`, `recovery_due`), in every run until the office records what it recovered
    outside payroll as an adjustment; the lines then net to nothing and a payslip settles them, once.
  - It looks back twelve months (`TRUEUP_LOOKBACK_MONTHS`) at runs made here, never at history runs: a change to an
    older month is a manual adjustment (`POST /payroll/adjustments`), applied by the run that locks with it.
  - Pay returned for a locked month carries that month's PF, ESI and professional tax by the rules the month was
    locked with (Prompt 30, below); pay recovered leaves them as locked.
- **Who a run does not pay** is on the run (`notOnPayroll`, stored when it is calculated): staff with no salary
  structure in force that month, and leavers with pay to recover. Months are run in order, none skipped (409
  `month_skipped`; the trigger on `payroll_runs` refuses a gap for every writer), so a month can't be left unpayable
  behind a later one.
- **A database guard never surfaces as a 500**: `PR001`–`PR003` from migration 0029's triggers answer 409
  `payroll_guard` (`src/lib/errors.ts`), for whatever slips past the routes' own checks. `PR001` also guards the sums,
  so it is still logged and reported as an unexpected error.
- **Bank accounts.** `staff_bank_accounts.account_sealed` holds the number sealed by the application (AES-256-GCM,
  `encryptSecret`, bound to the school and the person; `AUTH_SECRET_PREVIOUS` keeps old ones readable through a
  rotation); the last four digits are in clear, beside a keyed hash of the number (`account_fingerprint`, HMAC under a
  key derived from `AUTH_SECRET`), which lets a run tell a changed account from a re-saved one without opening either. Lists, payslips and the audit log carry the last four only. The number
  is opened in two places, both audited: the reveal route and the bank sheet. A payslip snapshots the account when it
  is calculated, so a locked run's sheet pays the account that was reviewed.
- **The bank transfer sheet** follows Prompt 20's export pattern: POST, planned first (capped at 5,000 transfers, never
  cut short), audited before a byte leaves, then streamed 200 rows at a time, each page in its own transaction; UTF-8
  with a byte-order mark, CRLF, plain rupees, and text cells that a spreadsheet would run as a formula get a leading
  apostrophe. People without an account are listed after the total ("Not in this sheet"), so the file reconciles with
  the run. It is a generic sheet, not a bank's bulk-upload format (none is chosen); account numbers are written as
  digits, so open it as text if a spreadsheet would drop leading zeros.
- **Deleting.** Locked runs, payslips, lines, loans, adjustments, bank accounts and templates are permanent records:
  DELETE needs both `app.payroll_purge` set to the school in the transaction and a school whose data isn't real (the
  demo, a training sandbox, a draft school). Only the seed's reset sets it (`src/db/seed/load.ts`), and
  `reset_training_sandbox` inside the database.
- **Migration 0029** (`0029_payroll.sql`): the nine tables (forced RLS, `school_id`-leading indexes, leak-suite
  fixture rows), the triggers above, `notice.payslip` and message purpose `payslip` (each CHECK rebuilt from its live
  definition), and `reset_training_sandbox` (0027's text plus the payroll deletes inside `app.payroll_purge`, before
  the claims and staff they name; salary templates stay, like leave types).
- **The school's day** is the IST date, or the demo school's fixed day (10 September 2026); a month can be run once it
  has begun.
- **Seed:** the demo's five templates, a structure per person since April (HR's template, the staff record's basic pay
  and TDS), 34 salary accounts (made-up numbers, sealed with the seeding key; Prakash Naik and Neha Joshi have none),
  Kiran Kumar's ₹6,000 advance at ₹2,000 a month from September, and July and August as **history** runs (published,
  36 payslips each, as the mock paid them). September is still to run: Priya's net is ₹75,600; the transport crew's
  September attendance is deliberately not loaded, which the run flags. Test School B has a structure per person and
  no run.
- **In the app** (`src/data/payroll/*`, `src/store/payrollCache.ts`): HR → Payroll run and Salary structures, the
  staff profile's Payroll tab, Me → Payslips, `/print/payslip/:id`, the payroll register report and the principal's
  Money read the API in an API session; see `docs/backend/ui-migration-pattern.md`.

## Statutory deductions and exports (Prompt 30; PRD HR-5)

Contract and rules: `shared/statutory-rules.ts` (what an EPF, ESI and professional tax rule means, rounding, the rule
in force in a month, what a later payslip adds for a locked month) and `shared/statutory.ts` (the API's shapes,
identifier formats, every file's layout as pure functions, the ECR format check). Code: `src/payroll/`
(`statutory-rules.ts`, `identifiers.ts`, `tds.ts`, `statutory.ts`, `statutory-export.ts`, `tally.ts`),
`src/routes/payroll-statutory.ts` (zod in `payroll-statutory-schemas.ts`), migration 0032.

| Endpoint (`/api/v1`)                                  | Who                         | What                                                                                                               |
| ----------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET /payroll/statutory?month=`                       | `payroll.view` + salaries   | `ApiStatutoryMonth`: the month's EPF, ESI, PT and TDS as its run recorded them, exceptions, what blocks each file  |
| `GET /payroll/statutory/rules`                        | `payroll.view` + salaries   | the rules in force this month, where each came from, and every version on record                                   |
| `PUT /payroll/statutory/rules/:kind`                  | `payroll.manage` + salaries | the school's own `epf`, `esi` or `pt` rule from a month; 409 `payroll_locked`; audited `statutory_rule.change`     |
| `GET`, `PUT /payroll/statutory/settings`              | view / manage               | the school's TAN and professional tax registration; audited `statutory_settings.update`                            |
| `GET /payroll/statutory/identifiers`                  | `payroll.manage` + salaries | who has a PAN, UAN, ESI IP number on file: last four characters only                                               |
| `PUT /payroll/statutory/identifiers/:staffId`         | `payroll.manage` + salaries | set or remove; values sealed; 409 `identifier_taken`; audited `staff_statutory_ids.update` (never a value)         |
| `POST /payroll/statutory/identifiers/:staffId/reveal` | `payroll.manage` + salaries | `{ field }`: one value in full; audited `staff_statutory_ids.reveal` in the same transaction; 30 per 10 minutes    |
| `GET /payroll/statutory/tds?month=`                   | `payroll.view` + salaries   | each person's standing amount, what was entered for the month, what the payslip takes                              |
| `PUT /payroll/statutory/tds/:staffId`                 | `payroll.manage` + salaries | `{ month, amountPaise \| null }`; never one's own (403 `own_pay`); 409 `payroll_locked`; audited `staff_tds.enter` |
| `GET /payroll/statutory/form16?fy=`                   | `payroll.view` + salaries   | everyone paid in the year's locked months: `ready`, `pan_missing` or `not_required`                                |
| `POST /payroll/exports/statutory`                     | `payroll.export` + salaries | `{ kind, runId \| fy, … }`: a file of a LOCKED run; audited `payroll.statutory.export` before the first byte       |

- **No figure is in the code.** A rate, wage ceiling or slab is a field of a rule, and a rule is a row in force from a
  payroll month: `platform_statutory_rules` (the platform's defaults for every school, or every school of a state;
  written by migrations, append-only for every writer) and `statutory_rules` (a school's own). A school with a rule
  of its own at or before a month is on its latest one; a school with none is on the platform's latest default. A
  platform default dated later never overrides what a school entered (a scheme it switched off stays off): the school
  sees the newer default and takes it up by saving it. Migration 0032 seeds the defaults from April 2026, and each
  row's `source` says where every figure came from:
  - **EPF**: employee 12% of PF wages capped at ₹15,000 (Prompt 30). Not from the prompt: the employer's share (equal,
    as the mock shows it), PF wages = basic pay and rounding to the nearest rupee (as Prompt 29 and the mock worked PF
    out), due on the 15th (the mock). **The pension (EPS) share of the employer's contribution is not set**: nothing
    names a figure, so a school enters it, and until it does the whole employer share is shown as provident fund and
    the ECR can't be made (409 `eps_share_missing`). The demo school's seed enters 8.33% so the ECR can be shown.
  - **ESI**: 0.75% and 3.25% for wages up to ₹21,000 (Prompt 30), **switched off until the school switches it on**:
    whether a school is under ESI depends on its state and registration, and nothing is taken from pay on a guess (the
    demo school's seed switches it on). Not from the prompt: rounding up to the next rupee (the mock's, for both
    shares, person by person: a challan worked out on total wages can differ by a few rupees), due on the 15th (the
    mock).
  - **Professional tax, Karnataka**: the prompt gives no figure; the slab is the mock's and Prompt 29's (₹200 a month
    from ₹25,000 of gross pay), due on the 20th (the mock). **It has no different amount for any month** (a slab can
    carry one, and HR → Statutory edits it): Karnataka's current schedule must be checked before a school files. Any
    other state has no slab until the school enters its own, and slabs a school entered for one state are not applied
    once its profile says another. A structure that carries provident fund or professional
    tax in a month with no rule for it is flagged `statutory_rule_missing` and **the run can't be locked** until the
    school enters the rule or switches that deduction off: nothing is left out of pay silently.
  - **TDS** is not a rule: it is what was entered for the person for the month (`staff_tds_entries`; zero is an entry),
    and otherwise the standing monthly amount on their structure. The automated engine is v1.1.
    Administration and EDLI charges, ESI contribution periods, higher voluntary contributions, the age and joining-date
    conditions of the pension scheme and a February amount for professional tax are **not worked out**. Every default
    must be confirmed by the school's chartered accountant before anything is filed.
- **What each rule means** (`shared/statutory-rules.ts`, unit-tested at each threshold):
  - Provident fund and professional tax apply to a structure whose template carries a `pf` or `pt` deduction component.
    From this prompt the component only says so: its percentage, cap and threshold are no longer read. ESI covers
    everyone the rule covers; a template's own `esi` component is not a second deduction.
  - PF wages are the month's paid amounts of the rule's `wageCodes`, up to the ceiling. ESI cover is decided on the
    structure's FULL monthly pay (so a month with loss of pay doesn't bring someone under it); contributions are on the
    pay of the month. Professional tax is the slab for the month's gross pay.
  - Rounding: the wages a contribution is worked out on are rounded to the nearest rupee, halves up; a contribution is
    rounded as its rule says (nearest rupee, or up); professional tax is the slab's amount as written. Integer paise
    throughout.
  - The employer's contributions are on no payslip line and never reduce pay: they are in `payslip_statutory`, beside
    the wages each was worked out on.
- **Locked months never change.** A run keeps the rules it was calculated with (`payroll_runs.statutory`), and each
  payslip its month under them (`payslip_statutory`: written with the payslips, frozen by the same trigger; `app_user`
  has no UPDATE on it). When a run locks the database checks that every payslip has its own-month row and that the
  employee's side of its rows is, to the paisa, what its `pf` / `esi` / `pt` / `tds` lines took. A school's rule or a
  TDS entry for a month at or before the latest locked run can't be inserted, changed or deleted (409
  `payroll_locked`; `statutory_dated_guard` for every writer). A rule saved, or a TDS entry made, between calculating
  and locking makes the run stale (the digest covers the rules and the statutory rows): the lock asks for it to be
  calculated again.
- **Pay returned for a locked month** (Prompt 29's `lop_trueup`) carries that month's contributions **by the rules the
  month was locked with**, not the paying month's: the month's amounts are worked out again at its new pay, and the
  later payslip takes only what that is beyond everything contributed for the month so far (`statutoryDelta`), as
  lines "Provident fund for September 2026". Contributions for a month never go down: pay recovered for it leaves
  them as locked (the run says so), and what was settled is not settled again. The employer's EPF share goes up as a
  whole, the pension part first, so its two parts never add more than the share rose by. Someone who has left, whose
  returned pay is less than the employee's contributions it would carry, is paid the return with none taken (the
  payslip says so, with the employee's and the employer's amounts for the office to settle). A month locked before this migration has no statutory record and settles none.
- **Identifiers** (`staff_statutory_ids`) are kept like salary account numbers: PAN, UAN and ESI IP number are checked
  for format, sealed by the application (`encryptSecret`, bound to the school, the person and the field), with the last
  four characters in clear and a keyed hash within the school behind a unique index (the same number can't be put on
  two people; like a bank account's, the hash is under the current key, so the check is only as old as the last key
  rotation). No list, figure or audit entry carries a value; the one reveal and every file are audited, and the audit
  entries are payroll entities (`payroll_staff_ids`, `payroll_tds_entry`), shown in the audit log only to a role with
  the salaries rule.
- **The files** are made from `payslip_statutory` of a LOCKED run and nothing else (409 `not_locked`; a run from before
  the records were kept: 409 `not_recorded`), on Prompt 20's export pattern: POST, planned first (capped at 5,000 rows,
  never cut short), audited before a byte leaves (what, which period, how many rows and exceptions, what identifiers
  it carries), then streamed 200 rows at a time. Identifiers are read as they stand today (a UAN entered after the lock
  is what the file needs). **Files only: nothing calls EPFO, ESIC, TRACES or any other service.** None of the layouts
  could be checked against the portal it is for.
  - `epf_ecr`: EPFO's ECR text file: a member a line, eleven fields separated by `#~#`, whole rupees, no header
    (UAN, name, gross wages, EPF, EPS and EDLI wages, EPF contribution, EPS contribution, the difference, NCP days,
    refund of advances). Every page is checked by `validateEcr` against the structure and the month's own rule before
    it is sent. A member with no UAN can't be in it: counted (`x-export-exceptions`), named in the month's exceptions,
    never dropped silently. With `forMonth`, the arrears a run paid for an earlier month as EPFO's ARREAR file, a
    different layout of eight fields (UAN, name, arrear EPF, EPS and EDLI wages, EE share, ER share, pension share;
    `validateEcrArrear`), never a second monthly return. NCP days are whole days of loss of pay (a half day worked is
    a day wages were earned on).
  - `esi`: the six columns of ESIC's monthly-contribution sheet as CSV, then each person's two contributions; who has
    no IP number, and arrears, are listed after the total. Days paid count a half day as a day. A month with no paid
    day leaves ESIC's reason code empty.
  - `pt`: each person's pay and tax, then the count and tax by slab. `tds`, `form24q`, `form16`: each person's pay and
    tax for a month, a quarter or a financial year; a person with no PAN stays in the file, marked. "Amount paid" is
    the payslip's earnings without expense reimbursements (pay recovered is a deduction and is not netted off); Form
    16's provident fund and professional tax are everything the payslips took, arrears lines included. Form 16 data is in
    employee-id order and ends with a totals row; one person's file carries their employee id in its name. The
    month's figures also say how many members the ECR and ESI files carry (`inFile`), so the screen states it beside
    the download when someone is left out.
  - `register`: the payroll register with the statutory wages and the employer's contributions. `tally`: one Journal
    voucher for the month that balances, the employer's contributions as their own expense (`src/payroll/tally.ts`).
    EPF administration and EDLI charges are not in it (they are not worked out).
- **Compliance** (`GET /compliance`, the "Statutory payroll filings" checks) now reads the latest locked month: its
  totals, and who is missing a UAN, an ESI IP number or a PAN.
- **Migration 0032** (`0032_statutory.sql`): the six tables (forced RLS on the five school tables, leak-suite fixture
  rows), the guards above, `payroll_runs.statutory`, and `reset_training_sandbox` (0029's text plus three deletes
  inside `app.payroll_purge`: `payslip_statutory` first, `staff_tds_entries` and `staff_statutory_ids` after the bank
  accounts; the school's own rules and registrations stay, like its salary templates). `payslip_statutory` goes with
  its payslip (`ON DELETE CASCADE`), so the previous release, which knows nothing of the table, can still recalculate
  or discard an open run. The five school tables are hidden from a support view (0031's RESTRICTIVE policy, added
  here table by table), and nothing under `/payroll` is on the support-readable allowlist.
- **Seed:** the demo school's TAN and PT registration (made up), its own EPF rule with the pension share, made-up PANs
  and UANs for everyone except Joseph Mathew (no PAN) and Neha Joshi (no UAN), and July and August's statutory records
  (a seed payslip that disagrees with the dated rule stops the seed). September still locks at the same total: the
  dated rules give every seeded person the PF and PT the templates gave.
- **In the app** (`src/data/statutory/*`, `src/pages/admin/hr/statutory/*`): HR → Statutory in a signed-in session
  reads all of this from the API (the mock stays for the dev switcher only), and Payroll run's "Export to Tally" is live.

## Support access, tickets, status and maintenance (Prompt 33; PRD BILL-5, BILL-6)

Migration `0031_support.sql`; rules and contracts in `shared/support.ts`; code in `src/support/`, `src/auth/support-session.ts`
and the routes named below. No new dependency, no outside service, no new SECURITY DEFINER function.

### Support access ("view as school")

A platform team member may look at **one** school, **read-only**, for **at most 60 minutes**, for a stated reason.

| Step                                                   | Who                                | Route                                                                                                                       |
| ------------------------------------------------------ | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Ask (reason, 15/30/60 minutes)                         | owner or support                   | `POST /api/platform/support/grants`                                                                                         |
| Grant (15/30/60 minutes from now), decline             | the school's **admin**             | `POST /api/v1/support/access/grant` · `/decline` (`{ id }` in the body)                                                     |
| Open the view: a one-time link to the school's address | the person who asked               | `POST /api/platform/support/grants/:id/enter` → `{ url }`, then the app posts the code to `POST /api/v1/auth/support/enter` |
| Leave the view                                         | the viewer                         | `POST /api/v1/auth/support/exit`                                                                                            |
| End it at once                                         | the school's admin                 | `POST /api/v1/support/access/revoke`                                                                                        |
| Withdraw a request, end an access early                | the person who asked, or the owner | `POST /api/platform/support/grants/:id/end`                                                                                 |
| **Break-glass**: open access without consent           | the platform **owner only**        | `POST /api/platform/support/grants/break-glass` (`confirm` = the school's subdomain, reason of 30+ characters)              |
| Lists                                                  | each side                          | `GET /api/platform/support/grants` · `GET /api/v1/support/access`                                                           |

- **Consent by default.** A request gives nothing until the admin grants it; one nobody answers lapses after 24 hours.
  Break-glass is for when the admin can't sign in or be reached. The school's admins and principal are told **in the
  same transaction** as the grant (their bell items are written by the platform, the only two kinds it may write:
  `notifications_platform_support_insert`), then by push and by email through the message gateway, so an access
  without consent can't exist untold; with no enabled admin or principal to tell it is refused (409). Every entry
  of that access in the audit log says `breakGlass: true`. A request for consent is refused the same way at a school
  with no admin, and at a suspended school (its admin can't grant; only break-glass opens it).
- **Never on top of a school sign-in.** `POST /api/v1/auth/support/enter` answers 409 when the browser holds a school
  session (the code is not used up): a link that reaches the school's own admin can't put a view in their browser.
- **A support view is its own kind of sign-in.** Table `support_sessions`, cookie `sos_support` (`__Host-` in
  production), never the `sessions` table or the school cookie. `authenticate()` sets `c.var.support` and **never**
  `c.var.session`, `userId` or `schoolId`, so code written for a person of the school can't run for it by accident
  (`signedIn(c)` answers 401). While the cookie is live it wins over a school session in the same browser.
- **Checked on every request**, on the injected clock: the session and its grant are read again; the view stands only
  while the grant is granted, not revoked, not ended and before `expires_at`, the school still lets people in, and the
  team member is still enabled (and still the owner, for break-glass). Revoking therefore cuts the view off on its next
  request, with `401 support_ended`.
- **One school.** The cookie is `<school id>.<token>`: the id only says where to look. The session is searched for
  inside that school (row-level security), and the school a view reads is the one in the grant's row. A view is
  honoured only at that school's address. `withSchool` refuses any other school while a support view is running
  (`src/support/context.ts`, an `AsyncLocalStorage` that `authenticate()` opens around the request).
- **Read-only, four times over.** (1) `supportViewGuard` refuses every POST, PUT, PATCH and DELETE under `/api/v1`
  before any route (`403 support_read_only`), except leaving the view. (2) `permission()` lets a support view through
  only for a GET on the allowlist (`src/support/readable.ts`; anything else is `403 support_not_allowed`), whose own
  permission is plain sign-in or a view action in `SUPPORT_VIEW_ACTIONS`. (3) `can()` answers a support principal from
  that list alone, whatever its role says. (4) The database: `withSchool` sets `app.support_grant` for the
  transaction, and `app_school_writable()` (0006) is then false, so the RESTRICTIVE write policies on every school
  table refuse; `audit_log`, `message_log` and `support_grants` get the same refusal by their own policies.
- **Blind to secrets.** In a support view's transaction these tables show no row at all (RESTRICTIVE SELECT policies):
  `gateway_accounts`, `gateway_events`, `staff_invites`, `push_subscriptions`, `student_documents`,
  `staff_documents`, `student_health`, `student_notes`, `thread_messages`, `query_messages`, `message_threads`,
  `parent_queries`, `ptm_bookings`, `import_rows`, `import_records` and every pay table
  (`salary_templates`, `salary_template_versions`, `staff_salary_structures`, `staff_bank_accounts`, `staff_loans`,
  `payroll_adjustments`, `payroll_runs`, `payslips`, `payslip_lines`). Its field rules hide salaries, guardian phones
  and health notes (`SUPPORT_VIEW_FIELDS`); fee dues stay visible. And every JSON answer to a support view passes
  through `maskForSupport` (`src/support/mask.ts`): values under secret-named keys are removed, identity and bank
  numbers become `[hidden]`, phones keep four digits and emails their first letter and domain, and free text and payment details beside what a route is for (a leave reason, a note, a remark, a cheque or UPI reference, a bank) become `[hidden]` too. In the audit log a view reads what happened, when and by whom, and its own access trail in full, never the before and after of the school's records. The mask works by key
  name: it is a net, not the fence. The identity tables (`users`, `user_credentials`, `sessions`) and
  `idempotency_keys` have no row-level security for any school connection (as before this prompt); only `src/auth/**`
  reads them, and no allowlisted route does. **A new table that holds secrets or private records must be added to the
  hidden list in a new migration**, and a new route is closed to support until it is added to the allowlist on purpose
  (`support-readable.test.ts` pins it; the only public route a view may call is `GET /api/v1/auth/school`).
- **Audited in the school's own log, before the data is read.** One `audit_log` entry per request (`support.view`,
  `support.view_refused`, `support.write_refused`: who, on whose behalf, the route and the path, never the query
  string), written as the platform through `platform_app`; if it can't be written the request answers 503. The
  grant's life is there too: `support.access_requested`, `support.access_granted` / `_declined` / `_revoked` (the
  admin's own entries), `support.break_glass`, `support.view_started` (written before the cookie is handed over: a
  view that can't be recorded doesn't start), `support.view_left`, `support.access_ended`,
  `support.request_withdrawn`. The platform's steps are also in `platform_audit`.
- **What the database enforces whatever the API does** (`support_grants`, `support_sessions`): app_user can't insert a
  grant, platform_app can't decide, lengthen or revoke one (column grants); a grant lasts at most 60 minutes from its
  decision (a CHECK); a decision, a revocation and an end are made once (a trigger); break-glass only in the name of
  an enabled owner (a trigger); a session row only for a granted, unrevoked, unended grant of that same team member;
  no DELETE or TRUNCATE for anyone. What it does **not** check is the wall clock: every time in these rows is the
  API's injected clock (as for sessions), so "now" is the API's to say. A connection that could write arbitrary SQL
  as platform_app could date a grant in the future; nothing in the API can.
- A suspended school can still decline, revoke and be viewed (those four writes are on `SUSPENDED_ALLOWED_WRITES`);
  granting is refused like any other write.
- Signing out of the console ends the support views opened from it (the grant stays: signing in again can open a
  new one while it lasts). Disabling a team member ends everything of theirs on its next request.

### Tickets

Staff raise a ticket from Help (`POST /api/v1/support/tickets`, with the page and browser attached and an optional
file through the presigned pattern, key `schools/<school>/support/...`); the platform team answers from the console
(`/api/platform/support/tickets*`). A person sees their own tickets; the admin and the principal see the school's.
Statuses: open → in progress → waiting for the school → resolved → closed; the school can only close (a reply reopens
a resolved ticket). Targets (`TICKET_TARGET_HOURS`, hours on the clock; not a contract): urgent 2 h to first response
and 8 h to resolve, otherwise 8 h and 72 h; the console shows each as running, met or overdue. A public reply tells the raiser (bell, push, email through the gateway: the number, never the text); the bell item is written by the platform in the reply's own transaction, so it reaches a suspended school too. **Internal notes never reach a
school**: a RESTRICTIVE policy hides every `internal` row from app_user, and the API filters them too; a school's
connection can't write one, nor a message posing as the platform, nor raise a ticket already assigned or answered.
The platform's ticket writes keep no response body for idempotent replay (`idempotent({ storeBody: false })`: the key
table is readable by every connection of the app); a retried write runs once and answers 409
`idempotency_already_processed`. Upload links (30 an hour), replies (60) and new tickets (20) are limited per person.

### Status page and maintenance

`GET /api/status` is public (no sign-in; 60 requests a minute per address; cacheable for 30 seconds). It returns only
notices for **every** school: an overall line, current incidents and maintenance, upcoming maintenance and 30 days of
history. Never a school, a count, a person or a version. The platform owner posts incidents and maintenance windows
(`/api/platform/support/notices*`, audited in `platform_audit`), for every school or for named schools; a notice for
named schools shows as a banner in those schools only (`GET /api/v1/notices`) and never on the public page. Banners show for an open incident, maintenance in progress, and maintenance starting within 48 hours. A window nobody closed stops counting: a scheduled one at its planned end, one left in progress six hours after it. There is no
write-blocking maintenance mode: Prompt 33 asks for a banner, and suspending writes platform-wide would need its own
design (money and attendance writes failing safe).

The prompt names a free-tier status-page provider; none is used (no vendor is signed up without the owner's
decision). The page is ours, at `/status`, and the app links to `VITE_STATUS_PAGE_URL` when it is set, so an outside
page can replace it later without a code change.

### Local sign-ins

`npm run db:seed` creates a support user beside the owner (development only): `DEMO_SUPPORT_EMAIL`,
`DEMO_SUPPORT_PASSWORD` and `DEMO_SUPPORT_TOTP_SECRET` in `.env`. Missing values are generated and written into the
git-ignored `.env` (never printed). It also seeds two tickets for the demo school and one past maintenance window.
Locally every school shares one host, and cookies are per host: to try a support view next to a school session, open
the school admin at `http://localhost:<port>` and the platform console at `http://127.0.0.1:<port>` (list both in
`APP_ORIGINS`).

## Privacy: consent, requests, exports, retention and offboarding (Prompt 35; PRD CMP-1..CMP-4)

Migration `0034_dpdp.sql`; rules and contracts in `shared/privacy.ts`; the notice text in `shared/privacy-notice.ts`;
code in `src/privacy/`, `src/platform/offboarding.ts`, `src/auth/erase-account.ts` and the routes named below. No new
dependency (the zip writer is `src/privacy/zip.ts`) and no outside service. Runbooks: `docs/runbooks/breach-notification.md`
and `docs/runbooks/offboarding.md`.

**Nothing here states the law.** Where the prompt and the PRD are silent, the code keeps data and says so; every
legal question is in "For the lawyer" at the end. The notice shown to parents is version `draft-1` and carries
"Draft: needs lawyer review" in all three languages, from that one file.

### Consent (CMP-1)

Four purposes. Two are about a child and are answered per guardian per child: `photographs`, `location`. Two are
about the guardian's own phone and are answered per person: `sms`, `whatsapp` (one answer covers every guardian row
with that phone). `consent_events` is append-only: every answer is a new row with who, when, the notice version, the
method (`app` or `paper`), a keyed hash of the IP for an in-app answer (`ipHashOf`, never the address) and, for paper,
the staff member and the uploaded form. The latest row by `seq` is the answer.

- **No answer means no.** A child purpose is allowed only when at least one guardian has agreed and none has declined
  or withdrawn (`childConsentAllows`).
- **Asked at first sign-in:** `GET /api/v1/privacy/me` reports `pending` until every applicable purpose has an answer;
  the parent app shows the notice and the questions before anything else. Declining everything is a valid answer and
  the app works the same otherwise.
- **Withdrawable** at any time from "My data and privacy" (`PUT /api/v1/privacy/me/consents`).
- **On paper:** the office uploads the signed form (`POST /api/v1/privacy/paper-forms`, PDF or image) and records the
  answers against it (`POST /api/v1/privacy/consents/paper`).
- **Enforced on the server:**
  - _Paid messages._ The gateway refuses an SMS or WhatsApp school message to a guardian's phone without that
    guardian's consent to the channel: status `suppressed_consent`, decided before the spending cap so it costs
    nothing. Sign-in codes and invitations are not school messages and still go. Push and in-app notices are the app
    itself and always go. A phone that belongs to no guardian (staff) is not held to it.
  - _Photographs._ A student document that is a photograph (the only real photograph the product stores) can't be
    opened while photograph consent is missing: the download link is refused for everyone (`people/documents.ts`);
    the document still shows in the list. Documents are named by the office in free text, so a photograph is
    recognised by its name (`isPhotographDocument`: photo, photograph, picture, portrait; not a photo copy or a
    photo ID); one filed under another name is not caught (known gap). The parent gallery has no real photos yet (placeholders); the app hides it for
    a child without that parent's consent, and while the answer is not known, so the rule is in place when it does.
  - _A paper form can't undo a newer answer:_ a form signed before the day of the answer already on record for that
    person, purpose and child is refused (compared with the earlier form's signing day, or the in-app answer's day).
  - _The first sign-in questions can wait:_ if saving fails (the school is read-only, the network is down) the
    parent may choose "Answer later" and use the app; no answer still means no.
  - _Location._ Recorded only. Nothing in v1 processes a child's location (transport tracking is v1.1).
- Everything else the school does with a student's record (attendance, marks, fees, messages in the app) is **not**
  gated on consent. LAWYER: confirm the basis for that processing.
- The school sees every student's answers at `GET /api/v1/privacy/consents` (filters: waiting, refused).

### Requests (CMP-2)

`data_requests`: `access`, `correction`, `erasure`, `grievance`. A parent raises one for one of **their own**
children (`POST /api/v1/privacy/me/requests`; the guardian is the signed-in session, never a field in the request);
the office can log one that arrived on paper or by phone. Status: `open → in_progress → completed | rejected`, or
`withdrawn` by the parent while open. Every move is audited. A request shows a "respond by" date from the school's
own target (Settings → Privacy → Contact, default 30 days): **a target the school sets, not a legal time limit**.

| Kind       | What the office does                                                                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| access     | The family export is prepared automatically; the parent downloads it from the app. The office can prepare it again                                                  |
| correction | Changes the record on the usual screens, then completes the request saying what was changed                                                                         |
| erasure    | Reviews the plan (what goes, what stays and why), then a **different** leader runs it (below)                                                                       |
| grievance  | Answers in writing. The officer's contact (`GET /api/v1/privacy/contact`): staff see it in Help, parents on "My data and privacy" (the parent app has no Help page) |

### Exports (CMP-2, CMP-3)

Zip files of CSV (UTF-8, header row; a leading `= + - @` is escaped) plus the stored files. Built in the background
(`privacy-export` job), stored under `schools/<school>/exports/`, downloaded through a **five-minute** presigned
link, each link written to the audit log, files removed after **seven days**. Never emailed.

| Export                 | Who                                                    | Holds                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Family (access)        | The parent who asked, or the office for that request   | That guardian's own record and their children at the school: profile, attendance, leave, homework, marks and report cards as published, fees and receipts, documents, consents, their own messages and the staff's replies, queries, PTM bookings. No other guardian's contact details, no classmates, no staff details beyond a name, no office notes |
| One student            | `privacy.manage` (admin, principal)                    | The same shape, built for the student                                                                                                                                                                                                                                                                                                                  |
| Whole school           | `privacy.manage` **and** may see salaries and fee dues | Every table with a `school_id`, one CSV each, and every stored file. Left out and named in the README: sessions and codes, secret columns, the platform's records about the school                                                                                                                                                                     |
| Offboarding (platform) | Platform owner                                         | The same as the whole-school export, read as the platform (so without the raw gateway payloads the platform may not read)                                                                                                                                                                                                                              |

A support view (Prompt 33) reaches **none** of this: no privacy route is on the support-readable allowlist, and
`consent_events`, `data_requests` and `privacy_exports` are hidden from it by RESTRICTIVE policies.

### Erasure

Two steps by two people (`POST …/erasure/review`, then `POST …/erasure/run` with the admission number typed; the
database refuses the same person for both). Only for a student who is no longer `active`. Files are deleted first,
then rows, in the school's own scope (it cannot reach another school). It sets **no purge flag**: the append-only
triggers on money, results and audit are untouched, so what they protect stays, and the answer to the parent lists
what was deleted and what was kept with the reason.

- **What runs is what was reviewed.** The run compares the plan as it stands with the reviewed one (the same
  guardians with the same fate, the same kinds of record kept); if they differ it goes back for review.
- **Once it has begun it can't be withdrawn.** Before the first file is removed the request is marked
  (`erasure_started_at`, committed): from then the parent can't withdraw it and nobody can reject it. If the rows
  then fail, running it again carries on.
- An export still being built for the student when the erasure runs removes its own files when it finishes.
- A member of staff who is also the parent keeps their staff sign-in, devices and bell: only the parent role goes.
- If the file store refuses and every file is still there, the started mark comes off again. The nightly retention
  job leaves a student with an open erasure request to the office.

- **Deleted:** health record, documents and their files, office notes and remarks, attendance marks, leave requests,
  homework ticks, messages and queries, PTM bookings, report-card remarks, last year's imported marks, marks still
  being entered, consent answers (a summary is kept with the request), earlier requests and exports, the import
  spreadsheets the student came in on, notifications about the student, the links to guardians.
- **Kept:** fee accounts, ledger, payments, receipts, concessions, refunds (PRD FEE-2, FEE-4); marks on submitted
  papers and published report cards (ACA-3, ACA-4); the audit log (AUTH-8); the request itself. Because those refer to
  the student, a shell of the student row stays: name, admission number, date of birth, gender, class history; house
  and APAAR id cleared; `erased_at` set. If nothing refers to the student, the row goes too.
- **Guardians** with no other child at the school: deleted with their sign-in (the account itself only if it belongs
  to no other school: `delete_unlinked_account`). A guardian named as payer on a receipt stays as a shell: name
  "Erased guardian", phone and email replaced. A guardian with another child here is kept unchanged.
- Nothing is pseudonymised beyond that: the prompt does not ask for it. LAWYER: is keeping the student's name on fee
  and exam records after an erasure request acceptable, or must those be pseudonymised?

### Retention (CMP-2)

The schedule is data: `retention_rules` per school, read with the fixed categories in `shared/privacy.ts`
(`GET/PUT /api/v1/privacy/retention`). **The default for every category is keep.** The school may set a period in
months for three categories only, the ones the product can delete; the rest say why they are kept. The nightly job
(`privacy-retention`, 2:30 AM IST) deletes what is older, records a `retention_runs` row (and an audit entry
when it removed something) per school, and removes export files past seven days. `GET /api/v1/privacy/retention/preview` is the dry run: the same
counting, nothing deleted. The job never sets a purge flag, so it cannot touch fees, payroll, results or audit.

**A period for "students who have left" takes two people**, like a single erasure: the leader who sets it and a
second who confirms it (`POST /api/v1/privacy/retention/confirm`, `privacy.erase`; the database refuses the same
person). Until then the job leaves that category alone and the dry run says so. Changing the period clears the
confirmation. One student that can't be erased is logged and tried again the next night; the rest of the run goes on.

### Offboarding (CMP-3)

Platform owner only; steps and the kept list are in `docs/runbooks/offboarding.md`. Routes under
`/api/platform/schools/:id/offboarding`: `GET` (the view), `POST /export`, `POST /export-link`, `PUT /schedule`,
`POST /dry-run`, `POST /delete` (`confirm` = the subdomain, idempotency key required; answers 202).

The deletion runs after the request has answered (it outlasts any request); the console polls the view
(`deletion.status`: running, failed with the reason, done). In order: a **rehearsal** (the row deletion runs in full
and is rolled back, so a record that can't be deleted stops everything before a single file goes), the files, then
the rows and the certificate. From the moment it starts (`status = 'deleting'`) no export can start and the date
can't move. A deletion that stopped before anything went
puts the school back at `scheduled` (export still downloadable); one that stopped after files went stays `deleting`
and is run again. The certificate's time is when the records went.

The deletion is the one place that deletes protected records, and only through one window:
`offboarding_purge_allowed(school)` is true only when the transaction-local flag `app.offboarding_purge` names the
school **and** the school is Offboarded **and** is not the demo school **and** its `school_offboardings` row has an
export, files deleted, no deletion yet, and an agreed date that has arrived by the database's own clock. The existing
guards (`fee_records_guard_delete`, `exam_purge_allowed`, `payroll_purge_allowed`, `hr_records_guard_delete`,
`support_records_are_kept`) were replaced with their previous text plus `OR offboarding_purge_allowed(...)`; no
trigger was dropped or weakened for any other path. `audit_log`, `platform_audit`, `billing_invoices` (and the
billing tables that hang off it, which have no `school_id`) and `usage_daily` are kept; `billing_invoice_drafts`
(unissued drafts) goes with the school. A test (`offboarding.test.ts`) scans every table with a `school_id` after a deletion:
each is either empty for the school or on the kept list, and a second school is untouched.

### SECURITY DEFINER functions added (all on the leak suite's allowlist with a reason)

| Function                                           | Why it must be definer                                                         | Why it is safe                                                                                                                                                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `offboarding_dry_run(school, platform_user)`       | Counts rows in tables the platform role cannot read (e.g. gateway payloads)    | EXECUTE for `platform_app` only; checks the caller is an enabled platform user (support may count; only an owner deletes); returns counts, never rows; fixed `search_path`                                                |
| `offboard_delete_school(school, platform_user, …)` | Deletes from every school table, including ones the platform role cannot write | EXECUTE for `platform_app` only; re-checks owner, Offboarded, not demo, export ready, files deleted, date arrived (OF001–OF007); sets the flag for that one school; identifiers come from the catalogue, never from input |
| `retention_schools()`                              | The nightly job must list the working schools, across schools                  | Returns ids only, of schools in setup, UAT, handover or live; the job then works each school inside its own scope                                                                                                         |
| `delete_unlinked_account(user)`                    | `users` is global; the school role may not delete from it                      | Deletes the account only if it has no role, guardian or staff link in **any** school, checked inside the function                                                                                                         |

### Personal data: what is held, where, for how long, and what erasure does

"Kept" in the period column means there is no automatic deletion and no period has been chosen: the prompt and the
PRD give none, so the product keeps the data until the school sets a period (where it can) or leaves.

| Category                                         | Where (tables; files)                                                                                                                                                                                 | Kept for                                            | Basis recorded in the product                                      | Erasure of one student                                                          | Offboarding                                                                            |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Student identity and class history               | `students`, `enrolments`                                                                                                                                                                              | Kept                                                | Running the school; none stated in the PRD                         | Shell kept if fee or exam records refer to it, else deleted                     | Deleted                                                                                |
| Guardian identity and contact                    | `guardians`, `student_guardians`                                                                                                                                                                      | Kept                                                | Same                                                               | Deleted; payer on a receipt anonymised; shared with a sibling kept              | Deleted                                                                                |
| Health record                                    | `student_health`                                                                                                                                                                                      | Kept; "students who have left" period if set        | Same                                                               | Deleted                                                                         | Deleted                                                                                |
| Documents, photograph                            | `student_documents`; files under `schools/<id>/students/`                                                                                                                                             | Same                                                | Same; photograph shown only with consent                           | Deleted with the files                                                          | Deleted                                                                                |
| Office notes, remarks                            | `student_notes`, `report_card_notes`                                                                                                                                                                  | Same                                                | Same                                                               | Deleted                                                                         | Deleted                                                                                |
| Attendance and leave                             | `attendance_marks`, `student_leave_requests`                                                                                                                                                          | Same                                                | Same                                                               | Deleted                                                                         | Deleted                                                                                |
| Homework activity                                | `homework_reads`, `homework_done`                                                                                                                                                                     | Same                                                | Same                                                               | Deleted                                                                         | Deleted                                                                                |
| Messages, queries, PTM                           | `message_threads`, `thread_messages`, `parent_queries`, `query_messages`, `ptm_bookings`                                                                                                              | Same                                                | Same                                                               | Deleted                                                                         | Deleted                                                                                |
| Marks and report cards                           | `marks`, moderation trail, published report cards, `past_marks`                                                                                                                                       | Kept (submitted and published are frozen)           | PRD ACA-3, ACA-4                                                   | Kept; drafts and imported past marks deleted                                    | Deleted                                                                                |
| Fees                                             | fee accounts, ledger, `fee_payments`, receipts, concessions, refunds, day closings, `gateway_*`                                                                                                       | Kept                                                | PRD FEE-2, FEE-4                                                   | Kept                                                                            | Deleted                                                                                |
| Staff identity, documents, bank details (sealed) | `staff`, staff documents; files under `schools/<id>/staff/`                                                                                                                                           | Kept                                                | Employment; none stated in the PRD                                 | Not applicable (no staff erasure flow)                                          | Deleted                                                                                |
| Payroll, leave, claims                           | payroll runs, payslips, salary structures, loans, leave ledger, claims                                                                                                                                | Kept                                                | PRD HR-4                                                           | Not applicable                                                                  | Deleted                                                                                |
| Statutory and tax records (Prompt 30)            | `staff_statutory_ids` (PAN, UAN, ESI number: sealed, last four in clear, keyed hash), `staff_tds_entries`, `payslip_statutory`, `school_statutory_settings` (TAN, PT registration), `statutory_rules` | Kept                                                | Statutory deductions and filings; frozen with a locked payroll run | Not applicable: staff records, and never erased on request                      | Deleted (the export carries the last four digits, never the sealed number or its hash) |
| Sign-in accounts                                 | `users` (global), `user_roles`, `sessions`, `otp_challenges`, `push_subscriptions`                                                                                                                    | Sessions and codes expire; accounts kept            | Signing in                                                         | Parent sign-in removed; account deleted if in no other school                   | Deleted; accounts in no other school deleted                                           |
| Notifications                                    | `notifications`                                                                                                                                                                                       | Kept; own period if set                             | None stated                                                        | Those about the student deleted                                                 | Deleted                                                                                |
| Message log                                      | `message_log` (recipient masked and hashed, cost, status)                                                                                                                                             | Kept                                                | Billing the school for messages                                    | Kept (no name or full number in it)                                             | Deleted                                                                                |
| Consent answers, paper forms                     | `consent_events`; files under `schools/<id>/consents/`                                                                                                                                                | Kept                                                | The school's record of consent                                     | Deleted; a summary stays with the request                                       | Deleted                                                                                |
| Privacy requests                                 | `data_requests`                                                                                                                                                                                       | Kept                                                | The school's record of what it did                                 | This request kept, earlier ones deleted                                         | Deleted                                                                                |
| Data exports                                     | `privacy_exports`; files under `schools/<id>/exports/`                                                                                                                                                | 7 days (fixed)                                      | So copies do not pile up                                           | Deleted                                                                         | Deleted                                                                                |
| Import spreadsheets                              | import batches and staged rows; files                                                                                                                                                                 | Kept; own period if set                             | None stated                                                        | The spreadsheets the student was in, and the student's staged rows, are deleted | Deleted                                                                                |
| Audit log                                        | `audit_log` (names, phones and emails masked; record ids kept)                                                                                                                                        | Kept                                                | PRD AUTH-8                                                         | Kept                                                                            | **Kept**                                                                               |
| Support access and tickets (Prompt 33)           | `support_grants`, `support_sessions`, `support_tickets`, `support_ticket_messages`; ticket attachments                                                                                                | Kept                                                | Support for the school                                             | Not touched: a ticket's text may mention a student (gap, below)                 | Deleted                                                                                |
| Platform notices naming a school                 | `platform_notice_schools`                                                                                                                                                                             | Kept                                                | Telling schools about incidents                                    | Not applicable (no personal data)                                               | Deleted                                                                                |
| Platform billing and usage                       | `billing_*`, `usage_daily`, `schools` (name, address, GSTIN)                                                                                                                                          | Kept                                                | PRD BILL-3 (GST documents)                                         | Not applicable                                                                  | **Kept**                                                                               |
| Platform audit, offboarding record               | `platform_audit`, `school_offboardings`                                                                                                                                                               | Kept                                                | Proof of what the platform did                                     | Not applicable                                                                  | **Kept**                                                                               |
| Backups, old file versions, logs                 | RDS backups, S3 noncurrent versions, CloudWatch                                                                                                                                                       | Their own schedule (`docs/runbooks/offboarding.md`) | Recovery                                                           | Not reached; they expire                                                        | Not reached; they expire                                                               |

### No tracking, no advertising

Checked on 11 Oct 2026 by searching the app and `index.html`: there is no analytics, advertising or behavioural
tracking script, pixel or SDK, and no code that profiles a child. The only third-party requests the app makes are
Google Fonts (the stylesheet and font files, loaded in `index.html`) and Razorpay's checkout script, loaded only
when a parent starts an online payment. LAWYER: Google Fonts sends the visitor's IP address to Google; decide
whether to self-host the fonts.

### Known gaps

- On AWS the API's role cannot yet delete or list files (`docs/runbooks/offboarding.md`, last section): erasure,
  expired exports and offboarding fail safe (nothing deleted) until the owner approves the IAM change.
- A support ticket's text or attachment may mention a student; erasure does not search tickets.
- No notification is sent when a request is raised or answered: the office sees it in Settings → Privacy, the parent
  in "My data and privacy".
- The erasure outcome's labels and the request answers are English.
- There is no "end this person's sessions" button (used in the breach runbook).
- **One platform owner can offboard, export, record today's date and delete on the same day.** The date is whatever
  the owner records as agreed. A second owner's confirmation, a minimum wait and proof that the school received the
  export are owner and legal decisions (For the lawyer, 12), not built.
- A photograph filed under a name without the word photo (or picture, portrait) is not recognised as one. A typed
  "this is a photograph" flag on the document is the follow-up.
- Receipts keep the payer's name as written (`fee_payments.payer_name`, immutable); attendance corrections and
  circular recipient lists keep the erased student's record number. The erasure's "kept" list says so.
- The retention dry run plans each former student one by one: slow for a school with thousands of leavers.
- Exports deflate each file in memory in the API or worker process (files over 64 MB are listed, not copied); the
  offboarding export runs in the API process and is lost on a restart (it can be started again after an hour; a deletion after 45 minutes without a sign of life).
  A normal shutdown waits for both.
- The sign-in lookup does not skip anonymised guardian shells (they share one unroutable number and have no
  children, so nothing can be reached through them).
- The deletion certificate does not count accounts kept because another school still uses them.
- `delete_unlinked_account` may be called by the school's database role for any user id; it removes only an account
  with no role, staff record or guardian phone anywhere.
- No breach register, no nomination, no DPO record: the prompt lists none.

### For the lawyer

1. The whole notice text (`shared/privacy-notice.ts`, three languages), and whether a translated notice needs
   separate review. Hindi and Kannada were machine-written.
2. Who is the Data Fiduciary and who the Data Processor for student, staff and billing data; what the school's
   contract with us must say.
3. Whether consent is the right basis for photographs, SMS, WhatsApp and location, and the basis for everything not
   gated on consent (attendance, marks, fees, in-app messages).
4. Verifiable parental consent for a child: is a signed-in guardian (phone OTP, phone number given by the school)
   enough? Is a paper form uploaded by the office enough? What must be kept as proof?
5. When two guardians disagree, the product treats the purpose as not allowed. Confirm.
6. Whether an older student may or must consent for themselves, and at what age (the product asks guardians only).
7. Time limits for answering access, correction, erasure and grievance requests (the product has only the school's
   own target, default 30 days).
8. What an access request must contain, and whether excluding the other guardian's contact details, office notes
   and staff details is right.
9. Erasure: whether fee, exam and audit records may be kept after a request, for how long, and whether they must be
   pseudonymised; whether erasure may be refused while the student is enrolled (the product requires the student to
   have left).
10. Retention periods for every category in the table above (the product suggests none), including the audit log
    after a school leaves.
11. Breach notification: who must be told, in what form, by when (`docs/runbooks/breach-notification.md`, every
    `LAWYER:` mark).
12. Offboarding: the waiting period before deletion, what the certificate must say, how backups must be handled,
    and whether the kept list is right.
13. Whether a grievance officer named by the school is sufficient, whether we must name our own, and whether a Data
    Protection Officer or a nomination facility is required.
14. Cross-border transfer: data is stored in AWS Mumbai; Google Fonts and Razorpay are the only third parties
    reached from the browser; SMS, WhatsApp and email vendors are not chosen yet.
15. The status of the DPDP Rules and their commencement dates at the time of launch.

## Messages, queries and PTM booking (Prompt 23; PRD COM-6, COM-7)

Contract: `shared/threads.ts` (messaging hours, query numbers and the 24 h / 48 h pills, PTM slots). Code:
`src/threads/` (context and the school's clock, threads, notifications, queries, PTMs), `src/routes/threads.ts`,
`queries.ts`, `ptm.ts` (schemas in `threads-schemas.ts`), migration 0020.

| Endpoint (`/api/v1`)          | Who                              | What                                                                                                          |
| ----------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /threads`                | `communication.view`             | the caller's threads (a parent's children's, plus an empty one per child's class teacher; a teacher's own)    |
| `POST /threads/messages`      | `communication.edit` (parents)   | 201 a parent writes to a child's class teacher or a teacher of the child's section (starts the thread)        |
| `POST /threads/:id/messages`  | `communication.edit`             | 201 either side writes in a thread they are a party to                                                        |
| `POST /threads/:id/read`      | `communication.view`             | the caller's side opened it (its unread count goes to 0; not audited, like read receipts elsewhere)           |
| `GET /queries`                | `communication.view`             | a parent's children's queries, or every query for the admin and principal, with the pills                     |
| `POST /queries`               | `communication.edit` (parents)   | 201 a query about the parent's own child, numbered Q-1001 upwards per school                                  |
| `POST /queries/:id/messages`  | `communication.edit` (parents)   | 201 the parent adds to their own query (409 once resolved)                                                    |
| `POST /queries/:id/replies`   | `communication.queries.manage`   | 201 the school replies under the team's name; an open query moves to in progress                              |
| `PATCH /queries/:id`          | `communication.queries.manage`   | status and/or assignee (resolving stamps `resolved_at`, reopening clears it)                                  |
| `GET /ptm`                    | `communication.calendar.edit`    | every PTM: teachers × slots, each booking with the family                                                     |
| `GET /ptm/family`             | `communication.view`             | a parent's children's PTMs: the times other families took (never whose) and their own bookings                |
| `POST /ptm`                   | `communication.calendar.edit`    | 201 a PTM: a `calendar_events` row (type `ptm`) and its setup                                                 |
| `POST /ptm/:eventId/invites`  | `communication.circulars.manage` | "Send invites": one circular to all parents (a whole-school PTM) or one per class, through the gateway        |
| `POST /ptm/:eventId/bookings` | `communication.edit` (parents)   | 201 a slot for the parent's own child with one of its teachers at that PTM; 409 `slot_taken`/`already_booked` |

- **Who reads a thread.** The child's guardians (a parent sees every thread of their own children) and the teacher in it;
  nobody else, the school's admins and principal included unless they are that teacher. Every query filters by the
  session's children or staff record; another family's or teacher's thread is the same 404 as a missing one. A parent
  writes only to a child's class teacher or a subject teacher of the child's section (the timetable's subject teachers).
- **Unread state is per side,** as the prompt asks: one count for the family (any guardian opening the thread reads it
  for both) and one for the teacher. A write's response carries only the message it wrote (the client adds it to the
  conversation), so the response kept for idempotent replays holds no second copy of the conversation; the list returns
  each thread's latest 50 messages (a teacher's newest 100 threads).
- **Invites** go once: a second "Send invites" is a 409 unless the body says `{ "resend": true }` (the console's "Send
  invites again"), so a double click or a second admin never texts every family twice; 10 an hour per person.
- **Messaging hours,** on the server: Monday to Saturday, not a holiday (the one holiday list), 9 AM up to 5 PM IST, for
  both sides (409 `messaging_closed`). **The demo school runs on the mock's clock** (`DEMO_NOW`: Thursday 10 September
  2026, 1:10 PM IST): its messaging hours, new messages' and queries' times and the queries' ages use it, so the demo
  behaves at any hour as the mock did; every other school uses the real clock.
- **Notifications.** A message writes a bell item (`notice.message`, dedupe `message:<id>`, "New message from {name}")
  for each person on the other side (the teacher's account; every account of the child's guardians, each in their
  language) in the message's transaction, and enqueues `message-push` (`{ messageId }`), which pushes them through
  Prompt 15's sender and the gateway (`message_log` purpose `message`). Without a running queue the request pushes after
  its commit. The push and the bell name who wrote, never what they wrote.
- **Personal data.** Message and query texts are never logged; their audit entries (`thread.message_sent`,
  `query.raised`, `query.parent_message`, `query.replied`) hold ids, the side, the category and the length only. The
  console's query list carries the guardian's phone only under the `guardian_phones` field rule; parents never get it.
- **Query numbers** are taken under a per-school advisory lock held to the end of the raising transaction (two parents at
  once get consecutive numbers; a rolled-back raise uses none), backed by `UNIQUE (school_id, number)`. Replies go out
  under the team's name (Accounts office, Transport desk, Office; an academic query under the assigned teacher's).
- **PTMs** are calendar events (Prompt 22's `calendar_events`, type `ptm`) with a `ptm_setups` row: times, slot length
  (10, 15 or 20 minutes), teachers and classes. A new one must be after today, on a school day.
  `UNIQUE (school_id, ptm_id, staff_id, slot_time)` and `UNIQUE (school_id, ptm_id, student_id)` hold one family per
  slot and one booking per child; the booking inserts with `ON CONFLICT DO NOTHING`, so of two parents booking the same
  slot at once the second waits for the first, inserts nothing and gets 409 `slot_taken` ("That slot was just taken by
  another family. Pick another time.").
- **Seed:** the demo's four threads (two waiting on Priya), Q-1021 (Transport, resolved) and Q-1024 (Fees, in
  progress), and the 12 Sep PTM with the slots other families took (booked before School OS: `booked_by` null, so the
  console doesn't call them "in the app"); 10:30 is free with Priya. The series continues at Q-1025. Real schools get
  none of it.

## Student lifecycle and the year rollover (Prompt 34; PRD CORE-5, CORE-6)

Contracts and pure rules: `shared/student-lifecycle.ts` (states, transitions, the withdrawal-date rule, the
certificate's frozen shape) and `shared/rollover.ts` (`buildPlan`: the promotion mapping and the carry-forward;
`planFingerprint`; the pre-flight codes). Code: `src/lifecycle/` (`events.ts`, `transitions.ts`, `certificates.ts`),
`src/rollover/` (`common.ts`, `prepare.ts`, `plan.ts`, `preflight.ts`, `commit.ts`, `status.ts`, `bench-cli.ts`),
`src/routes/student-lifecycle.ts`, `src/routes/rollover.ts` (zod in `lifecycle-schemas.ts`), `src/http/view-year.ts`,
`src/db/view-year.ts`, migration 0033.

| Endpoint (`/api/v1`)                 | Who                                                     | What                                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /academic-years`                | anyone signed in at the school                          | the years one can look at (`upcoming`, `current`, `archived`) and the current one                                                                      |
| `GET /students/:id/lifecycle`        | `students.view` + scope                                 | the student's history: events, every year's enrolments, certificates (the office's notes and the certificates only for roles that read them)           |
| `POST /students/:id/withdraw`        | `students.lifecycle.manage` (admin), whole school       | `{ effectiveOn?, reasonCode, note?, certificate? }` → 201; the places in class closed on the last day; audited `student.withdraw`                      |
| `POST /students/:id/reinstate`       | `students.lifecycle.manage`                             | `{ sectionId, rollNo?, note }` → 201; a new place in class (the old one stays closed); audited `student.reinstate`                                     |
| `POST /students/:id/certificates`    | `students.certificates.issue` (admin)                   | `{ kind: 'transfer', conduct?, remarks?, allowDues? }` → 201, or 200 with the one already issued for this leaving; audited `student_certificate.issue` |
| `GET /certificates/:id`              | `students.certificates.view` (admin, principal, office) | the certificate as issued (the print page)                                                                                                             |
| `GET /rollover`                      | `rollover.view` (admin, principal)                      | where the school stands and its last rollover                                                                                                          |
| `POST /rollover/prepare`             | `rollover.manage` (admin)                               | makes the next year ready (below); adds only what is missing; audited `rollover.prepare`                                                               |
| `POST /rollover/fee-structures/copy` | `rollover.manage`                                       | copies this year's fee structure for each class of the new year that has none (dates a year on); audited                                               |
| `GET /rollover/plan`                 | `rollover.view`                                         | **the dry run**: every student's next class, what is carried, the checks, and `planHash`. Writes nothing                                               |
| `PUT /rollover/decisions`            | `rollover.manage`                                       | the exceptions: `detain`, `leave`, or `promote` into another section (`promote` alone removes an exception); audited                                   |
| `POST /rollover/commit`              | `rollover.commit` (admin, with the `fee_dues` rule)     | `{ planHash, confirm: '<new year>', acknowledged: [warning codes] }` → what was done; all or nothing; audited `rollover.commit`                        |

**The lifecycle is a state machine in the database.** A student is `active`, `withdrawn` or `graduated`
(`students.status`, unchanged). The moves allowed are active → withdrawn, active → graduated, and withdrawn or
graduated → active (a reinstatement); a trigger refuses any other (`SL001`). Every move has its dated row in
`student_lifecycle_events` (`admitted`, `section_changed`, `withdrawn`, `reinstated`, `promoted`, `detained`,
`graduated`) from the SAME transaction: a deferred constraint trigger checks at commit and, for a writer that brought
none, records the event itself (dated today, by "School OS"), so no code path can change a status without its
history, and the previous release keeps working while 0033 is already applied (its `PATCH` set the status alone). The history is append-only for every role (ordered by
`event_no`, an identity: the order events were recorded in, which is also how "the latest leaving" is found). The
lifecycle always works in the school's real current year, whatever year the request is looking at. `POST /students`, `PUT /students/:id/enrolment` and `PATCH /students/:id` write their events
too, and a `PATCH` of `status` goes through the same transitions (`changeStatus`). Students who had already left when
0033 was applied get the event their status implies. Imports write no events (an import's undo deletes what it made).

- **Withdrawal** closes every open place in class (this year's, and one already given in a year made ready) the day
  after the last day (an enrolment's `ends_on` is the first day off the register, as rosters read it), which may be
  dated up to 60 days back, never before the class began and never ahead. Nothing historical
  is rewritten: the ledger, report cards, attendance and the closed enrolment stay as they are. What follows without
  anything being written: registers list only students with an active place, so no attendance is taken; late fees are
  charged only to students still at the school; a parent's sign-in reaches only active children.
- **Reinstatement** is a new place in a section of the current year; the old one is never reopened. A place closed
  earlier the same day (a withdrawal by mistake) stops where the new one begins, so nobody is on two registers on
  one day.
- **Transfer certificates** (`student_certificates`) certify a leaving (the latest `withdrawn` or `graduated` event;
  one each: asking again returns the same certificate and takes no number). The number comes from the school's
  gapless `tc` series (`number_series`, 0008; format `schools.number_formats.tc`, `TC/2026-27/001`) taken last, under
  `FOR UPDATE`, inside the write; a trigger (`SL003`) accepts only the number the transaction just took. What the
  certificate says is frozen in `data` (school, names, dates, last class, reason, attendance, dues, conduct, remarks):
  a reprint is the same document. Refused while fees are due unless `allowDues` (the amount is then on the
  certificate and in the audit entry). There is no cancellation: a wrong certificate is an open question.

**The year a request works in.** Every "this year" query resolves through Postgres's `app_year_id()`: the school's
current year (`academic_years.is_current`), or the year named by the transaction's `app.view_year`, which
`withSchool` sets from the request's `X-Academic-Year` header (`src/db/view-year.ts`, an `AsyncLocalStorage` entered by
the `viewYear` middleware; jobs and the seed have none and always work in the current year). So the year select in
the app reads another year with the same endpoints. **Only the office and the principal** (admin, principal,
accountant) look at another year: anyone else gets 403 and is listed only the current year, because their scope is
their classes or children of now (a teacher asking for last year would otherwise read the class she had then). A year
made ready but not started is read, and its **setup** written (`UPCOMING_YEAR_WRITES`: a new admission, a student's details and their place in a class, guardians, the
timetable, fee structures, route fees and rules, holidays, the calendar; never a withdrawal, a reinstatement or a
certificate); any other write there (the counter, online
payments, registers, marks, leave, payroll, imports) is `409` with `reason: 'year_not_started'`, so a forgotten year
select can't put a receipt into next year. An **archived** year is read-only: the middleware answers
`409 year_archived` to every write except signing in and out, the bell and exports. A label the school
doesn't have is 404. The dashboards' per-school cache is bypassed for another year. In an archived year the Students
API (`/students`, `/students/:id`) shows each student with the place they held when the year ended (the rollover
closed those enrolments), whatever became of them since; other modules' rosters (attendance, homework, circular
audiences) are built from active enrolments and are empty there: see "Known limits".

**An archived year can't change, whoever asks.** `academic_years.archived_at` is set only by a committed rollover; an
archived year is never current again and its row never changes. Row triggers (`ENABLE ALWAYS`) refuse INSERT, UPDATE
and DELETE (`YA001` → 409 `year_archived`) on every table keyed by the year or by one of its sections, fee accounts,
exams, papers, plans or registers: sections, enrolments, holidays, timetable settings, slots and substitutions,
subject teachers, attendance registers, marks and head counts, homework, syllabus plans and chapters, exams, papers,
marks, the moderation trail, report cards, fee
structures, routes and riders, one-time heads, concession and late-fee rules, fee accounts, the ledger, fee payments,
concession requests, refunds, staff leave requests and the leave ledger. The current year also can't be moved from
Settings past a year whose students are still in class (`YA003`): the rollover is the only way forward. The one
bypass, like the ledger's: `app.year_purge` for a demo school, a training sandbox or a draft school (the seed's
`--reset`, the demo reset, `reset_training_sandbox`).

**The rollover**, one school at a time:

1. **Make the next year ready** (`prepareNextYear`; any day, repeatable, only ever adds to the year nobody is in
   yet): the year row; every section again (same class, name, room, class teacher) plus the section each class with
   students moves into (9-B's go to 10-B); the timetable's settings and, when asked, this year's lessons and subject
   teachers for sections that have none; route fees, one-time heads, concession rules (each rule's latest version) and
   the late-fee rule, each only when the new year has none. It opens the school's `rollover_runs` row (a draft).
   Fee structures are per class: the plan says which classes need one; copy this year's, or set them in Fees →
   Structure with the new year chosen.
2. **The plan** (`loadPlan` → `buildPlan`, pure): each student with a class this year is promoted to the next class
   by `classes.sort_order` and the same section letter, graduates from the last class, or follows the office's
   decision (detained in the same class, leaving, another section); a student the office already placed in the new
   year keeps that place. Roll numbers in each new section go by name after the ones already taken. Every fee
   account's balance (the sum of its ledger: dues, or credit) that isn't zero is carried; leave balances by each
   type's cap (`carryForwardHalfDays`). The dry run returns it with a SHA-256 of everything the commit would write or depends on: every student's move and
   roll number, every carried amount, the leave carried, the dates, the fee structure version each class's accounts
   are opened from (so the amounts charged), the sibling rule, the route fees and the riders, and the checks as they
   stood (each code with its count: a warning ticked for 2 waiting requests is no tick for 7). Not covered: the
   guardian links and dates of birth the sibling discount is worked out from.
3. **Pre-flight.** Blockers stop the commit: `too_early` (it opens the day after the year ends, since the last day
   is still a school day; a demo or training school any day), `no_section`, `no_fee_structure`, `balance_too_large`, `online_payments_open` (an order of the last 30
   minutes not yet settled), `online_payments_held` (money held for the office to check), `counter_open` (today's
   receipts with no day-end). Warnings are unfinished work the year would be archived with, each to be ticked:
   `exams_unpublished`, `leave_pending`, `concessions_pending`, `refunds_pending`, `payroll_open`, `late_records`
   (registers and homework entered in the old classes after the year ended stay with them), `unplaced_active`,
   `no_students`.
4. **The commit** (`commitRollover`), one transaction:
   - the school's rollover lock, the advisory locks the work takes, then both years' rows `FOR UPDATE`. Every guarded
     table's trigger takes `KEY SHARE` on its year's row, so a write to either year either committed before this
     point and is read, or waits and is refused when it sees the year archived. Nothing can land in between;
   - already rolled over into the year asked for? Then nothing is written and the first commit's figures are
     returned: a second run does nothing;
   - the plan is drawn up again and its hash compared with the one reviewed (409 `plan_changed` otherwise); the
     checks run again (409 `rollover_blocked`);
   - the writes: this year's places closed as `completed` and the new ones opened on the same day, the new
     year's first (a demo or training school rolling over early: today), so nobody is in two classes or in none
     (status and `ends_on` are all that changes on an old place); leavers `withdrawn`, the last class `graduated`; an event for every student; bus riders onto the same
     route; a fee account for everyone with a class in the new year (`generateAccounts`, as Fees does) and an account
     that holds only the balance for someone who isn't coming back but owes or is owed (a placeholder with no charges: if the student is reinstated, "Generate fee accounts" bills it in
     place exactly as a new account, setting the structure of the class they join, their route and the sibling rule;
     `fee_accounts` takes that one update only while the account has no charges, a trigger and its ledger's keys
     refuse any other); each balance as one
     `opening_balance` ledger entry on the new account, tied to the account it came from in `rollover_fee_carries`
     (a composite key to the entry and its amount). **The old year's accounts and ledger are not written to at all**:
     the sum of the old year's balances equals the sum of the new year's opening balances; leave carried as
     `carry_forward` entries (one per person and type, ever);
   - the run is marked committed (a policy checks the transaction's actor is an admin of the school, as for the
     permission table), then the old year is archived and the new one made current.
     There is no undo: the commit is deliberate (typed confirmation, ticked warnings, the audit entry) and what it
     wrote is ordinary records that the lifecycle (reinstate, section change) and Fees can correct from there.

| Module               | What the rollover does                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Years                | old year archived (read-only), new year current                                                                                                                                    |
| Students, enrolments | old places closed as completed; new places by the plan; leavers withdrawn, last class graduated; an event each                                                                     |
| Sections             | made at "make ready": the same sections plus the ones promotions need; class teachers kept                                                                                         |
| Timetable            | settings copied; lessons and subject teachers copied on request (never a teacher who has left, never a clash); substitutions not carried                                           |
| Attendance           | nothing carried; the old year's registers frozen                                                                                                                                   |
| Fees                 | route fees, one-time heads, concession and late-fee rules copied at "make ready"; fee structures copied on request; accounts opened; balances as opening balances                  |
| Concessions, refunds | approved concessions don't carry (ask again); pending requests and refunds can't be decided once the year is archived (warnings)                                                   |
| Online payments      | a payment for an order made before the rollover is posted to the student's account in the new year (`liveAccountId`; the gateway's own record keeps the order's account)           |
| Exams, report cards  | nothing carried; frozen cards keep the class and school they were issued with; unpublished exams stay unpublished (warning)                                                        |
| Homework, syllabus   | nothing carried                                                                                                                                                                    |
| Staff leave          | closing balances carried by each type's cap as `carry_forward` entries; the old year's requests and ledger frozen                                                                  |
| Payroll              | untouched (calendar months); an unlocked month in the old year is a warning, since its leave can no longer change                                                                  |
| Dashboards           | class and fee figures follow the current year at once (`app_year_id()`; the kept figures are dropped by the commit); the year's attendance counts from the year today's date is in |

**Measured** (`npx tsx --env-file-if-exists=../.env src/rollover/bench-cli.ts [extra students]` from `server/`, on
the local Docker Postgres, everything rolled back): the demo school (160 students): commit 2.9 s; the demo school
with 1,840 more students (2,000; 6,356 ledger entries before, 13,694 after): make ready 0.25 s, dry run 0.28 s,
commit 2.7 s, in one transaction of about 20 statements (rows go in by `jsonb_to_recordset`, 2,000 a statement).

**Known limits.** In an archived year only the Students API reads class lists as the year ended; attendance,
homework, exam and circular rosters are built from active enrolments and come back empty there (fee accounts and
ledgers, fee structures, the timetable, exams, report cards by exam and the lifecycle history are read by year or by
record and work). A receipt of an archived year can't be refunded (its ledger is closed: decide refunds before the
rollover). A cheque or DD of an archived year that bounces IS cancelled as usual (only a cheque or DD): the amount is owed again
as a brought-forward entry on the student's account in the current year, tied to the receipt by its description and
the cancellation row; the old ledger is not written to, so the archived account still reads the cheque as paid and
the new year's opening balances then exceed `rollover_fee_carries` by that amount. A rejection of a concession or
refund request of an archived year can still be recorded (nothing is posted); `student_leave_requests` and homework
ticks are by date or by family, not by year, and are not guarded. A demo or training school that rolls over before
the new year starts leaves students the office had already placed in the new year without a class until it starts. A leave request for the old year's last days can't be applied for after the rollover. There is
no undo and no certificate cancellation. The demo school's fixed day (10 September 2026) stays in 2026-27 after a demo
rollover, so its leave screens then name an archived year until the demo is reset.

**Support views** (Prompt 33). None of these routes is on the support-readable allowlist: a support view reads
neither a student's history, a certificate nor the rollover's plan (a certificate and the plan carry names, dates of
birth and dues), and every write here is refused like any other (`support_read_only`; `support-access.test.ts` names
them). A view always reads the current year.

**Migration 0033** (`0033_rollover.sql`): `academic_years.archived_at`; `app_year_id()`, `app_year_purge()`; the
archive guards; `fee_payments`' key to its gateway payment without the account (a late payment lands on the new
year's account); `student_lifecycle_events`, `student_certificates`, `rollover_runs`, `rollover_decisions`,
`rollover_fee_carries` (forced RLS, `school_id`-leading indexes, leak-suite fixture rows in
`leak/lifecycle-fixture.ts`); the state-machine triggers; and `reset_training_sandbox` (0032's, plus the year purge
around the deletes and the five tables' deletes). The seed's `--reset` and the demo reset delete them under
`app.year_purge`; a plain re-seed of a rolled-over school is refused with "seed it with --reset".

## Security hardening (Prompt 36)

The threat model, the OWASP ASVS L2 self-assessment, the local DAST run and the brief for the external test (VAPT)
are in `docs/security/`. What the code adds, and the test that keeps each part honest:

- **Every route validates its input with zod.** `validate()` handlers are tagged with their target.
  `route-inventory.test.ts` fails when a route has a `:param` with no `validate('param')`, or a POST, PUT or PATCH
  with no body schema (unless it is on the reviewed body-less list). Its source scan fails on any raw `c.req.query()`,
  `.json()` or `.text()` outside the reviewed places (webhooks, the dev file store). `validate()` also refuses a NUL
  character anywhere in the input with 400: Postgres text can't hold one.
- **The IDOR matrix** (`integration/idor-matrix.test.ts`) calls every `/api/v1` route that has a record id in its
  path, over HTTP, in three ways:
  - school A's people with school B's ids, where school B's rows are hashed before and after;
  - a parent with another family's ids;
  - a teacher with another section's ids.

  Writes get a body generated from their own zod schema. Only a 404 counts as proof of the record check. GET routes get a positive control on the caller's own record; in the scoped classes, a write counts only when the caller's own record gets past the role. The counts are a ratchet. A new `:id` route fails the first test until its
  table is added to `ID_TABLES`.

- **Enumeration** (`integration/enumeration.test.ts`): every pre-sign-in path answers a person who exists exactly
  like one who doesn't (status, body, headers, cookies). An account locked through one of its sign-in names answers
  its other names like a wrong password.
- **Uploads are checked by their bytes** (`src/storage/sniff.ts`). Completing an upload reads the file's first 16
  bytes (a ranged GET on S3) and refuses it when they don't match the declared type's signature. Imports keep their
  own reader.
- **Expensive routes have per-person limits** (`src/http/costly.ts`): exports, estimates, heavy reports, imports,
  searches and upload links, one table, counted per kind. `costly-routes.test.ts` checks every entry is a real route
  and that every export, estimate and import route is listed.
- **New passwords** (invite, reset, platform enrolment) may not be a common password, a common word with digits
  around it, a repeat, or a keyboard or digit run (`src/auth/weak-passwords.ts`). Sign-in takes any stored password.
- **CSV exports** all use one formula guard (`shared/csv.ts`).
- **Logs** drop `ticket`, `link`, `url` and `signature` keys, and mask 43-character tokens and S3 link signatures in
  free text.
- **The app's CSP** is in `scripts/security/csp.ts`. Every production build carries it as a meta tag. `vite preview`
  sends it as a header together with the other security headers, and proxies `/api` (set `API_PORT`), so a local scan
  sees what production will. The CloudFront header version (`infra/modules/edge`, `enable_app_csp_header`) needs the
  owner's OK, and `infra-csp.test.ts` keeps it equal to the build's.
- **Migration 0036**: `sign_off_handover` signs only as the transaction's own actor. The leak suite's
  `SECURITY_DEFINER_CALLERS` names who may call each allowlisted function, and the check requires
  `search_path = pg_catalog, <schema>, pg_temp` exactly.

## Seed: the demo school

`npm run db:seed` loads **Aarambh Public School** (subdomain `aarambh`, `live`): 160 students, 299 guardians,
306 student-guardian links, 160 enrolments in 2026-27, 36 staff with 192 document records, 4 sections (of 2026-27),
179 office notes, 160 health records and 640 student document rows (Prompt 9),
10 subjects and the 8-period bell schedule, and the sample sections' week from the mock (192 lessons, 38 subject
teachers; Priya teaches 10-A Maths in period 6 on Thursdays; Prompt 12). A re-seed loads the week only into a year that
has none, so the office's own edits stay; `--reset` and the demo reset load it again. Test School B has no timetable. It also loads **Test School B** (`test-school-b`, 20 students, Draft with a ₹10,000
monthly plan and no admin, so the console's Setup → UAT shows its reason), a second school to test leaks against.
Aarambh is the demo school (`is_demo`). A re-seed never changes a school's lifecycle state or demo flag (both are set
when the row is created); the lifecycle moves only through the console. Loading both needs `NODE_ENV=development` or `test` and refuses on RDS (where the
`rds_iam` role exists). `npm run db:seed -- --demo-school-only` loads Aarambh alone and may run anywhere, staging and
production included: the permanent demo tenant (PLAT-8). The data comes from `server/db/seed/aarambh.json`, which `npm run seed:export`
(`scripts/seed/export-mock.ts`, run with tsx and the app's `@/` alias) exports from `src/mock`. The server never
imports `src/`, and a test fails if the committed file drifts from the mock.

The seed connects as the app's own roles: `schools` rows through `withPlatform`, everything else inside `withSchool`.
On AWS, `scripts/ops/seed-remote.sh` runs the release's `dist/seed.js` (built with `aarambh.json` embedded, like the
migrations) through the migrate step's SSM tunnel with `SEED_DB_AUTH=password`: `SEED_APP_DB_USER` /
`SEED_APP_DB_PASSWORD_FILE` and `SEED_PLATFORM_DB_USER` / `SEED_PLATFORM_DB_PASSWORD_FILE` (IAM tokens the script
mints with the operator's credentials) plus `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_SSL_CA` and the tunnel
(`src/db/seed/seed-settings.ts`). Staging only, or production with `--production-demo-school` and no sign-ins;
`docs/backend/deploy.md`, "Seeding staging".
Ids are derived from the mock's keys (`src/db/seed/ids.ts`, in the UUID v7 layout), and every insert is an upsert, so
re-running leaves the same rows and values (only `updated_at` moves) and adds one `seed.load` audit entry. `--reset`
deletes each seeded school's rows (as that school, through RLS) and reloads them in the same transaction, so a failed
reload leaves the school as it was; it also clears `schools.settings`. The `schools` row and the append-only
`audit_log` stay. Staff and student document rows carry
an S3 key, but there are no real files: in development (`NODE_ENV` development or test, not on RDS, not through the
tunnel, and the local file store: `FILE_STORE` unset or `local` and no `FILES_BUCKET`) `db:seed` writes a small
placeholder (a one-page PDF, or a 1×1 PNG for images) at each seeded key under `FILES_DIR`, in the layout the local
store reads, and never replaces a file already there, so seeded documents download locally. On S3 environments (staging,
production) it writes nothing: the seed never touches a bucket, and seeded documents there have no file. Money is stored in paise (`basic_pay_paise`) and phones in E.164.

## Signing in to the database on AWS

`src/db/connection.ts` turns the settings into what each `pg.Pool` (and pg-boss's own pool) takes:

- **IAM tokens, no passwords.** With `DB_AUTH=iam` the pool's `password` is a function that returns an RDS IAM token:
  a SigV4-presigned `connect` request (valid 15 minutes) signed locally by `@aws-sdk/rds-signer` with the instance
  role's credentials (no API call). Each pool (the API's, the health check's, pg-boss's, the platform pool) has its
  own provider, which reuses a token for 2 minutes and then signs a new one; concurrent connects share one signing,
  and a failed signing isn't cached. When Postgres rejects a token (`28P01`, or `28000` from RDS's PAM check) the
  provider drops it, so the next connection signs afresh: the pools build their clients with a `pg.Client` subclass
  (`clientDroppingRejectedTokens`, passed as pg's `Client` option, which pg-boss's pool honours too). RDS checks `rds-db:connect` when a connection opens, so open connections are
  unaffected by token expiry. `@aws-sdk/rds-signer` (pinned 3.1146.0) and its dependencies are pure JavaScript;
  `scripts/deploy/package-server.sh` fails if a native addon ever appears in the release.
- **Verified TLS.** `ssl: { ca, rejectUnauthorized: true }` with `ca` from `DB_SSL_CA` (the RDS global bundle,
  `server/certs/README.md`); node-postgres sets the TLS server name from the host, so the certificate must name
  `DB_HOST` (libpq's `verify-full`). Through a tunnel (`127.0.0.1`) the server name is set to `DB_HOST` explicitly.
  The CA file is read at startup, so a missing bundle stops the server before it listens. Tests run node-postgres
  against a local TLS server with test-only certificates (`src/__tests__/fixtures/tls/`): a good chain and name pass,
  a foreign CA and a wrong host name fail.
- **Roles.** The instance role may sign in as `app_user` only (`infra/modules/compute`); `platform_app` gets its
  grant and `DB_PLATFORM_USER` when the platform console (Prompt 7) uses it. Migrations run as `migrator` from the
  deploy workflow through an SSM tunnel (`scripts/deploy/migrate-remote.sh`, `docs/backend/deploy.md`); the first
  run of 0002 is by the RDS master user, once, by an operator. The app servers never hold migration rights.
- **Connect timeouts:** 2 s for the API's pools and pg-boss in the app (fail fast when the database is down); 15 s
  for the migrate step's pool and pg-boss's migrate pool, which connect through an SSM tunnel from outside AWS.
- Locally nothing changes: `DB_AUTH` is unset and the URLs in `.env` carry the passwords.
- pg-boss runs in the API with `reindex: false` (REINDEX needs ownership, which `app_user` doesn't have). Index
  upkeep for the job tables is a follow-up for the migrate step or an ops job, as `migrator`.
- `db:migrate` creates the `pgboss` schema only when it is missing, so a later run as `migrator` (which has no
  `CREATE` on the database) works; checked by running the migrations and the pg-boss install as `migrator`.
- If staging already ran Prompt 3's pg-boss as the master user, `db:migrate` hands the existing `pgboss` objects to
  `migrator` (the master can, as their owner).

## Jobs

pg-boss runs inside the API process on both servers and makes sure each scheduled run happens once across them
(`src/jobs/index.ts`). Queues retry 5 times with exponential backoff (30 s up to 1 h), and finished jobs, failed ones
included, stay in `pgboss.job` for 30 days for inspection. Recurring jobs, scheduled in IST:

| Job                   | When        | What                                                                                        |
| --------------------- | ----------- | ------------------------------------------------------------------------------------------- |
| `idempotency-cleanup` | hourly, :00 | deletes expired idempotency keys                                                            |
| `rate-limit-cleanup`  | hourly, :30 | deletes ended rate-limit windows                                                            |
| `auth-cleanup`        | hourly, :45 | deletes sessions, codes and lockouts a day after they ended (platform sessions: Prompt 7)   |
| `late-fees`           | daily 00:30 | each school's late fees from its rule (Prompt 18; see "Fees: concessions, late fees …")     |
| `gateway-reconcile`   | daily 01:15 | each school's online payments against its gateway (Prompt 19; see "Fees: online payment …") |
| `usage-daily`         | daily 23:55 | each school's usage for the day, as the platform (Prompt 31; see "Usage, cost and margin")  |
| `billing-drafts`      | daily 06:30 | invoice drafts for closed months, for the owner's review; issues nothing (Prompt 32)        |

School queues (worked on demand, no schedule; enqueued only through `enqueue()` with an ids-only payload, and created by
the migrate step like the scheduled ones): `import-batch` (Prompt 10: a large import's inspect, dry run or commit),
`absent-alert` (Prompt 15: `{ registerId }`, the parents of a submitted register's absent students; see "Notifications
and web push"), `results-push` (Prompt 26: `{ examId }`, the pushes for a published exam's, or a reissued report
card's, "results are out" bell items), `fee-payment-push` (Prompt 19: `{ notificationIds }`, an online payment's bell
items to the family's devices).

Keep pg-boss's `persistQueueStats` off in the app: its `queue_stats` table is partitioned by day, and the running
instance creates and drops those partitions, which `app_user` can't (no DDL). Turning it on needs that upkeep moved
to the migrate step or an ops job running as `migrator`.

## Time

Server code never calls `new Date()` for business time: it takes a `Clock` (`src/lib/clock.ts`) with `now()`,
`todayIST()` (YYYY-MM-DD in Asia/Kolkata) and `academicYearOf(date)` (April–March, e.g. `2026-27`). Tests use
`fixedClock(...)`, which they can `set` and `advance`.

## Shutdown

On `SIGTERM` (systemd, an instance refresh) or `SIGINT` (`src/server.ts`): stop accepting connections, close idle
keep-alive connections as they appear, let in-flight requests finish (10 s, then their sockets are closed and their
handlers get another 10 s), stop pg-boss gracefully, close the pools, flush Sentry, exit 0. A second signal exits 1 at
once; a shutdown that hangs exits 1 after 45 s. Tested in-process (`src/__tests__/server.test.ts`).

## Tests

`npm test` runs everything. Unit tests (`src/__tests__/*.test.ts`) use an in-memory store and a fixed clock and need
no database. Integration tests (`src/__tests__/integration/`) boot the real wiring against `TEST_DATABASE_URL`, each
file in its own throwaway schemas (`t_<random>` and `t_<random>_jobs`) that it migrates and drops at the end, so they
can run in parallel and leave nothing behind. Start the database first (`npm run db:up`).

Vitest runs two projects (`vitest.config.ts`): `unit` with full parallelism, then `integration`, three files at a
time. The cap is a connection budget: the local Postgres allows 100 connections for every suite on the machine (two
worktrees running `npm test` at once share it), and an integration file uses up to ~15. Run one side with
`npx vitest run --project unit` or `--project integration`.

**The lock table (Prompt 37).** Postgres's lock table is shared by every connection on the server and holds
`max_locks_per_transaction × max_connections` locks: 64 × 100 = 6,400 on a default container. One
`DROP SCHEMA ... CASCADE` of a migrated test schema needs **5,988** (146 tables, 609 indexes, their TOAST tables,
constraints, policies, triggers and types, all held until commit), so two suites tearing down at once, or a teardown
beside any other suite's migration, failed with `out of shared memory` (53200), and so did unrelated queries on the
same server at that moment. Two fixes: `test-db.ts` drops a schema twenty tables a transaction, the most referred-to
last (at most about 1,000 locks a batch, measured), and `docker-compose.yml` and CI raise
`max_locks_per_transaction` to 256 (25,600 slots, about 7 MB of shared memory). The compose setting takes effect
when the container is recreated: `npm run db:down && npm run db:up` (the data volume stays).

Keeping the suite deterministic under load (a 2-vCPU CI runner, or two suites at once):

- Don't assert the order of events that have no happens-before between them (for example, the client reading a
  response vs the server closing its pools): record the event on the side that orders it.
- No fixed sleeps or wall-clock deadlines: wait for an observable state (`pg_stat_activity`, a promise, an event),
  and give scripts under test a zero deadline or poll interval instead of a short real one.
- A test that holds a lock for as long as other work takes must not inherit the migrator's 5 s `lock_timeout`.
- Close every pool you open (`drop()`, `runtime.close()`, `pool.end()` in `finally`/`afterAll`), and keep new pools
  small: they count against the shared connection budget.
- A time budget (the ReDoS guards) measures with `fastestMs` from `src/__tests__/timing.ts`: the fastest of a few
  runs, since being descheduled only ever adds time.

## The app's API client

`src/lib/api.ts` (in the app) is the typed client the screens will use from Prompt 9: `api.get/post/put/patch/delete`,
`credentials: 'include'`, base `/api`, an automatic `Idempotency-Key` on writes (pass `{ idempotencyKey }` to retry
the same write), and `ApiError` with `code`, `status`, `details`, `requestId`, `retryAfterSeconds` and the `idempotencyKey` the failed
write used (pass it back to retry the same write). A cancelled or timed-out request is an `ApiError` with code
`aborted` or `timeout`, keeping the key, since the write may have reached the server.
