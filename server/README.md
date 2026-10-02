# School OS server

The API, jobs, migrations and seeds for School OS (Node 22, TypeScript, Hono). Prompt 3 built the skeleton every
module uses: config, logging, errors, validation, rate limiting, idempotency, the database layer, migrations, jobs,
the clock, Sentry and the health endpoints. There are no product endpoints yet.

All commands run from the repo root. There is one `package-lock.json`, at the root; `server/` is an npm workspace.

## First time

```sh
npm ci
cp .env.example .env   # local defaults; edit if port 5432 or the credentials clash with something on your machine
npm run db:up          # Postgres 16 in Docker
npm run db:migrate     # create the tables in the dev database
npm run server:dev     # http://localhost:3000/api/health
```

The server reads `.env` in `server:dev`, `start` and `db:migrate` (Node's `--env-file-if-exists`; there is no
dotenv). Vitest does not read it: the integration tests use `TEST_DATABASE_URL` from the environment, or the local
default `postgres://school_os:school_os_dev@localhost:5432/school_os_test`.

## Commands

```sh
npm run server:dev       # src/index.ts with tsx, restarting on changes
npm run server:build     # bundle into server/dist/ with esbuild (server/scripts/build.mjs)
npm run db:migrate       # apply pending migrations to DATABASE_URL
npm run db:migrate:test  # the same against TEST_DATABASE_URL
npm test                 # Vitest: unit tests, and integration tests against the Docker test database
npx tsc -p server        # type-check the server (and shared/)
```

