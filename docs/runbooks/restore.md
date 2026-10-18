# Restore (database and files), and the restore drill

Targets (PRD): **at most 5 minutes of lost data** (RPO), **about 1 hour** to restore the database (RTO), and a
**restore drill every quarter**.

What we have to restore from (`infra/`):

| What | Backup | Kept |
| --- | --- | --- |
| Database `school-os-<env>` | RDS automated backups with point-in-time recovery (transaction logs every 5 minutes) | 7 days |
| Database, disaster copy | AWS Backup: a weekly snapshot (Sunday 02:30 IST) copied to **Hyderabad (ap-south-2)**, production only | 35 days (the last 5 weeks) |
| Documents (files bucket `school-os-<env>-files-<account>`) | S3 **versioning**: an overwritten or deleted file keeps its older version | production 90 days, staging 7 (and staging deletes every file after 30 days) |
| The app (app bucket) and releases (deploy bucket) | rebuilt from git / the last 10 releases in the deploy bucket | |

There is **no cross-region copy of the files bucket** (no replication is configured). A whole-region loss would lose
documents but not the database's weekly copy. A decision for the owner if that matters.

**Golden rule: a restore always goes to a NEW instance.** Nothing here overwrites the live database. Only after the
copy is checked, and the owner agrees, does the app move to it ([Database down](database-down.md)).

---

## A real restore (an incident)

Use the drill script to make and check the copy, then **keep** it. Owner's OK first. **[not run]** throughout.

