# Deploying School OS

How code gets from a pull request to staging and production: the GitHub Actions workflows, the release artifacts the
servers boot from, the GitHub environments they need, promotion, rollback and the blackout rule.

AWS account `405804178358`, region `ap-south-1` (Mumbai). Two environments: `staging` and `production`. The account id
never appears in the workflows: every AWS value comes from GitHub environment variables.

## The pipeline

| Workflow | Trigger | What it does |
| --- | --- | --- |
| `ci.yml` (CI) | every pull request; called by `deploy-staging.yml` on every push to `main` | `npm ci`, typecheck, lint, format check, `npm test` with a Postgres 16 service container (`DATABASE_URL`, `TEST_DATABASE_URL`), `npm run build`, `npm run server:build`. A Terraform job runs `terraform fmt -check -recursive infra`, `terraform validate` in `infra/bootstrap`, `infra/envs/staging` and `infra/envs/production` (each skipped if missing), and `terraform test` in modules that have tests. A new push to the same pull request cancels the older run. |
| `deploy-staging.yml` (Deploy staging) | push to `main` (and manual re-run from `main`) | Runs CI first, then builds that exact commit and deploys it to `staging`. |
| `promote-production.yml` (Promote to production) | manual only, from `main` | Blackout check, then deploys the **archives staging built and verified** (or rolls back) to `production` after the environment's reviewers approve. Nothing is rebuilt for production. |
| `deploy.yml` (Deploy) | called by the two above, never directly | The shared build/promote-and-roll-out steps below. |

**Why staging calls CI instead of using `workflow_run`.**
- `deploy-staging.yml` calls `ci.yml` as its first job and deploys only when it passes. The commit that reaches staging is therefore the one that passed CI, in one run with one status on the commit, and `main` is tested once per push.
- A `workflow_run` trigger would always run the default branch's copy of the deploy workflow.
- It would also have to carry the tested commit through by hand, and would need filtering so that CI runs from pull requests (forks included) never deploy.

### Deploy steps (`deploy.yml`)

`mode` is `build` (staging), `promote` (production) or `rollback`.

1. **Build** (`build` mode only): runs with no AWS access, on an arm64 runner like the t4g servers.
   - Check out the commit and run `npm ci`, `npm run build` and `npm run server:build`.
   - Package `server-<sha>.tgz` (`scripts/deploy/package-server.sh`) and `app-<sha>.tgz` (the `dist/` folder).
   - Both pass to the deploy job as a workflow artifact.