`server:build` writes two bundles. Dependencies stay external (they ship in the release's `node_modules`):

| File              | Runs as                                   | What                                        |
| ----------------- | ----------------------------------------- | ------------------------------------------- |
| `dist/index.js`   | `node --enable-source-maps dist/index.js` | the API (systemd on each instance)          |
| `dist/migrate.js` | `node dist/migrate.js`                    | the migration runner, with the SQL embedded |

## Environment variables

Validated with zod at startup (`src/config.ts`); a missing or bad value stops the server with a message naming each
problem (never the values). Empty values count as unset.

| Variable             | Default       | Meaning                                                                                                                                                        |
| -------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`       | required      | `postgres://` connection string                                                                                                                                |
| `NODE_ENV`           | `development` | `development`, `test` or `production`                                                                                                                          |
| `PORT`               | `3000`        | HTTP port                                                                                                                                                      |
| `LOG_LEVEL`          | `info`        | `fatal` `error` `warn` `info` `debug` `trace` `silent`                                                                                                         |
| `RELEASE_SHA`        | `dev`         | the git sha of the build; the servers get it from the release (`/etc/school-os/env`)                                                                           |
| `SENTRY_DSN`         | unset         | Sentry is off unless this is set                                                                                                                               |
| `APP_ORIGINS`        | none          | comma-separated origins allowed by CORS with cookies (the Vite dev server locally; in production the app and API share an origin)                              |
| `TRUSTED_PROXY_HOPS` | `0`           | proxies that append to `X-Forwarded-For`: `0` locally, **`2` on AWS** (CloudFront, then the load balancer). Used for per-IP rate limits and idempotency scopes |
| `TEST_DATABASE_URL`  | local test db | integration tests and `db:migrate:test` only                                                                                                                   |

## Endpoints

| Endpoint                | What                                                                                                                                                                                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`       | **Liveness**, polled by the load balancer. Depends on nothing but the process. `200 {"status":"ok","release":"<RELEASE_SHA>","uptime":<seconds>}`                                                                                                                   |
| `GET /api/health/ready` | **Readiness.** `200` when the database answers, every migration in this build is applied (and none was edited) and the job queue runs; otherwise `503` with `checks: { database, migrations, jobs }` (`ok`, `fail`, `pending` or `unknown`) and `pendingMigrations` |
| `GET /api/version`      | `{ release, node, startedAt }`                                                                                                                                                                                                                                      |
| `/api/v1/*`             | the school API (Prompt 4 onwards); empty for now                                                                                                                                                                                                                    |
| `/api/platform/*`       | the platform console API (Prompt 7 onwards); empty for now                                                                                                                                                                                                          |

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
   later `schoolId` and `userId`. Health checks log at `debug`.
3. **Security headers**: HSTS, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `nosniff`,
   `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cache-Control: no-store`.
4. **CORS** for `APP_ORIGINS` only, with credentials.
5. **Body limit**: 1 MB, else `413 payload_too_large`.

Per route, opt in to:

```ts
router.post(
  '/payments',
  rateLimit({ name: 'payments', limit: 30, windowSeconds: 60, by: 'user' }),
  idempotent(),
  validate('json', paymentSchema),
  async (c) => {
    const input = c.req.valid('json') // typed
    const result = await withTransaction(c.var.deps.db, async (tx) => {
      /* one transaction */
    })
    return c.json(result, 201)
  },
)
```

- **Errors** are `{ "error": { "code", "message", "details"? } }` with a stable `code` (`src/lib/errors.ts`): throw
  `new AppError('not_found', '...')`. Unexpected errors become `500 internal_error` with a generic message; the stack
  is logged and sent to Sentry, never to the client.
- **Validation** (`validate(target, zodSchema)`): `400 validation_failed` with `details: [{ path, message, code }]`;
  rejected values are never echoed. Malformed JSON is `400 bad_request`.
- **Rate limits** (`rateLimit(...)`): fixed windows counted in Postgres (`rate_limit_counters`, keys hashed), per IP
  or per signed-in user, `429 rate_limited` with `Retry-After`. If the counter table can't be reached the request is
  allowed (logged).
- **Idempotency** (`idempotent()`): writes need an `Idempotency-Key` header (a UUID). Stored in `idempotency_keys`
  for 24 hours, scoped to the user (or the IP before sign-in):
  - same key, same request: the stored response is returned with `Idempotent-Replayed: true`, nothing runs again;
  - same key, different method, path, query or body: `422 idempotency_key_reused`;
  - same key while the first is still running: `409 idempotency_in_progress` (with `Retry-After: 1`);
  - only successful (2xx/3xx) responses are stored; a failure releases the key so the client can retry with it.

  Each claim carries its own `claim_id`, so a request can only complete or release its own claim. A claim with no
  response after 2 minutes is treated as abandoned (a crashed server) and a retry may take it over; queries time out
  after 30 s (`statement_timeout`), well inside that. Only the response body and `Content-Type` are replayed (not
  other headers), and stored bodies (which can hold personal data) are deleted by the hourly `idempotency-cleanup`
  job once they expire. The IP scope is stored hashed.

  Known gap until writes exist (Prompt 4): the response is stored after the handler's transaction commits, in a
  separate statement. If that store fails, the claim stays in progress and a retry after 2 minutes would run the
  write again. The fix is to store the response inside the handler's own transaction.

## Logging and personal data

Logs are JSON lines (pino) on stdout, which systemd sends to the journal and on to CloudWatch. Every line goes through
`src/lib/redact.ts`: fields named like personal data (`phone`, `mobile`, `email`, `name`, `guardianName`,
`first_name`, `address`, `password`, `otp`, `token`, `cookie`, `authorization`, ...) are replaced with `[redacted]`,
and any other text has Indian mobile numbers (`+91 98765 43210`, `09876543210`, ...) and email addresses masked.

Sentry (`src/lib/sentry.ts`) is on only when `SENTRY_DSN` is set. It collects no bodies, cookies, query strings or
user details, keeps only the `User-Agent` and `X-Request-Id` headers and the user's id, and runs the same masking
over the rest of the event (`beforeSend`).

## Database

- **Drizzle ORM** on a **node-postgres** pool (pure JavaScript; no native build on arm64). Table definitions are in
  `src/db/schema.ts`; they describe tables the SQL migrations create.
- **Transactions:** `withTransaction(db, async (tx) => ...)` commits when the callback resolves, rolls back when it
  throws.
- **Migrations** are SQL files in `server/db/migrations/`, named `NNNN_name.sql`, **forward-only** and compatible
  with the previous release (expand, migrate, contract later). The runner (`src/db/migrator.ts`) takes an advisory
  lock, applies each pending file in its own transaction and records it in `schema_migrations` with a checksum. It
  refuses to run if an applied file was edited: never edit a merged migration, add a new one. Migration numbers are
  assigned by the main session at merge.
- **0001_infrastructure** creates `idempotency_keys` and `rate_limit_counters` only. School tables arrive in Prompt 4.
- **pg-boss** creates and migrates its own schema, `pgboss`, when the server starts.
- **Ids are UUID v7** (`src/lib/uuid.ts`), generated in the app: they sort by creation time, so inserts land at the
  end of the primary-key index instead of on random pages; Postgres 16 has no `uuidv7()` (it arrives in 18); and the
  app knows a row's id before writing it, which offline queues and idempotent retries need.

## Jobs

pg-boss runs inside the API process on both servers and makes sure each scheduled run happens once across them
(`src/jobs/index.ts`). Queues retry 5 times with exponential backoff (30 s up to 1 h), and finished jobs, failed ones
included, stay in `pgboss.job` for 30 days for inspection. Recurring jobs, scheduled in IST:

| Job                   | When        | What                             |
| --------------------- | ----------- | -------------------------------- |
| `idempotency-cleanup` | hourly, :00 | deletes expired idempotency keys |
| `rate-limit-cleanup`  | hourly, :30 | deletes ended rate-limit windows |

## Time

Server code never calls `new Date()` for business time: it takes a `Clock` (`src/lib/clock.ts`) with `now()`,
`todayIST()` (YYYY-MM-DD in Asia/Kolkata) and `academicYearOf(date)` (April–March, e.g. `2026-27`). Tests use
`fixedClock(...)`, which they can `set` and `advance`.

## Shutdown

On `SIGTERM` (systemd, an instance refresh) or `SIGINT`: stop accepting connections, let in-flight requests finish
(10 s, then they are closed), stop pg-boss gracefully, close the pool, flush Sentry, exit 0. A second signal exits
at once.

## Tests

`npm test` runs everything. Unit tests (`src/__tests__/*.test.ts`) use an in-memory store and a fixed clock and need
no database. Integration tests (`src/__tests__/integration/`) boot the real wiring against `TEST_DATABASE_URL`, each
file in its own throwaway schemas (`t_<random>` and `t_<random>_jobs`) that it migrates and drops at the end, so they
can run in parallel and leave nothing behind. Start the database first (`npm run db:up`).

## The app's API client

`src/lib/api.ts` (in the app) is the typed client the screens will use from Prompt 9: `api.get/post/put/patch/delete`,
`credentials: 'include'`, base `/api`, an automatic `Idempotency-Key` on writes (pass `{ idempotencyKey }` to retry
the same write), and `ApiError` with `code`, `status`, `details`, `requestId` and `retryAfterSeconds`.
