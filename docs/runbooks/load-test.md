# Load test: the 8 am peak

PRD: **300 registers submitted within 15 minutes with 3,000 users online; 95% of page loads under 2 s on a 4G phone;
99.9% available 7:30 am to 4:30 pm.** CLAUDE.md: a k6 load test of the 8 am attendance peak before any school goes
live. This page is how to run it (locally and, with the owner's OK, on staging), what was measured in Prompt 37, and
what it does and does not prove.

## The scenarios (`scripts/load/`)

| Script | What it does |
| --- | --- |
| `morning-peak.js` | The peak: in `WINDOW` seconds (default 900, the real 15 minutes), each of the 300 class teachers opens Teacher Today, opens her morning register, takes the roll (about a minute) and submits it with an Idempotency-Key, retrying with the same key on 503/429/a dropped connection (one in ten sends it twice, as a phone coming back online does: it must not make a second register); the 300 other teachers open Teacher Today; the 2,370 parents open the app twice (Home with the child's attendance this month, then for some the fees screen or the timetable); the 30 office people refresh the dashboard, the attendance overview and the year select (`GET /academic-years`, and the dashboard read with `X-Academic-Year`). |
| `read-mix.js` | The same reads, no writes, at stepped rates (`RATES`, visits a second) to find where the API stops keeping up. Re-runnable without resetting anything. |
| `signin-burst.js` | Staff signing in at the start of the day (staff sessions last 12 hours): the sign-in page, the password, `/me`, at `RATE` a second; `SHARED_IP=1` puts each school's staff behind one address (a staff-room router). |

Each person has their own session (a real row in `sessions`), their school's address (`X-Forwarded-Host:
loadtest-NN.load.test` locally, `https://loadtest-NN.staging.zocampus.in` on staging), their own network address (as
the load balancer reports it), and the CSRF cookie and header the app uses. Loads that fail with a 5xx are retried
once, as the app does (`src/data/queryClient.ts`). Think times are a person's: a few seconds between screens.

**Assumptions** (from docs/PRD.md and the mock school): 10 schools; each with 30 sections of 40 students (1,200; the
demo school has about 1,250), 60 teachers of whom 30 are class teachers, and 63 staff and 237 parents signed in, so
300 people a school and 3,000 in all; one morning register per section (300); 6 periods a day; 20 days of register
history; fee structures with three instalments and the first paid by 3 in 5. Parents' visits are spread evenly over
the window; in reality they bunch around the bell, which is why the local runs also squeeze the window to 5 minutes
(three times the rate).

**Thresholds** (`scripts/load/lib/report.js`): every one of the 300 registers in and nobody giving up; failed requests
under 0.1% (the 99.9%); API time p95 under 500 ms and p99 under 1.5 s for reads, p95 under 1 s and p99 under 2 s for
a register submission. The API's share of a 2-second page load on 4G (three to five calls, 100 to 300 ms of network
each) is an assumption: the PRD gives the page, not the API.

## Run it locally

Everything runs in Docker beside the local database (the API in containers limited like a t4g.small, k6 in the
official image), against a **production build** and a database copy sized like a db.t4g.small. **[tested]**

```sh
# 1. A load database (its name must end in _load), migrated, with the synthetic schools (about 8 minutes):
docker exec zocampus-db-1 psql -U school_os -d postgres -c 'CREATE DATABASE school_os_load'
export DATABASE_URL=postgres://app_user:<pw>@localhost:5432/school_os_load \
       PLATFORM_DATABASE_URL=postgres://platform_app:<pw>@localhost:5432/school_os_load \
       MIGRATION_DATABASE_URL=postgres://school_os:<pw>@localhost:5432/school_os_load
npm run db:migrate
npm run load:seed -- seed --manifest /somewhere/outside/the/repo/manifest.json
# 2. A copy of it in its own container, 2 CPUs and 2 GiB (the restore drill keeps it running for the test):
npm run server:build
OUT_DIR=/tmp/loaddb RESTORED_DB=school_os_load PUBLISH_PORT=55437 bash scripts/ops/restore-drill-local.sh school_os_load --keep
# 3. The peak, two API servers, the morning squeezed into 5 minutes (keep heavy runs to about 5 minutes):
set -a; . /tmp/loaddb/connection.env; set +a
MANIFEST=/somewhere/outside/the/repo/manifest.json WINDOW=300 THINK_SCALE=0.33 bash scripts/load/run-local.sh morning-peak
# Run it again for the same day: delete today's registers first (synthetic schools only):
DATABASE_URL="$LOAD_DATABASE_URL" PLATFORM_DATABASE_URL="$LOAD_PLATFORM_DATABASE_URL" npm run load:seed -- reset-registers
# Afterwards: docker rm -f <the drill container named in connection.env>
```

`load:seed` refuses any database that is not on this machine and named `..._load`, and any school at a
`loadtest-NN` address that is not flagged synthetic; `run-local.sh` refuses the same; the k6 scripts refuse any
address but this machine's (or staging's, below), and ask the API who each school is before sending load.

## Results (Prompt 37, 18 October 2026, one laptop)

