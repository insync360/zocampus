# Deploying School OS

How code gets from a pull request to staging and production: the GitHub Actions workflows, the release artifacts the
servers boot from, the GitHub environments they need, promotion, rollback and the blackout rule.

AWS account `405804178358`, region `ap-south-1` (Mumbai). Two environments: `staging` and `production`. The account id
never appears in the workflows: every AWS value comes from GitHub environment variables.

## The pipeline

| Workflow | Trigger | What it does |
| --- | --- | --- |
| `ci.yml` (CI) | every pull request; called by `deploy-staging.yml` on every push to `main` | `npm ci`, typecheck, lint, format check, `npm test` with a Postgres 16 service container (`DATABASE_URL`, `TEST_DATABASE_URL`), `npm run build`, `npm run server:build`. A Terraform job runs `terraform fmt -check -recursive infra`, `terraform validate` in `infra/bootstrap`, `infra/envs/staging` and `infra/envs/production` (each skipped if missing), and `terraform test` in modules that have tests. A new push to the same pull request cancels the older run. |
| `deploy-staging.yml` (Deploy staging) | push to `main` (and manual re-run from `main`) | Runs CI first, then deploys that exact commit to `staging`. |
| `promote-production.yml` (Promote to production) | manual only, from `main` | Blackout check, then deploys a commit (or rolls back) to `production` after the environment's reviewers approve. |
| `deploy.yml` (Deploy) | called by the two above, never directly | The shared build-and-roll-out steps below. |

**Why staging calls CI instead of using `workflow_run`.** `deploy-staging.yml` calls `ci.yml` as its first job and
deploys only when it passes, so the commit that reaches staging is the one that passed CI, in one run with one status
on the commit, and `main` is tested once per push. A `workflow_run` trigger would always run the default branch's copy
of the deploy workflow, would have to carry the tested commit through by hand, and would need filtering so that CI runs
from pull requests (forks included) never deploy.

### Deploy steps (`deploy.yml`)

1. **Build** (no AWS access, on an arm64 runner like the t4g servers): check out the commit, `npm ci`,
   `npm run build`, `npm run server:build`, then package `server-<sha>.tgz` (`scripts/deploy/package-server.sh`) and
   `app-<sha>.tgz` (the `dist/` folder). They pass to the deploy job as a workflow artifact.
2. **Deploy** (in the GitHub environment, so production waits for approval here):
   1. Check the environment's variables are set; for production, run the blackout check again (approval can take a while).
   2. Assume the environment's deploy role with GitHub OIDC (`aws-actions/configure-aws-credentials`).
   3. Store both archives in the deploy bucket (`server/server-<sha>.tgz`, `app/app-<sha>.tgz`). A rollback fetches
      them from there instead of building.
   4. **Migrate**: a marked no-op until Prompts 3 and 4 (see "Migrations" below).
   5. Upload the React build's content-hashed files under `assets/` to the app bucket
      (`Cache-Control: public, max-age=31536000, immutable`). Nothing references them yet, so users still get the
      old app.
   6. Write the sha to `server/current` and append a line to `server/history`.
   7. Start an Auto Scaling **instance refresh** (`MinHealthyPercentage` 0 on staging, which has one instance; 50 on
      production, so one of the two instances is replaced at a time) and wait for it, with one 40-minute deadline
      (a refresh still running then is cancelled, so nothing keeps replacing instances after the job gives up). If
      the group has no instances (staging is scaled to zero outside 09:00–21:00 IST) there is nothing to refresh,
      and the next scale-out boots the new build anyway.
   8. **Switch the app**: upload every unhashed file (`sw.js`, the manifest, icons) and `index.html` last, all with
      `no-cache`. This happens only after the servers rolled, so users never get a new app talking to the old API,
      and a failed rollout leaves the old app live.
   9. Invalidate `/index.html` and `/` in CloudFront and wait for it.
   10. Delete app-bucket files that neither this build nor the previous one has. Keeping the previous build's files
       lets a tab that loaded it a moment ago still lazy-load its chunks; they go at the next deploy.
   11. Keep the last 10 releases in the deploy bucket (see below) and delete older archives.
   12. **Smoke test** through CloudFront with retries: `https://<domain>/` must return the app's `index.html`, and
       `https://<domain>/api/health` must return 2xx (skipped when no instance was running, or when the environment
       sets `SKIP_API_SMOKE=true`).
   13. Write the sha to `server/verified` (not when the group was empty: no server ran the build).

   **When the instance refresh fails** (new build deploys only): `server/current` is put back on the sha that was
   running, so instances the group launches later boot it, and the app is not switched. Instances replaced before the
   failure may still run the new build: run a rollback with that sha (the warning in the run names it). When the
   smoke test fails after a successful refresh, nothing is undone automatically; decide, then roll back.