2. **Deploy** runs in the GitHub environment, so production waits for approval here.
   1. Check the environment's variables are set. For production, run the blackout check again, because approval can take a while.
   2. Assume the environment's deploy role with GitHub OIDC (`aws-actions/configure-aws-credentials`).
   3. **Get the archives.**
      - `build`: the workflow artifact.
      - `promote`: copy `server/server-<sha>.tgz` and `app/app-<sha>.tgz` from **staging's** deploy bucket (`PROMOTE_FROM_BUCKET`). The production role has read-only access to exactly those keys. The job checks that the archive's `REVISION` equals the sha, and that both sha256 sums equal the ones staging recorded in `server/verified.sha256` when it verified the build, so production runs the bytes staging tested. An explicitly unverified promotion (see "Promoting to production") has no sums to compare, and says so in a warning.
      - `rollback`: production's own stored copy.

      For `build` and `promote`, the archives are then stored in this environment's deploy bucket.
   4. **Migrate** (see "Migrations" below): `scripts/deploy/migrate-remote.sh` runs this release's `dist/migrate.js` as `migrator` through an SSM tunnel to the private database. It runs for `build` and `promote`, never for `rollback`, before anything switches to the new build. When no app server is running (staging outside 09:00–21:00 IST) it fails the deploy here, before `server/current` changes.
   5. Upload the React build's content-hashed files under `assets/` to the app bucket, with `Cache-Control: public, max-age=31536000, immutable`. Nothing references them yet, so users still get the old app.
   6. Write the sha to `server/current` and append a line to `server/history`.
   7. **Roll the servers.** Start an Auto Scaling **instance refresh**, launch before terminate, and wait up to 30 minutes for it.
      - The settings are `MinHealthyPercentage` 100 and `MaxHealthyPercentage` 200 in both environments. Replacements must pass the load balancer's health check before the old instances terminate, so capacity never drops. Staging's group has max size 2 to make room for its one replacement.
      - If the group has no instances, there is nothing to refresh. This happens to staging outside 09:00–21:00 IST, and the next scale-out boots the new build anyway.
   8. **Switch the app**: upload every unhashed file (`sw.js`, the manifest, icons) and then `index.html` last, all with `no-cache`. This happens only after the servers rolled, so users never get a new app talking to the old API, and a failed rollout leaves the old app live.
      The unhashed files include `/.well-known/assetlinks.json` (Digital Asset Links for the Play app, written by the
      build; `aws s3 cp` gives it `application/json`) and the manifest, both generated from `shared/appIdentity.ts`.
      The new `sw.js` refuses to install while the old `index.html` is still served, so the order is safe
      (`docs/backend/play-store.md`).
   9. Invalidate `/index.html` and `/` in CloudFront and wait for it (`scripts/deploy/invalidate-app.sh`). An empty invalidation id fails the step at once with a clear message rather than leaving the wait to hang.
   10. Delete app-bucket files that neither this build nor the previous one has (`publish-app.sh prune`). Keeping the previous build's files lets a tab that loaded it a moment ago still lazy-load its chunks; they go at the next deploy. It never deletes `index.html` or a file either build has, and it deletes nothing if the bucket listing lacks any file of this build, or if the previous build's archive can't be checked (only a 404 means there is nothing to keep). See "Running the deploy scripts from Windows".
   11. Keep the last 10 releases in the deploy bucket (see below) and delete older archives (`release.sh prune`).

       Steps 10 and 11 are `continue-on-error`: the new build is already live, and a prune that refuses (a stray key, a listing it can't match) must not skip the smoke test and the verified mark, which would block promotion. A failed prune shows in its log and in the job Summary.
   12. **Smoke test** through CloudFront, with retries (`scripts/deploy/smoke.sh`).
       - `https://<domain>/` must return the app's `index.html`.
       - `https://<domain>/api/health` must return 2xx JSON whose **`release` equals the deployed sha**. Neither the placeholder (`"release":"placeholder"`) nor a server still on the old build ever passes.
       - The check is skipped when no instance was running, or when `SKIP_API_SMOKE=true` (emergency only, see below).
   13. Write the archives' sha256 sums to `server/verified.sha256` (as `<sha> <server sum> <app sum>`), then the sha to `server/verified`. This happens **only** after the release check in step 12 actually passed: not when the group was empty, and not when `SKIP_API_SMOKE` skipped it.

### When a rollout fails or is cancelled

The order matters, and the fake-CLI tests in `scripts/deploy/__tests__/rollout.test.ts` check it.

1. **`server/current` goes back to the previous sha first.** This applies to a new release (`build`, `promote`) that replaces an older one.
   - On a refresh that ends `Failed` or `Cancelled`, or that hits its 30-minute deadline, `instance-refresh.sh` reverts the pointer *before* it cancels the refresh.
   - So no instance launched from that moment on (by the refresh, a health replacement or a scale-out) boots the failed build.
   - If the revert itself fails, the refresh is still cancelled and the step fails.
2. **Recovery step** (`scripts/deploy/recover-rollout.sh`). It runs on `failure() || cancelled()` whenever "Point server/current" had **started** and the refresh had not succeeded. That includes a cancel mid-rollout, and a failure between `release.sh record` writing `server/current` and writing `server/history`.
   - **When there is a previous release:** points `server/current` back at it. This is a no-op when it already points there.
   - **Always:** cancels any refresh still running and waits for it to stop. This also covers the very first deploy and rollbacks, where there is nothing to revert to.
   - **In production** (`auto_rollback: true`) with a previous release that was successfully restored: starts a new instance refresh that replaces every instance with one booting it, and waits for it. In **staging** it only warns.
   - Exits non-zero if any part failed.
3. The app is never switched, because `index.html` goes up only after a successful refresh.

When the **smoke test** fails after a successful refresh, nothing is undone automatically: decide, then run a rollback.

Every third-party action is pinned to a full commit sha with its version in a comment. Workflows default to
`permissions: contents: read`; only the jobs that talk to AWS add `id-token: write`.

## The release artifact contract (for the servers' user data)

Everything lives in the environment's **deploy bucket** (Terraform output `deploy_bucket`):

| Key | Contents |
| --- | --- |
| `server/server-<sha>.tgz` | The API build for commit `<sha>` (40-character lowercase git sha). |
| `server/current` | One line: the sha the servers must run. Written before every instance refresh. |
| `server/verified` | One line: the last sha whose servers reported that exact release on `/api/health` after a deploy. Promotion reads staging's. |
| `server/history` | One line per deploy, newest last, tab-separated: UTC time, sha, `deploy`/`rollback`/`revert`, GitHub actor, run URL. |
| `app/app-<sha>.tgz` | The React build for `<sha>` (the `dist/` folder), kept so a rollback can restore the app without rebuilding. |

**`server-<sha>.tgz` is a flat archive:**

```
package.json      # server/package.json ("type": "module")
dist/index.js     # esbuild bundle of server/src (npm run server:build)
dist/index.js.map
dist/migrate.js   # the migrate step (SQL migrations embedded), run by scripts/deploy/migrate-remote.sh
certs/rds-global-bundle.pem   # the RDS CA bundle (DB_SSL_CA); packaging fails without it
node_modules/     # production dependencies of the server workspace only (npm ci --omit=dev), built on linux/arm64;
                  # pure JavaScript (packaging fails on a native addon), so the x64 deploy runner can run migrate.js
REVISION          # the sha
```

**What an instance does at boot.** The user data in `infra/modules/compute` installs `/opt/school-os/bin/boot-release.sh` and runs it once; that module's README has the details.

1. **Ask whether `server/current` exists**, with an S3 listing filtered to an exact match on that key.
   - The instance role may list only the prefix `server/current`, and may read only `server/*`.
   - **Only a successful listing that finds nothing** means nothing is deployed yet. The instance then runs a placeholder that answers `/api/health` with `{"status":"ok","release":"placeholder"}` (and everything else with 503), so the very first instances are healthy.
   - Any error (access denied, network) is retried 5 times and then **fails the boot**. An instance never goes healthy on the placeholder while a release may exist.
2. **Read the sha** and check it is 40 lowercase hex characters.
3. **Download** `server/server-<sha>.tgz`, extract it to `/opt/school-os/releases/<sha>`, and check that `dist/index.js` and `package.json` exist and that `REVISION` equals the sha.
4. **Write `/etc/school-os/env`** (mode 0600) from Parameter Store `/school-os/<env>/app/*` (`NODE_ENV`, `PORT`, `DB_AUTH=iam` and the other `DB_*` settings, `FILES_BUCKET`, ...; there is no database password), **plus `RELEASE_SHA=<sha>`** (or `placeholder`).
5. **Start the release.** Point `/opt/school-os/current` at it and restart `school-os.service` (`node --enable-source-maps /opt/school-os/current/dist/index.js`, as the `schoolos` user, `Restart=always`).
6. **Wait** up to 120 s for `GET /api/health` on `PORT`. The load balancer's target group checks the same path every 15 s, and the Auto Scaling group uses those (ELB) health checks with a 300 s grace period. That is what the instance refresh waits on.

Node.js 22 comes from Amazon Linux 2023's `nodejs22` package. The archive's `node_modules` must suit linux/arm64, which is why the build job runs on an arm64 runner.

### The `/api/health` contract (for Prompt 3)

`GET /api/health` returns `200` with JSON that includes `"release": process.env.RELEASE_SHA`. For example: `{"status":"ok","release":"<40-char sha>"}`.

- **It must not depend on the database or any other downstream.** The load balancer uses it to decide whether an instance lives. A slow or stopped database must not make the ASG replace healthy app servers: staging's database is stopped at night, and RDS has maintenance windows. Report dependency health on a separate endpoint (for example `/api/health/ready`) if needed.
- `smoke.sh` requires `release` to equal the deployed sha, so a deploy only verifies when the new build is what answers.

**Before Prompt 3 (important).** The current server entry point (`server/src/index.ts`, Prompt 1) logs a line and exits, without listening on `PORT`. A real release therefore never passes `/api/health`, and the first refresh that boots one fails (recovery then puts `server/current` back).

Until Prompt 3 adds the Hono app and this endpoint, create both GitHub environments as described below, but **give `staging` no variables**. The deploy job then fails at its first step, "Check the environment's variables". The run shows red, but nothing touches AWS. Instances booted before any deploy run the placeholder and stay healthy. `SKIP_API_SMOKE` is no workaround: the instance refresh itself depends on the health check.

**Apply Terraform before the first deploy of the Prompt 3 server (important).** From Prompt 3 the server refuses to start with `NODE_ENV=production` (staging included) unless Parameter Store has `/school-os/<env>/app/TRUSTED_PROXY_HOPS` and `/school-os/<env>/app/IP_HASH_SECRET`; both come from `infra/modules/params` (`IP_HASH_SECRET` is a generated SecureString that never enters plan or state). Run `terraform apply` in `infra/envs/staging` (and later `infra/envs/production`) **before** the first deploy of that server version. Otherwise the new instances exit at boot with "Invalid configuration", fail `/api/health`, and the instance refresh rolls back. Instances read the parameters only at boot, so a later rotation (`ip_hash_secret_version`) takes effect at the next instance refresh.

**Documents (Prompt 9): apply Terraform before relying on uploads.** `enable_document_store = true` (staging's `terraform.tfvars`; production leaves it off until it opts in) writes `/school-os/<env>/app/FILE_STORE=s3` (beside the existing `FILES_BUCKET` and `AWS_REGION`), narrows the instance role's files-bucket access to `s3:GetObject` + `s3:PutObject` on `schools/*`, and adds the files bucket's CORS rule (`PUT`/`GET`/`HEAD` from the app's origin only, header `content-type`, exposes `ETag`). The browser PUTs straight to the presigned S3 URL, so without the CORS rule uploads fail in the browser. In production the API uses S3 only with `FILE_STORE=s3`: `FILES_BUCKET` is written for every environment, so without the flag documents answer 503 rather than half-working (downloads on, browser uploads failing on CORS). The new parameter is read at boot (next instance refresh); the IAM and CORS changes apply at once. **Retention:** staging's files bucket deletes every object 30 days after upload (`files_expire_after_days = 30`), documents included: staging holds test data only. Production sets `files_expire_after_days = null`, so its files bucket has no expiry rule for current objects (only a move to Intelligent-Tiering after 90 days, expiry of noncurrent versions after 90 days and aborting incomplete multipart uploads after 7); every upload has its own key, so a document's file never becomes a noncurrent version.

**The Migrate step.** The release ships `dist/migrate.js`, which applies the SQL migrations and then creates or upgrades pg-boss's schema, queues and schedules. The deploy workflow runs it (see "Migrations" below). Until it has run, `/api/health/ready` reports `migrations` and `jobs` as `fail` (liveness is unaffected).

**Instances read `server/current` only at boot.** A deploy changes it and then replaces every instance with an instance refresh; nothing on a running instance polls it.

**Retention:** after each deploy, the workflow keeps the archives of the 10 most recent distinct shas in `server/history`, plus the current and verified ones, and deletes the rest. `release.sh prune` fails safe: it deletes only `server/server-<sha>.tgz` and `app/app-<sha>.tgz` for a full sha it isn't keeping (it skips anything else), never the current or verified release. It stops before deleting anything if `server/current` or `server/verified` isn't a sha, the history can't be read (a missing history with `server/current` set counts too), a history line has no full sha in its second field, or the history lacks the current sha (every deploy, rollback and revert appends it); and it prunes nothing under a prefix whose listing lacks the current release's archive. `server/history` keeps its last 500 lines. The deploy bucket's lifecycle never expires current objects; it only cleans up superseded versions after 30 days.

**Apply Terraform before the first deploy of the Prompt 5 server (sign-in; important).** From Prompt 5 the server
refuses to start with `NODE_ENV=production` unless Parameter Store has `AUTH_SECRET`, `APP_ENV` (`staging` or
`production`) and either `SCHOOL_RESOLUTION=subdomain` with `SCHOOL_BASE_DOMAIN` and `TRUST_FORWARDED_HOST=true`, or,
on staging only, `SCHOOL_RESOLUTION=default` with `DEFAULT_SCHOOL`. All come from `infra/modules/params` (and the
edge module's `/api/*` CloudFront function, which `TRUST_FORWARDED_HOST` depends on). Run `terraform apply` in
`infra/envs/staging` **before** deploying that build there; production additionally needs `school_base_domain` in its
`terraform.tfvars` (the production domain is still to be decided), so don't promote this build to production until it
is set and applied. A deploy without them fails `/api/health` and the instance refresh rolls back. Once running, a
server that finds enrolled authenticator secrets sealed under an `AUTH_SECRET` it hasn't loaded answers `/api/health`
with 503 (`auth_key_missing`) until the old secret is back in `AUTH_SECRET_PREVIOUS`: rotate by moving the old value
there first, then bumping `auth_secret_version` (`server/README.md`, "Sign-in").

### Running the deploy scripts from Windows (Git Bash)

The workflow runs these steps on Linux runners, but an operator can run them from Git Bash with the Windows AWS CLI (as for staging's deploy on 3 Oct 2026). Two things differ there, and the scripts handle both:

- **aws.exe ends every line of text output with CRLF.** A key read from `aws s3api list-objects-v2 --output text` then ends in `\r`, matches nothing in a keep-list, and is "deleted" (on 3 Oct both prunes printed that they had pruned `sw.js`, the manifest, `logo.svg` and the current release archives; the keys with `\r` didn't exist, so no real file was lost). Every aws output that feeds a comparison or a delete goes through `aws_out` (`scripts/deploy/lib/aws.sh`, shared with `lib/tunnel.sh`), which drops the carriage returns. Both prunes also refuse any key that still holds a control character (they report it and exit 1 after the rest), never delete what the keep-list names, and delete nothing when the listing doesn't contain what was just published (every file of this build, or the current release's archive).
- **Git Bash rewrites arguments that look like POSIX paths** before they reach aws.exe, so `'/index.html' '/'` would become `C:/Program Files/Git/...` paths and the invalidation's follow-up wait would run on an empty id. `invalidate-app.sh` sets `MSYS_NO_PATHCONV=1` for the call and fails at once if the id is empty or malformed.

```sh
# From the repo root, in Git Bash, with the environment's credentials (AWS_PROFILE=zocampus, aws sso login):
# previous = the sha that was in server/current before this deploy pointed it at the new release. Unpack its app
# build, so the prune keeps its files and open tabs can still lazy-load their chunks. Stop if the fetch fails: an
# empty prev-dist would let the prune delete the previous build's chunks.
previous=<sha of the release being replaced>
rm -rf prev-dist && mkdir prev-dist
(set -o pipefail; aws s3 cp "s3://<deploy bucket>/app/app-$previous.tgz" - --no-progress | tar -xz -C prev-dist) &&
  test -f prev-dist/index.html || echo "STOP: the previous build didn't unpack; don't run the prune"
bash scripts/deploy/publish-app.sh activate dist <app bucket>
bash scripts/deploy/invalidate-app.sh <CloudFront distribution id>
bash scripts/deploy/publish-app.sh prune dist <app bucket> prev-dist
bash scripts/deploy/release.sh prune <deploy bucket> 10
```

On staging's app bucket only, `activate` uploads `apps/android-twa/staging/assetlinks.json` in place of the build's (the Android test app; `apps/android-twa/README.md`).

The build also writes `/.well-known/apple-app-site-association` (iOS universal links) with a placeholder Team ID. `activate` never uploads the build's copy: with the repository variable `APPLE_TEAM_ID` set it uploads one with the real Team ID (and the staging bundle id on staging's bucket) as `application/json`; without it, it warns and uploads none; a malformed Team ID or file stops it before any upload. `prune` doesn't require the file in the bucket listing. CloudFront's `spa_rewrite.js` passes `/.well-known/` through, so the extension-less file is never answered with `index.html`.

`invalidate-app.sh` turns path conversion off for its one call only. `publish-app.sh` hands aws.exe the build dir you give it, which an absolute POSIX-style path (`/c/...`) would need converted, so don't export `MSYS_NO_PATHCONV=1` for the whole shell. (`lib/tunnel.sh` does export it, for scripts that pass aws no local paths.)

The fake-CLI tests in `scripts/deploy/__tests__/prune.test.ts` feed CRLF output to both prunes and the invalidation.

## Configuring GitHub (one-off, by the repository owner)

**Create both environments up front.** Go to Settings → Environments → **New environment**, twice, before any workflow runs. A job that names an environment which doesn't exist makes GitHub create it automatically, **with no protection rules**: no branch restriction and no reviewers. Since the deploy roles trust the environment name, that would leave a gap. Never let an environment be auto-created.

### `staging`

- **Deployment branches and tags:** "Selected branches and tags" → `main` only.
- **Required reviewers:** none (every merge to `main` deploys automatically).
- **Environment variables:** **none until Prompt 3** (see above). Then set these, with values from `terraform output` in `infra/envs/staging`:

| Variable | Value |
| --- | --- |
| `AWS_DEPLOY_ROLE_ARN` | `deploy_role_arn` (the role `school-os-staging-github-deploy` from `infra/modules/github-oidc`) |
| `APP_BUCKET` | `app_bucket` |
| `DEPLOY_BUCKET` | `deploy_bucket` |
| `ASG_NAME` | `asg_name` |
| `CLOUDFRONT_DISTRIBUTION_ID` | `cloudfront_distribution_id` |
| `CLOUDFRONT_DOMAIN` | `cloudfront_domain` (host name only). Staging's output has been `staging.zocampus.in` since 3 Oct 2026; the old `d8zot4p44kvdn.cloudfront.net` still works for the smoke test (`/` and `/api/health` don't depend on the host), so updating the variable is optional but recommended. |
| `AWS_REGION` | optional, defaults to `ap-south-1` |
| `SKIP_API_SMOKE` | **emergency only**, normally unset. `true` skips the `/api/health` release check; a deploy made that way is never marked verified, so it can't be promoted. |
| `DB_TUNNEL_DOCUMENT` | optional, defaults to `school-os-<environment>-db-tunnel` (Terraform output `db_tunnel_document`), the SSM Session document the Migrate step tunnels through. |

### `production`

- **Deployment branches and tags:** "Selected branches and tags" → `main` only.
- **Required reviewers:** the owner. Tick "Prevent self-review" only if someone else can approve. With a single owner, leave it off so the owner can approve their own promotion.
- **Environment variables:** the same names, with the values from `infra/envs/production`, plus:

| Variable | Value |
| --- | --- |
| `PROMOTE_FROM_BUCKET` | `promote_from_bucket` (staging's deploy bucket; the production role can only read its release archives) |

No secrets are needed. AWS access is through OIDC, and each role trusts only its own environment (`repo:insync360/zocampus:environment:<name>`), so the variables are not sensitive. Branch protection on `main` should require the CI checks ("Typecheck, lint, test, build" and "Terraform fmt and validate") before merging.

### Optional: pin the deploy roles to the workflow file as well

By default each role trusts any job running in its GitHub environment, which only `main` can reach. For defence in depth, the roles can also require the job to run `deploy.yml` loaded from `main`. Staging's role also allows `promote-production.yml`, whose "Pick staging's build" job runs in the staging environment. This takes a one-time repository setting plus a Terraform change, applied together:

1. The repository owner customises the OIDC subject claim. **This is not run by the pipeline**: the user approves GitHub changes.

   ```sh
   gh api --method PUT /repos/insync360/zocampus/actions/oidc/customization/sub \
     --input - <<<'{"use_default":false,"include_claim_keys":["repo","context","job_workflow_ref"]}'
   ```

   Subjects then look like `repo:insync360/zocampus:environment:production:job_workflow_ref:insync360/zocampus/.github/workflows/deploy.yml@refs/heads/main`.
2. Immediately afterwards, set `github_subject_mode = "workflow_ref"` in both environments' `terraform.tfvars` and apply. Between steps 1 and 2 the old trust no longer matches, so deploys fail until the apply. To undo, put `{"use_default":true}` back and the mode back to `"environment"`.

`infra/modules/github-oidc` has `terraform test` cases for both modes.

## Promoting to production

Actions → **Promote to production** → Run workflow (branch `main`):

- **sha:**
  - Leave it empty to promote staging's last verified build: the staging deploy bucket's `server/verified`, written only after staging's servers reported that exact release. A build that failed, or is mid-rollout on staging, is never picked up.
  - Or give staging's verified sha explicitly. **Any other sha is refused**, unless **unverified_reason** holds a non-empty reason. That is for exceptional cases only. The reason is logged with who ran it, like the blackout override, and the sha must still be on `main` with its archives in staging's bucket (the last 10).
- **Run.**
  1. The blackout check runs first.
  2. A short job using the staging role picks and checks the sha. It shows up as a staging deployment in the GitHub UI.
  3. The owner approves the `production` deployment.
  4. The deploy job checks the blackout again, **copies staging's archives** (no rebuild), and rolls them out launch-before-terminate (`MinHealthyPercentage` 100, `MaxHealthyPercentage` 200: both replacements pass their health checks before the old pair goes). AWS does not allow 50/200, because the two may differ by at most 100.
  5. It runs the smoke test, with the release check.
- **On failure:** if the rollout fails or is cancelled, production is refreshed back onto the previous release automatically (see "When a rollout fails or is cancelled").

## Rolling back

Actions → **Promote to production** → Run workflow with **rollback** ticked:

- **sha empty:** redeploys the release before the current one. `server/history` is replayed as a stack: a deploy pushes its sha, and a rollback or revert to an older sha drops everything above it. So running rollback again keeps going back, and never returns to a release that was rolled back or reverted away from. If there is nothing below the current release, the run fails and asks for a sha.
- **sha given:** redeploys that stored release (any of the last 10).

A rollback rebuilds nothing and runs no migrations. It restores the stored app archive to the app bucket, points `server/current` at the old sha, and refreshes the instances. Because migrations are expand-only, the previous build still runs against the current schema. The app switches back only after the servers have. The blackout check applies to rollbacks too; in an emergency, give an override reason.

## The blackout rule

`scripts/deploy/blackout-check.mjs` (no dependencies) refuses a production deploy or rollback when, in IST (Asia/Kolkata):

- it is **07:30 to 09:59 on a school day (Monday to Saturday)**, when schools take attendance and the office opens; or
- the IST date is listed in **`infra/blackout-dates.txt`**: one `YYYY-MM-DD` per line, `#` comments allowed. Add fee due dates, results days and exam days for every live school. A malformed line makes the check fail; it never silently allows a deploy.

Staging deploys are never blocked. The dates file is read from `main` at the time of the run, not from the commit being deployed.

**Emergency override:** fill in **override_blackout** with a reason when running the workflow. The check then passes and logs a warning with the reason and who ran it. The deploy still needs the production reviewers' approval.

Local use and testing:

```sh
node scripts/deploy/blackout-check.mjs                                   # now
node scripts/deploy/blackout-check.mjs --now 2026-10-05T08:00:00+05:30   # exit 1: Monday 08:00 IST
node scripts/deploy/blackout-check.mjs --override "payment outage fix"   # exit 0 with a warning
```

Exit codes: 0 allowed, 1 blackout, 2 bad input. Tests: `scripts/deploy/__tests__/blackout-check.test.ts`, run by `npm test`.

## Migrations

The deploy job's **Migrate the database** step runs before any server switches to the new build:

```sh
bash scripts/deploy/migrate-remote.sh release/server-<sha>.tgz <environment> --as migrator
```

1. It extracts the release archive on the runner and reads `DB_HOST`, `DB_PORT` and `DB_NAME` from `/school-os/<env>/app/`.
2. It picks one `InService` instance of the Auto Scaling group (the tunnel needs the SSM agent, not a healthy API: during the switch to IAM the API may not reach the database yet) and opens an **SSM port-forwarding session** through it with the Session document `school-os-<env>-db-tunnel` (`infra/modules/database`), whose destination is fixed to the database's endpoint on 5432: `127.0.0.1:<port>` on the runner reaches the database.
3. It mints an **RDS IAM token** for `migrator` with `aws rds generate-db-auth-token` (signed locally by the deploy role; valid 15 minutes for new connections) into a file only the migrate process can read, re-mints it every 10 minutes while the migration runs (`TOKEN_REFRESH_SECONDS`), and runs the release's own `dist/migrate.js` on the runner with `MIGRATION_DB_AUTH=password` and `MIGRATION_DB_PASSWORD_FILE`, which it reads for each new connection. Every token is `::add-mask::`ed in the job log.
   - **In the deploy workflow node runs as a separate unprivileged user**, `school-os-migrate` (created by the step if missing; `MIGRATE_RUN_AS`), through `sudo` with only the allowlisted variables: no `AWS_*`, no `ACTIONS_ID_TOKEN_REQUEST_*` (GitHub's OIDC request credentials), a throwaway `HOME`. As another user it can't read the job's environment through `/proc` or trace its processes, and the script refuses to run if that user can read `$GITHUB_ENV`.
   - **On an operator's laptop** (no `MIGRATE_RUN_AS`), node runs as the operator with the same allowlisted environment. That prevents accidental use of the operator's credentials by the AWS SDK; it is not a boundary against deliberately hostile code, which as the same user could read the operator's files. Run releases you trust.
   - A rejected sign-in (`28P01`/`28000`) makes migrate.js log a checklist (IAM auth applied, the role exists, `rds-db:connect`, the token's host and port). TLS is verified end to end against the database's real host name with the CA bundle from the archive (`DB_TUNNEL_HOST`/`DB_TUNNEL_PORT` move only the TCP connection), so the instance in the middle relays encrypted bytes and never sees the token.
4. It closes the session: it kills the plugin it started (on Git Bash with `taskkill /F /T /PID`, warning if that fails), then calls `ssm:TerminateSession` on its own session (a warning if it can't; the session ends anyway once the plugin is gone). Exit 3 means no app server was running (staging outside 09:00–21:00 IST, when its database is stopped too): the deploy fails there, before `server/current` changes, and nothing was deployed. Re-run it during office hours.

Rules:

- Migrations must be expand-only for the release being deployed (expand, migrate, then contract in a later release), so the build still running, and any rollback target, keep working.
- Rollbacks never run migrations backwards.
- The runner needs Node 22 (the step sets it up) and the AWS Session Manager plugin, which the workflow installs pinned (1.2.835.0) and checks against a recorded sha256.
- **Rollbacks never go to a build from before IAM sign-in**: `release.sh compatible` refuses any release whose archive lacks `certs/rds-global-bundle.pem` (it would have no way to sign in to the database).
- On Git Bash, the script turns off MSYS path conversion (`MSYS_NO_PATHCONV=1`), which would otherwise turn `/school-os/...` parameter names into Windows paths. The other deploy scripts that can run from Windows are covered in "Running the deploy scripts from Windows" above.

**Why this path, and its trade-off.** The app servers hold no migration rights at all: their role can sign in only as `app_user` (always under row-level security) and can't read the master password, so a compromised app server can't run DDL. The alternatives were a `migrator` login on the instance role, used by a one-shot systemd unit before the API starts (simplest, but then every app server could run DDL as the owner of every table, at any time), or SSM Run Command on an instance with credentials passed in for the run (the token or temporary keys would then sit on the instance and in the command's history). With the tunnel, the migration rights sit with the deploy role only: it may sign in as `migrator`, start sessions with the database-only document on this environment's app servers (never a shell: `ssm:SessionDocumentAccessCheck`, and no `ssm:SendCommand`), and read the three `DB_*` parameters. A stolen deploy-role session could therefore change the schema; that role could already ship arbitrary server code, it is trusted only by jobs in the GitHub environment (`main` only, production behind reviewers), and the tunnel only works while an app server runs.

### The first migration (once per environment)

Migration 0002 creates the database roles (`migrator`, `app_user`, `platform_app`), which needs a user with `CREATEROLE`: the RDS master user. Until it has run, `migrator` doesn't exist and the deploy's Migrate step fails at sign-in (before anything is deployed). An operator runs it once, from their own machine, with their own AWS credentials (the deploy role can't read the master password):

```sh
# Needs: bash (Git Bash on Windows), Node 22, the AWS CLI v2 and the Session Manager plugin
# (https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html).
export AWS_PROFILE=zocampus && aws sso login
npm ci && npm run server:build
bash scripts/deploy/package-server.sh "$(git rev-parse HEAD)" release      # release/server-<sha>.tgz
# While the environment is up (staging: 09:00-21:00 IST), with an app server InService:
bash scripts/deploy/migrate-remote.sh "release/server-$(git rev-parse HEAD).tgz" staging --as master
# Then check that migrator signs in with IAM (it should report "database is up to date"):
bash scripts/deploy/migrate-remote.sh "release/server-$(git rev-parse HEAD).tgz" staging
```

`--as master` reads the secret ARN from `/school-os/<env>/infra/db_master_secret_arn` and the password from Secrets Manager, passes it to `migrate.js` in its environment only (never printed or written), and signs in over the same verified TLS. 0002 grants `rds_iam` to the three roles (so from then on they can sign in only with IAM tokens) and makes the master user a member of `migrator`. Run it from the commit that is about to be deployed (or any later one); the deploy's own Migrate step then finds the database up to date.

**After 0002 the master's password no longer works.** RDS honours nested `rds_iam` membership, and the master is now a member of `migrator`, which is a member of `rds_iam`: from the moment 0002 commits, RDS accepts only IAM tokens for the master. The first run is unaffected because the whole migrate step (the SQL migrations, then pg-boss's install) runs on its one connection, opened before 0002. Any later run that needs the master uses `--as master-iam` (an IAM token for the master, minted with the operator's credentials). The Secrets Manager password stays as a record, not a way in. (Staging's first run, on 3 Oct 2026, hit this: an earlier build opened a second connection for pg-boss, which was refused with 28P01/28000 after the SQL migrations had applied. Finish it with `--as master-iam`.)

### Switching an environment to IAM sign-in (the change that added all this)

The change is safe in any order: Parameter Store keeps the old `DATABASE_URL` for one release cycle (the old build still boots with it; the new build ignores it with a warning), and the new `DB_*` parameters mean nothing to the old build. What has to come first is the database: **IAM authentication must be on and the roles must exist** before the new build can sign in. Terraform can only modify RDS while the instance is running (staging: 09:00–21:00 IST).

**Staging:**

1. `terraform apply` in `infra/envs/staging` (`apply_immediately = true`): IAM database authentication on, the `DB_*` parameters, `rds-db:connect` for `app_user` on the instance role, the tunnel document, the deploy role's migrate permissions. Wait until `aws rds describe-db-instances --db-instance-identifier school-os-staging` shows `DBInstanceStatus: available`, `IAMDatabaseAuthenticationEnabled: true` and no `PendingModifiedValues`.
2. The first migration (`--as master`, above), then the check as `migrator`.
3. Push `main`: `deploy-staging.yml` runs the Migrate step (up to date) and rolls the instances onto the new build.
4. Check `https://staging.zocampus.in/api/health/ready`: `200` with `database`, `migrations` and `jobs` all `ok`.

**Production runbook** (`apply_immediately = false`, so RDS changes wait for the maintenance window, Mon 02:30–03:00 IST; production applies need the user's approval):

1. Apply `infra/envs/production`. The parameters, IAM policies and tunnel document take effect at once and are harmless to the running build. The RDS change is queued: `PendingModifiedValues` shows `IAMDatabaseAuthentication`.
2. Wait for the maintenance window to apply it, then confirm `IAMDatabaseAuthenticationEnabled: true` and no `PendingModifiedValues`. (To do it sooner, run `aws rds modify-db-instance --db-instance-identifier school-os-production --enable-iam-database-authentication --apply-immediately` inside the deploy window; it needs no reboot, and Terraform's state then matches. That's the user's call.)
3. The first migration against production (`--as master`), then the check as `migrator`, inside the deploy window.
4. Promote the IAM build to production (it must be staging's verified build). Its Migrate step finds the database up to date.
5. Check `/api/health/ready` on production. Do not roll back to a release from before this change (`release.sh compatible` refuses it). Note that the automatic rollback after a failed rollout (`recover-rollout.sh`) goes back to the previous release unconditionally, which for this first IAM promotion is a pre-IAM build: it boots (the kept `DATABASE_URL`) but can't sign in, so fix forward rather than relying on it.
6. One release later, remove `DATABASE_URL` (the TODO in `infra/modules/params/main.tf`).

## Seeding staging

Staging's database starts with no schools (`GET https://aarambh.staging.zocampus.in/api/v1/auth/school` → 404 `school_not_found`). An operator loads the demo school, **Aarambh Public School**, and the five demo staff sign-ins (Priya, Meera, Ramesh, Shalini, Mary) with `scripts/ops/seed-remote.sh`, from their own machine:

```sh
# Needs what the first migration needs: bash (Git Bash on Windows), Node 22, the AWS CLI v2, the Session Manager plugin.
export AWS_PROFILE=zocampus && aws sso login
npm ci && npm run server:build
bash scripts/deploy/package-server.sh "$(git rev-parse HEAD)" release      # release/server-<sha>.tgz
# While staging is up (09:00-21:00 IST), with the migrations applied (the deploy did that):
bash scripts/ops/seed-remote.sh "release/server-$(git rev-parse HEAD).tgz" staging
# Check: GET https://aarambh.staging.zocampus.in/api/v1/auth/school -> 200 with Aarambh
```

- **What runs.** The release's own `dist/seed.js --demo-school-only` (the seed CLI, bundled by `server/scripts/build.mjs` with `server/db/seed/aarambh.json` embedded, as the migrations are), through the same SSM tunnel, verified TLS and allowlisted node environment as the migrate step (`scripts/deploy/lib/tunnel.sh`, shared with `migrate-remote.sh`). It loads the `schools` row as `platform_app` (`withPlatform`) and everything else as `app_user` (`withSchool`, through RLS), exactly as the API would.
- **Sign-in.** `app_user` and `platform_app` are both `rds_iam` (migration 0002), so each gets its own IAM token, minted by the script with `aws rds generate-db-auth-token` and the operator's credentials, in a file node reads per connection (re-minted every `TOKEN_REFRESH_SECONDS`). node gets no `AWS_*` variables and a throwaway `HOME`.
- **Who can run it.** The operator's SSO role (AdministratorAccess) may `rds-db:connect` as any database user. **The deploy role cannot and must not**: it may sign in only as `migrator` (`infra/modules/github-oidc`), and seeding is never part of a deploy. The script refuses to run in GitHub Actions. The app servers' role may sign in only as `app_user`.
- **The demo password.** Read from the SecureString `/school-os/staging/ops/DEMO_STAFF_PASSWORD` (outside `/app/`, so the API never has it; `create_demo_password` in Terraform) with `--with-decryption` and the operator's credentials, with the Windows CLI's carriage returns removed. It reaches node only in its environment: never printed, never on a command line. Sign in on staging as one of the five staff with their email from `server/db/seed/aarambh.json` and that password (read it with `aws ssm get-parameter --with-decryption`).
- **Re-running is safe**: every row is an upsert on a stable id (only `updated_at` moves; one `seed.load` audit entry is added). Rotating the password (`demo_password_version`) needs a re-run. `--reset` (staging only) deletes Aarambh's rows and reloads them in one transaction; the `schools` row and the audit log stay.
- **Production.** Refused unless `--production-demo-school` is given; then it loads Aarambh (the permanent demo tenant, PLAT-8) with `APP_ENV=production` and **never** demo sign-ins: the script doesn't read `/ops/` there, and `seed.js` refuses a `DEMO_STAFF_PASSWORD` in production anyway. `--reset` is refused there. Any other environment name is refused, and so are `ASG_NAME`, `DB_TUNNEL_DOCUMENT` and `PARAM_ROOT` (the group, tunnel and parameters always follow the environment name the guards checked). Production applies and seeds need the user's approval.
- Exit codes: 0 seeded, 1 failure (a `28P01`/`28000` in the log means the sign-in was rejected: check `rds-db:connect` for both users), 2 bad usage or a refused environment, 3 no app server running (staging is off 21:00–09:00 IST).

## First platform owner on a new environment

The platform console (`/platform`) needs an owner before anyone can onboard a school. Locally the seed makes a demo owner from `.env`; **on staging and production it never does** (`seed.js` stops if `DEMO_PLATFORM_PASSWORD` is set anywhere but a local database, and `seed-remote.sh` never passes it on). A real environment's first owner is created by you, with `scripts/ops/create-platform-owner.sh`, which prints a one-time enrolment link. You open the link, choose your password and enrol your authenticator app yourself.

**The AI assistant never handles your password or your authenticator secret.** It can build and package the release for you, but you run the command, you open the link, and you type the password and scan the QR code in your own browser. Nothing in this flow puts either one in an environment variable, a file, a log or a chat.

```sh
# Needs what seeding needs: bash (Git Bash on Windows), Node 22, the AWS CLI v2, the Session Manager plugin.
export AWS_PROFILE=zocampus && aws sso login
npm ci && npm run server:build
bash scripts/deploy/package-server.sh "$(git rev-parse HEAD)" release      # release/server-<sha>.tgz
# While staging is up (09:00-21:00 IST), and only once a release with migration 0009 is deployed and healthy
# (not just migrated: an older API would count the new owner's empty authenticator as a missing key, see below):
bash scripts/ops/create-platform-owner.sh "release/server-$(git rev-parse HEAD).tgz" staging --email you@zocampus.in --name "Your Name"
```

**Where to run it.** Preferably in a separate terminal of your own (Git Bash), so the link only ever appears on your screen. You can also run it from Claude Code with the `!` prefix, so it runs in your session with your AWS credentials:

```
! bash scripts/ops/create-platform-owner.sh release/server-<sha>.tgz staging --email you@zocampus.in --name "Your Name"
```

but know the trade-off: the output of a `!` command is added to the conversation (and so is stored in the transcript and seen by the assistant). Until it is used, the link is a bearer credential: whoever opens it first chooses the password, and with `--reissue` that means taking over an existing owner. If you use `!`, open the link immediately: once you have set your password it is dead, and nothing the assistant saw can be used again. The assistant still never sees your password or your authenticator key, which you type and scan in your own browser.

Then:

1. **Open the link** (`https://<staging app>/platform/enrol#token=…`) in your browser within 24 hours. The page reads the token from the address and removes it from the address bar at once. It shows the name and email the link is for.
2. **Choose a password** (at least 10 characters; hashed with scrypt, as for every account). This uses the link: it never works again, even if you stop here.
3. **Enrol your authenticator**: scan the QR code with Google Authenticator, Microsoft Authenticator or similar (or type the key shown under it), then enter the 6-digit code it shows. There are no recovery codes on the platform team's accounts: keep the authenticator safe (see "Lost authenticator" below).
4. You are signed in to `/platform`. From now on you sign in at `/platform/sign-in` with your email, password and an authenticator code.

You have 30 minutes between choosing the password and confirming the code (reloading the page during that step is fine: it shows the same QR code and key again). If that runs out, or the link expired, run the command again with `--reissue`. The link stays in your browser's history until it is used; that is harmless once it is, so use it promptly.

**What the command does.** The release's own `dist/platform-owner.js`, through the same SSM tunnel, verified TLS and allowlisted node environment as `seed-remote.sh`, signed in as `platform_app` only (one IAM token, minted with your credentials). It creates the `platform_users` row (role `owner`, no password, no authenticator) if there isn't one, and issues the link: a 32-byte random token in the URL's fragment (which browsers never send to a server), of which the database stores only the sha256, expiring 24 hours after issue by the database's own clock, never the operator's laptop (a CHECK and a trigger refuse a longer link or one dated in the future). The link's address comes from the environment's own `/school-os/<env>/app/APP_BASE_URL` and must be https.

- **stdout carries the link and nothing else.** Progress and the log go to stderr; the log says `enrolment link issued` with a masked email (`y***@zocampus.in`), never the token or the link.
- **Re-running is safe.** It refuses (exit 2, nothing changed) when that email already has an owner with a password, or when a link for it is still open. Pass `--reissue` to revoke the open link and issue a new one.
- **Lost authenticator, forgotten password, or a link that leaked**: `--reissue` for that email. It cuts the account off at once: every session it has ends (a half-finished enrolment included), and its password and authenticator are cleared until the new link sets them again. So use the new link straight away. Anyone who can sign in to the database as `platform_app` can reissue, so treat that access as owner-level; every reissue shows in the console's Audit page as "Enrolment link issued (ops)".
- **Audit.** Every step is a `platform_audit` row: `platform.owner_created`, `platform.enrolment_issued` and `platform.enrolment_revoked` (from the command; actor "system", detail `via: ops`), then `auth.enrolment_password_set`, `auth.enrolment_totp_issued`, `auth.totp_enabled`, `auth.enrolment_completed` and `auth.sign_in`, and `auth.enrolment_failed` for a bad link or a wrong code. Nothing in them holds the token, the password or the key.
- **Production** works the same way, but needs `--production` as well (`... production --email ... --production`), inside the deploy window and with the user's approval. Any other environment name, and the `ASG_NAME`, `DB_TUNNEL_DOCUMENT` and `PARAM_ROOT` overrides, are refused; so is running it in GitHub Actions (the deploy role can't sign in as `platform_app`, and must never make an owner).
- Exit codes: 0 link issued, 1 failure (a `28P01`/`28000` in the log means the sign-in was rejected: your credentials need `rds-db:connect` as `platform_app`), 2 bad usage, a refused environment or a refusal, 3 no app server running.
- **Rolling back.** Once an owner made this way exists, don't roll the API back to a release from before migration 0009: the older release reads every `platform_users` row's authenticator key, finds this owner's empty one, reports itself unhealthy (`/api/health` 503) and turns off authenticator sign-in for everyone. Fix forward instead.

**Trying it locally.** The same entry, against your local database (`PLATFORM_DATABASE_URL` from `.env`; the link uses `APP_BASE_URL`, else the first of `APP_ORIGINS`):

```sh
npm run db:migrate && npm run server:build
APP_BASE_URL=http://localhost:5195 node --env-file=.env server/dist/platform-owner.js --email you@example.test --name "Your Name"
# or, from source: npm run platform:owner -- --email you@example.test
```

## Time limits

| Step | Limit |
| --- | --- |
| The rollout's instance refresh | 30 min (reverts `server/current`, then cancels, waiting up to 10 more) |
| Recovery: waiting for a cancel | up to 10 min |
| Recovery: the automatic rollback refresh | up to 25 min (+ up to 10 if it must be cancelled) |
| The deploy job | 105 min. The worst case is ~10 before the rollout + 40 + 45 of recovery = 95; the success path is ~60. |
| The OIDC session | 2 hours (`role-duration-seconds: 7200`; the roles have `max_session_duration` 7200) |

The blackout check runs when the deploy job starts. A production rollout started just before 07:30 can run into the window, so start promotions well clear of it.

## How the infrastructure fits the pipeline

- **SPA routing** is a CloudFront Function on the S3 behaviour: paths without a file extension get `/index.html`. It doesn't use 403/404 error responses, so no error responses are cached and API errors keep their status codes. Only `/index.html` and `/` need invalidating after a deploy.
- **The S3 behaviour uses the managed `CachingOptimized` policy**, which honours the `Cache-Control` the deploy sets: `immutable` on hashed assets, `no-cache` on `index.html` and the other unhashed files.
- **`/api/*`** goes through a CloudFront VPC origin to an internal load balancer in private subnets, with no public IP. Caching is off, and all viewer headers, cookies and query strings are forwarded.
- **The instance refresh** relies on the Auto Scaling group's ELB health checks (`/api/health`, 300 s grace period). The percentages in the workflows must match `refresh_{min,max}_healthy_percentage` in `infra/envs/<env>/terraform.tfvars`, which Terraform uses for the refreshes it starts itself (a new AMI or new user data).
- **Staging's addresses** (since 3 Oct 2026; `infra/README.md`, "Staging on zocampus.in"):
  - `https://staging.zocampus.in` is the root address. It serves the parent's school picker and the platform console at `/platform`.
  - `https://<school>.staging.zocampus.in` is each school.
  - The old `https://d8zot4p44kvdn.cloudfront.net` still answers, as a root address.
  - The certificate, aliases and DNS records are Terraform (`modules/edge` with `dns_zone_name`). The app learns the domain from Parameter Store (`APP_BASE_URL`, `APP_ORIGINS`, `SCHOOL_RESOLUTION=subdomain`, `SCHOOL_BASE_DOMAIN=staging.zocampus.in`) when an instance boots, so a change to them takes effect at the next deploy or the next 09:00 IST start.
- **Terraform outputs** for the GitHub environment variables: `deploy_role_arn`, `app_bucket`, `deploy_bucket`, `asg_name`, `cloudfront_distribution_id`, `cloudfront_domain`, and `promote_from_bucket` for production. See `infra/README.md`.