A shared development laptop (12 cores, 16 GB, Windows with Docker Desktop) on which other agents were running their
test suites at the same time. Every number below is from this machine and moves by a factor of two between identical
runs; the stalls in the worst runs (seconds when even the job workers could not get a connection) were the machine,
not the code.

| Run | Rate | Requests/s | p50 / p95 / p99 (ms) | Failed | Registers | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| API on Windows, database through Docker's port forwarding, 1 server, a 40 s burst | 20x | 53 | 2,580 / 41,529 / 46,252 | 9.8% | 295 | a query cost 13 ms to cross Docker Desktop (0.17 ms inside): the harness moved into Docker |
| 1 server in Docker, a 40 s burst | 20x | 129 | 3,142 / 6,490 / 8,890 | 44% | 146 | one server saturated: 503 + Retry-After and the retries worked as designed |
| 2 servers, the shared development database | 3x | 91 | 28 / 646 / 1,864 | 0.31% | 296 | "out of shared memory" from other suites' teardowns failed some of our queries |
| 2 servers, own database (2 CPU, 2 GiB), before the session-touch fix | 3x | 92 | 11 / 172 / 1,484 | 0.25% | 298 | |
| same, after the fix (two runs) | 3x | 92 | 10 / 268 / 1,859 and 11 / 128 / 781 | 0.15%, 0.06% | **300**, **300** | |
| same, after, merged with main (the real rate) | 1x | 32 | **10 / 51 / 675** | 0.09% | 299 | 28 503s, all in two 3 s stalls; the one teacher who got one on opening her register stopped (the k6 flow did not retry reads then; it does now, as the app does) |

Register submissions (`POST /attendance/registers`): p50 about 46 ms throughout; p95 0.9 to 2.3 s, driven by the same
stalls (a submission is the one request that waits for two disk flushes: its idempotency claim and its transaction).

**What this shows:** at the real rate, the API on two t4g.small-sized containers and a 2-CPU database serves the
morning with medians around 10 ms and p95 around 50 ms; no register was ever made twice (33 duplicate sends made no
second register); and the failures that remain come back as "try again" (503 with Retry-After). **Not every threshold
was met:** the real-rate run got 299 of 300 registers (the one teacher whose register page got a 503 stopped, because
the k6 flow did not then retry reads as the app does; it does now, not yet re-run), and register submissions' p95
(0.9 to 2.3 s across the runs) is over the 1 s budget; both come from this shared machine's multi-second stalls, but
that is an explanation, not a pass. **What it does not show:** what the AWS stack carries. The database here is not a db.t4g.small
(it has a laptop's disk, not gp3; burstable CPU credits are not modelled), the network is not CloudFront and an ALB,
and the k6 client shares the machine. That needs the staging run below.

## Bottlenecks found and fixed

| Found | Evidence | Fix | Before / after |
| --- | --- | --- | --- |
| A full connection pool, or a database that can't be reached, answered **500 "Something went wrong"** | every failure of the burst runs was `timeout exceeded when trying to connect` (pg-pool's 2 s wait) | `server/src/lib/errors.ts`: such errors (pool timeout, connection refused/reset/terminated, Postgres 08xxx, 53200, 53300, 57P01-3) answer **503 `service_unavailable` with `Retry-After: 2`**, logged as `database unavailable` | integration test `api.test.ts` "a full connection pool": 10 connections held, the request gets 503 + Retry-After, the retry with the same key writes once; unit tests in `errors.test.ts` |
| The session touch (`last_seen_at`, at most once a minute a session) was **most of the database's active time**, each waiting for its WAL flush | 53 of 70 samples of active statements in a steady read mix: `UPDATE sessions ... LWLock:WALWrite / IO:WALSync` | `server/src/auth/sessions.ts`: the touch commits without waiting for the flush (`synchronous_commit` off for that transaction only; a crash loses at most the last fraction of a second of touches, i.e. an idle expiry slides a minute less) | 20 concurrent touches on the 2-CPU database: **251 and 325 → 904 and 849 a second**, latency 80 and 61 → 22 and 24 ms (pgbench, two runs each). Read mix at 30 visits/s (126 requests/s), two builds differing only in this change, alternated: active statements waiting on the WAL **15 of 43 sampled → 0 of 31**; latency the same within this machine's noise (p95 62 and 13 ms before, 13 and 67 ms after). |
| Postgres' shared **lock table filled up** ("out of shared memory", 53200), failing unrelated queries | one test schema's teardown took 5,988 of the server's 6,400 lock slots | `test-db.ts` drops schemas in batches; compose and CI raise `max_locks_per_transaction` to 256 (`server/README.md`, "Tests") | the teardown's largest transaction: 5,988 → about 1,000 locks (20 tables a batch; 500 with 10) |

Looked for and not found: missing indexes (no sequential scans over large tables in a per-endpoint probe; the slow
statements sampled were waiting on the disk or the client, not on their plans) and N+1 queries in the read paths the
morning uses (per-request transaction counts were flat in the number of students).

## Sign-in burst

`signin-burst.js`, two servers, the 630 synthetic staff with real passwords (scrypt, as in production):