Every third-party action is pinned to a full commit sha with its version in a comment. Workflows default to
`permissions: contents: read`; only the jobs that talk to AWS add `id-token: write`.

## The release artifact contract (for the servers' user data)

Everything lives in the environment's **deploy bucket** (Terraform output `deploy_bucket`):

| Key | Contents |
| --- | --- |
| `server/server-<sha>.tgz` | The API build for commit `<sha>` (40-character lowercase git sha). |
| `server/current` | One line: the sha the servers must run. Written before every instance refresh. |
| `server/verified` | One line: the last sha whose deploy passed the smoke test. Promotion reads staging's. |
| `server/history` | One line per deploy, newest last, tab-separated: UTC time, sha, `deploy`/`rollback`/`revert`, GitHub actor, run URL. |
| `app/app-<sha>.tgz` | The React build for `<sha>` (the `dist/` folder), kept so a rollback can restore the app without rebuilding. |

**`server-<sha>.tgz` is a flat archive:**

```
package.json      # server/package.json ("type": "module")
dist/index.js     # esbuild bundle of server/src (npm run server:build)
dist/index.js.map
node_modules/     # production dependencies of the server workspace only (npm ci --omit=dev), built on linux/arm64
REVISION          # the sha
```

**What an instance does at boot** (lane A's user data or a systemd unit run on start):

```sh
set -euo pipefail
SHA="$(aws s3 cp "s3://${DEPLOY_BUCKET}/server/current" - | tr -d '[:space:]')"
mkdir -p "/opt/school-os/releases/${SHA}"
aws s3 cp "s3://${DEPLOY_BUCKET}/server/server-${SHA}.tgz" - | tar -xz -C "/opt/school-os/releases/${SHA}"
ln -sfn "/opt/school-os/releases/${SHA}" /opt/school-os/current
# systemd unit: WorkingDirectory=/opt/school-os/current
#               ExecStart=/usr/bin/node --enable-source-maps dist/index.js
#               EnvironmentFile=/etc/school-os/env   (written from Parameter Store at boot: NODE_ENV, PORT, DATABASE_URL, ...)
#               Restart=always, User=a non-root service user
systemctl restart school-os
```

Requirements on the instances: Node.js 22 (Amazon Linux 2023 arm64: `dnf install nodejs22`), an instance profile that
can `s3:GetObject` on `server/*` in the deploy bucket, and the app listening on the port the load balancer's target
group and health check use. The health check path should be `/api/health` once Prompt 3 adds it.

Instances read `server/current` **only at boot**. A deploy changes it and then replaces every instance with an
instance refresh; nothing on a running instance polls it.

**Retention:** after each deploy the workflow keeps the archives of the 10 most recent distinct shas in
`server/history` plus the current one, and deletes the rest. `server/history` keeps its last 500 lines.

## Configuring GitHub (one-off, by the repository owner)

Settings → Environments → **New environment**, twice.

### `staging`

- **Deployment branches and tags:** "Selected branches and tags" → `main`.
- **Required reviewers:** none (every merge to `main` deploys automatically).
- **Environment variables** (values come from `terraform output` in `infra/envs/staging`):

| Variable | Value |
| --- | --- |
| `AWS_DEPLOY_ROLE_ARN` | the staging deploy role from `infra/modules/github-oidc` (output `role_arns["staging"]`) |
| `APP_BUCKET` | `app_bucket` |
| `DEPLOY_BUCKET` | `deploy_bucket` |
| `ASG_NAME` | `asg_name` |
| `CLOUDFRONT_DISTRIBUTION_ID` | `cloudfront_distribution_id` |
| `CLOUDFRONT_DOMAIN` | `cloudfront_domain` (host name only, e.g. `d123.cloudfront.net` or the staging domain) |
| `AWS_REGION` | optional, defaults to `ap-south-1` |
| `SKIP_API_SMOKE` | optional; `true` skips the `/api/health` smoke check. Needed until Prompt 3 gives the server an HTTP health endpoint. |

### `production`

- **Deployment branches and tags:** `main` only.
- **Required reviewers:** the owner. Tick "Prevent self-review" only if someone else can approve; with a single owner,
  leave it off so the owner can approve their own promotion.
- **Environment variables:** the same names, with the values from `infra/envs/production`.

No secrets are needed: AWS access is through OIDC, and each role trusts only its own environment
(`repo:insync360/zocampus:environment:<name>`), so the variables are not sensitive. Branch protection on `main` should
require the CI checks ("Typecheck, lint, test, build" and "Terraform fmt and validate") before merging.

## Promoting to production

Actions → **Promote to production** → Run workflow (branch `main`):

- **sha:** leave empty to promote staging's last verified build (the staging deploy bucket's `server/verified`,
  written only after a staging deploy passes its smoke test, so a build that failed or is mid-rollout on staging is
  never picked up), or give a full sha that is on `main`.