1. Choose T: just before the damage (a bad migration's deploy time, the time a wrong bulk change started), in UTC.
   For a database that is broken but still there, the latest restorable time (leave `--restore-time` out).
2. Choose the release to check with: **the one that was live at T** (a later one reports its own newer migrations
   as missing). `server/history` in the deploy bucket lists each deploy's time and sha.
3. Make and check the copy, **without `--teardown-after`**:
   ```sh
   bash scripts/ops/restore-drill.sh production --restore-time 2026-10-19T02:40:00Z \
     --verify "server-$sha.tgz" --confirm --production-drill
   ```
   Read every check's line ("The checks", below).
4. Make the copy the keeper, so nothing treats it as a drill copy any more:
   ```sh
   copy=school-os-production-drill-<stamp>         # printed by the script
   aws rds modify-db-instance --region ap-south-1 --db-instance-identifier "$copy" \
     --deletion-protection --apply-immediately
   arn="$(aws rds describe-db-instances --region ap-south-1 --db-instance-identifier "$copy" \
     --query 'DBInstances[0].DBInstanceArn' --output text)"
   aws rds remove-tags-from-resource --region ap-south-1 --resource-name "$arn" --tag-keys Purpose DrillId DeleteAfter
   ```
   Without the `Purpose` and `DrillId` tags, `--teardown` refuses to delete it. Turn on Multi-AZ or backups only
   with the owner (cost).
5. Point the app at it: [Database down](database-down.md), "Pointing the app at a restored instance".
6. Keep the old instance (stopped, not deleted) until the owner says otherwise: it is the evidence.

**Not covered by the script (a developer and the owner, by hand):**

- **The database instance itself was deleted.** The script describes `school-os-<env>` first and stops when it is
  gone. Restore from its retained automated backups with `aws rds restore-db-instance-to-point-in-time
  --source-dbi-resource-id <the old instance's resource id> ...` (`aws rds describe-db-instance-automated-backups
  --region ap-south-1` lists them; production keeps them because `delete_automated_backups` is off while deletion
  protection is on), or from the latest snapshot in the AWS Backup vaults (`school-os-production-primary`, or
  `school-os-production-dr` in ap-south-2).
- **Checking a copy with no source to compare against.** `dist/restore-verify.js` runs without the `VERIFY_SOURCE_*`
  settings (migrations, row-level security, isolation, reversals), but the script always compares with the source;
  a copy-only mode is an open item. Until then a developer runs it through the same tunnels by hand.

---

## The restore drill on AWS (`scripts/ops/restore-drill.sh`)

Restores the environment's database to a point in time on a **new, temporary instance**, times it, runs the release's
checks against it, and tears it down. **It is a dry run unless you add `--confirm`**: the dry run only reads the
source instance's settings and prints the plan, including the teardown command. Creating the instance costs money
(about the source's hourly price: a few rupees an hour for a db.t4g.small) and needs the owner's OK. **Not run on AWS
yet** (Prompt 37 built and tested it against a fake AWS CLI: `scripts/ops/__tests__/restore-drill.test.ts`).

Needs: Git Bash (Windows) or bash, the AWS CLI v2 signed in as an operator (not the deploy role), Node 22, and for the
checks the Session Manager plugin and a release archive (`server-<sha>.tgz` from the deploy bucket). Staging must be
up (09:00 to 21:00 IST): the checks tunnel through an app server.

```sh
# 1. The plan (creates nothing) [not run]:
bash scripts/ops/restore-drill.sh staging
# 2. The drill, with the checks, deleting the copy at the end [not run]:
# the release the environment runs now (a newer one would report its own new migrations as missing):
sha="$(aws s3 cp s3://school-os-staging-deploy-<account id>/server/current - | tr -d '[:space:]')"
aws s3 cp "s3://school-os-staging-deploy-<account id>/server/server-$sha.tgz" .
bash scripts/ops/restore-drill.sh staging --verify "server-$sha.tgz" --teardown-after --confirm
# 3. From production (two flags on purpose; the source is only read) [not run]:
bash scripts/ops/restore-drill.sh production --verify server-<sha>.tgz --confirm --production-drill
# A point in time instead of the latest (UTC):
bash scripts/ops/restore-drill.sh staging --restore-time 2026-10-18T03:00:00Z --confirm
# Delete a drill copy left running (only a tagged school-os-<env>-drill-... instance can be deleted):
bash scripts/ops/restore-drill.sh staging --teardown school-os-staging-drill-20261018t030000z --confirm
```

What it does with `--confirm`:

1. Reads `school-os-<env>`'s class, subnet group, security groups and parameter group.
2. `aws rds restore-db-instance-to-point-in-time` to `school-os-<env>-drill-<UTC stamp>`: same class and network,
   single-AZ, not public, no deletion protection, IAM sign-in on, tagged `Purpose=restore-drill`, `DrillId`,
   `Environment`, `CreatedBy=restore-drill.sh`, `DeleteAfter=<tomorrow>`.
3. Waits until it is `available` (up to 90 minutes; it stops at once if the restore fails) and prints how long it
   took. The restore point T is the time you gave, or the latest restorable time it read just before the restore.
4. With `--verify`: opens two tunnels through an app server (the environment's own database-only tunnel to the
   source, and an operator-only one to the copy), mints IAM tokens for `migrator` and `app_user`, and runs the
   release's `dist/restore-verify.js` (below). The release's code gets the tokens in files, never AWS credentials.
5. Prints the times and the teardown command (or deletes the copy with `--teardown-after`). On any failure after
   the copy exists it prints the teardown command again. Exit codes: 1 a step failed, 2 refused, 3 staging is off
   (no app server to tunnel through), 4 the copy failed a check.

The tunnel to the copy uses AWS's own `AWS-StartPortForwardingSessionToRemoteHost` document: the copy has a new
endpoint, which the environment's database-only tunnel (`school-os-<env>-db-tunnel`, its destination fixed) cannot
reach. That document can forward to any host the app server reaches, so only an operator's role (SSO
AdministratorAccess) may start it; the deploy role cannot, and must never be given it. The checks connect read-only
(`default_transaction_read_only`) with a 60-second limit on each statement; on production, run the drill outside
07:30 to 16:30 all the same.

Write down: the restore point, "available after", "verified after", and every check's line, in
`docs/runbooks/drill-log.md`.

## The checks (`dist/restore-verify.js`, `server/src/ops/restore/verify.ts`)

| Check | Passes when |
| --- | --- |
| migrations | every migration of this release is applied, and none was changed |
| row-level security | RLS is enabled and forced on every school table that has policies (and always on students, guardians, staff, attendance marks, the ledger, fee accounts, the audit log); as many tables have policies as on the source |
| isolation probe | as `app_user`: no rows without a school set; the school with the most students sees its own students (so a policy that denies everything fails) and none of the next school's rows |
| reversals | every reversing ledger entry points at an entry of the same account |
| ledger up to T | the fee ledger is append-only, so its entries created up to the restore point T must equal the source's entries up to T exactly (count, sum, newest time), school by school |
| audit log up to T | the same for the append-only audit log |
| recovery point | the copy's newest write up to T (ledger, audit log, attendance registers) is within 5 minutes of the source's newest write up to T: data lost, however quiet the database was |
| row counts | per school and table, equal to the source when nothing was written since (a dump); reported otherwise |

## The local drill (`scripts/ops/restore-drill-local.sh`) [tested]

Proves the procedure and the checks on one machine: dumps a local database, restores it into a **fresh, separate**
Postgres 16 container sized like a db.t4g.small (2 CPUs, 2 GiB, `shared_buffers` 512 MB), runs the same checks, then
(`--corrupt`) damages a copy four ways and shows each is caught, and removes the container.

```sh
npm run server:build
bash scripts/ops/restore-drill-local.sh school_os_p37 --corrupt
```

Results, 18 October 2026, on a shared development laptop (Docker Desktop, other test suites running):

| Database | Dump | Restored after | Verified after | Damage caught |
| --- | --- | --- | --- | --- |
| dev (`school_os_p37`: the demo school and the usage/billing demo) | 2.0 MiB | 7.6 s | 14.4 s | all four |
| load test (10 synthetic schools, 12,000 students, 389k rows) | 10 MiB | 8.2 s to 29 s | 14.8 s to 50 s | all four |

The damage the local drill does, and what caught it: three ledger entries deleted from the middle (`ledger up to T`,
`row counts`), RLS switched off on students (`row-level security`, and the `isolation probe` saw 12,000 rows without a
school and another school's 1,200), the newest migration's record deleted (`migrations`), and the attendance marks
table emptied (`row counts`). One real bug was found this way and fixed before it mattered: Postgres keeps
microseconds and JavaScript milliseconds, so "up to T" first missed the newest rows and called a short copy identical.

## What the real RTO and RPO depend on

- **RPO:** RDS uploads the transaction log every 5 minutes, so "latest restorable time" is usually 5 minutes behind
  or less: the PRD's 5 minutes, at the edge. A restore to a chosen time T loses whatever was written after T.
- **RTO, restore:** RDS builds the copy from the last daily snapshot and replays the logs since. For a database this
  size (tens of MB to a few GB) that is typically 10 to 30 minutes, dominated by creating the instance, not the data.
  The local drill's seconds say nothing about that.
- **RTO, switching over:** pointing the app at the copy needs a Parameter Store change, an IAM change for the new
  instance and replacing the servers ([Database down](database-down.md)): another 15 to 30 minutes with a
  person who has done it before. That is why the drill should be run before it is needed.
- **The disaster copy** (Hyderabad) is up to a week old: restoring from it loses up to 7 days. It is for losing the
  Mumbai region, not for a bad day.

---

## Restoring files (documents)

Documents live at `schools/<school id>/...` in the files bucket, which is versioned. A deleted file has a "delete
marker" on top of its versions; an overwritten one has its older version underneath. **[not run]** (needs AWS):

```sh
bucket=school-os-production-files-<account id>
# 1. What versions exist under one school's (or one student's) prefix:
aws s3api list-object-versions --bucket "$bucket" --prefix "schools/<school id>/students/<student id>/" \
  --query '{versions: Versions[].[Key,VersionId,LastModified,IsLatest], deleted: DeleteMarkers[].[Key,VersionId,LastModified,IsLatest]}' \
  --output json
# 2a. Undelete one file: remove its delete marker (the version under it becomes current again):
aws s3api delete-object --bucket "$bucket" --key "<key>" --version-id "<the delete marker's VersionId>"
# 2b. Bring back an older version of a file that was overwritten: copy it on top (a new version, nothing lost):
aws s3api copy-object --bucket "$bucket" --key "<key>" --copy-source "$bucket/<key>?versionId=<old VersionId>"
```

Only the delete marker's id goes in 2a: deleting a real version's id destroys that version for good. Older versions
expire after 90 days in production (7 in staging), so a file deleted longer ago than that is gone.

**Escalate** before restoring files for a whole school: the database rows that point at them must agree.