| Run | Sign-ins | p50 / p95 / p99 of the sign-in (ms) | Refused | Result |
| --- | --- | --- | --- | --- |
| one address a person, 4 a second for 150 s (all 630 staff in under 3 minutes) | 637 | 196 / 211 / 224 | 0 | all thresholds passed |
| **one address a school** (a staff-room router), 2 a second for 60 s | 76 of 142 | 194 / 209 / 213 | **66 (429)** | the staff were taken in order, so three schools were reached (63, 63 and 16 people): the first 30 at each address got in (30 + 30 + 16), every later one was refused for the rest of the 15 minutes |

The password check costs about 0.2 s of a CPU core and two servers kept up with 4 a second easily. **The finding was
the limit:** password checks were limited to 30 per network address per 15 minutes, successes included, so a school
whose 60-odd staff reach us through one office router and sign in between 7:45 and 8:00 locked out everyone after the
30th. **Fixed (owner decision, 9 Dec 2026): the limit is per person.** Failed passwords are counted per sign-in name
and per account (10 in 15 minutes lock that account for 15 minutes, `PASSWORD_MAX_FAILURES` in
`server/src/auth/lockout.ts`), and a sign-in name nobody has counts the same way. The network address is only a
backstop against spraying many names: 300 **failed** staff password (or authenticator) checks per address per 15
minutes (`passwordFailPerIp15m` in `server/src/auth/limits.ts`). A successful sign-in hands its count back (the first
3 per account per window), so a staff room's sign-ins don't count toward it. Every check, successes included, also
counts toward 1,000 per address per 15 minutes (`passwordChecksPerIp15m`), which bounds the password-hashing work one
address can cause. `auth-signin-limit.test.ts` signs in 60 staff from one address (with a typo each) and checks the
per-person lock, the hand-back, both per-address limits and a parallel burst. Parent code checks keep their 30 per
address; the platform console keeps 5 failures and 30 checks per address. The second run above
has not been repeated against the new limits.

## A staging run (a decision for the owner)

Needs, before anyone runs it:

1. **The owner's go-ahead**, outside the blackout and with nobody else using staging.
2. **The sizes to test.** Staging runs 1 x t4g.small and a db.t4g.micro; production is 2 x t4g.small and a
   db.t4g.small. To test production's shape, staging must be resized for the day (`instance_type` stays,
   `asg_office_hours_capacity` 2, `db_instance_class = "db.t4g.small"` in `infra/envs/staging/terraform.tfvars`, then
   apply; and back after). That is an infrastructure change with a cost (a few hundred rupees for the day): the owner
   decides. Or test production itself before its first school.
3. **Synthetic schools that are removed afterwards.** `staging-load.sh` loads them without fee records (a fee record
   can never be deleted from a school in setup) and its `cleanup` deletes every row of them, each school as itself
   through row-level security, ends their sessions and disables their accounts. What stays: 10 empty "LOADTEST School
   NN" rows and their audit log (the platform's role can't delete a school row), visible in the platform console. Say
   if that is acceptable, or whether you would rather run against a temporary copy of staging (the restore drill's
   instance) or production before its first school.

The procedure **[not run]** (the script prints its plan and does nothing without `--confirm` and
`LOAD_TEST_CONFIRM=staging`; it can only name staging):

```sh
bash scripts/load/staging-load.sh plan
LOAD_TEST_CONFIRM=staging MANIFEST_OUT=/outside/the/repo/staging-manifest.json \
  bash scripts/load/staging-load.sh seed --confirm
LOAD_TEST_CONFIRM=staging MANIFEST=/outside/the/repo/staging-manifest.json K6_BIN=k6 \
  bash scripts/load/staging-load.sh run --confirm          # WINDOW=900: the real 15 minutes
LOAD_TEST_CONFIRM=staging bash scripts/load/staging-load.sh cleanup --confirm
LOAD_TEST_CONFIRM=staging bash scripts/load/staging-load.sh status --confirm   # "No synthetic schools" is not shown: they stay, empty
```

Watch during the run: the RDS console's CPU, connections and Performance Insights; the ALB's 5xx and target response
time; the `database unavailable` lines in `/school-os/staging/app`. Then file the k6 report in `docs/runbooks/drill-log.md`.

## Recommendations (each needs the owner's OK; nothing in infra/ was changed)

- **Instance sizes:** keep 2 x t4g.small and a db.t4g.small for the 10 launch schools, **subject to the staging run**.
  Evidence: at the real rate the API used about a third of a CPU per server here and the 2-CPU database stayed
  responsive; the burst runs show one server alone saturates at about 130 requests a second, three times the peak.
- **Pool size:** keep 10 a server. A bigger pool would not have helped the stalls (the database was the one waiting),
  and 2 servers x 18 connections stay far below a db.t4g.small's ~225.
- **An alarm on 503s:** the 5xx alarm already counts them, but a CloudWatch metric filter on `database unavailable`
  in `/school-os/<env>/app` with its own alarm would say why at once (a Terraform change in
  `infra/modules/observability`).
- **Multi-AZ** for the database before the schools grow beyond the launch ten ([Database down](database-down.md)).