- Run. The blackout check runs first; then the owner approves the `production` deployment; the deploy job checks the
  blackout again, rebuilds that commit, and rolls it out one instance at a time (`MinHealthyPercentage` 50), then
  runs the smoke test.

The commit is rebuilt from source for production (same lockfile, same arm64 runner), so the production role never
needs access to staging's buckets. Reading staging's `server/verified` uses the staging role in a short job, which
shows up as a staging deployment in the GitHub UI.

## Rolling back

Actions → **Promote to production** → Run workflow with **rollback** ticked:

- **sha empty:** redeploys the release before the current one. `server/history` is replayed as a stack: a deploy
  pushes its sha, and a rollback or revert to an older sha drops everything above it. So running rollback again
  keeps going back, and never returns to a release that was rolled back or reverted away from. If there is nothing
  below the current release, the run fails and asks for a sha.
- **sha given:** redeploys that stored release (any of the last 10).

A rollback rebuilds nothing and runs no migrations: it restores the stored app archive to the app bucket, points
`server/current` at the old sha, and refreshes the instances. Because migrations are expand-only, the previous build
still runs against the current schema. The app switches back only after the servers have. The blackout check applies to rollbacks too; in an emergency give an override
reason.

## The blackout rule

`scripts/deploy/blackout-check.mjs` (no dependencies) refuses a production deploy or rollback when, in IST
(Asia/Kolkata):

- it is **07:30 to 09:59 on a school day (Monday to Saturday)**, when schools take attendance and the office opens; or
- the IST date is listed in **`infra/blackout-dates.txt`**: one `YYYY-MM-DD` per line, `#` comments allowed. Add fee due
  dates, results days and exam days for every live school. A malformed line makes the check fail (it never silently
  allows a deploy).

Staging deploys are never blocked. The dates file is read from `main` at the time of the run, not from the commit
being deployed.

**Emergency override:** fill in **override_blackout** with a reason when running the workflow. The check then passes,
logs a warning with the reason and who ran it, and the deploy still needs the production reviewers' approval.

Local use and testing:

```sh
node scripts/deploy/blackout-check.mjs                                   # now
node scripts/deploy/blackout-check.mjs --now 2026-10-05T08:00:00+05:30   # exit 1: Monday 08:00 IST
node scripts/deploy/blackout-check.mjs --override "payment outage fix"   # exit 0 with a warning
```

Exit codes: 0 allowed, 1 blackout, 2 bad input. Tests: `scripts/deploy/__tests__/blackout-check.test.ts` (run by
`npm test`).

## Migrations (Prompts 3 and 4)

The deploy job has a marked **Migrate** step, a no-op for now, placed before any server switches to the new build. When
migrations arrive:

- they must be expand-only for the release being deployed (expand, migrate, then contract in a later release), so the
  build still running, and any rollback target, keep working;
- the database is in private subnets and the runner cannot reach it, so the step must run them inside the VPC (for
  example SSM Run Command on one app instance, or a one-off task), and its IAM permissions are added to
  `infra/modules/github-oidc` in the same change;
- rollbacks never run migrations backwards.

## Time limits

The instance refresh script has one 40-minute deadline (it cancels a refresh still running then), the deploy job's
timeout is 75 minutes, and the OIDC session is 2 hours (`role-duration-seconds: 7200`, so the roles need
`max_session_duration` of at least 7200, the module default). The blackout check runs when the deploy job starts; a
production rollout started just before 07:30 can run into the window, so start promotions well clear of it.

## Notes for the infrastructure (lane A)

- The CloudFront SPA fallback (403/404 → `/index.html`) should use an error caching TTL of 0, or old `index.html`
  copies can be served for SPA routes for that long after a deploy (only `/index.html` and `/` are invalidated).
- The app bucket objects carry their own `Cache-Control`; the CloudFront cache policy for the S3 origin should honour
  origin headers (for example the managed `CachingOptimized` policy).
- The instance refresh relies on the Auto Scaling group's health checks (ELB type with a grace period) to decide that
  a new instance is healthy.
