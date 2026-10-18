# Alarms

Every alarm `infra/modules/observability` (and `infra/modules/scheduler`) creates, what it means and what to do. They
email the addresses in `alarm_emails` (`infra/envs/<env>/terraform.tfvars`) through the SNS topic
`school-os-<env>-alarms`, once when they go into ALARM and once when they recover (OK). Names are
`school-os-<env>-<alarm>`.

Useful in all of them **[not run]**:

```sh
# What is firing, and why:
aws cloudwatch describe-alarms --region ap-south-1 --alarm-name-prefix school-os-production \
  --state-value ALARM --query 'MetricAlarms[].[AlarmName,StateReason]' --output text
# The app servers and their health behind the load balancer:
aws autoscaling describe-auto-scaling-groups --region ap-south-1 --auto-scaling-group-names school-os-production-app \
  --query 'AutoScalingGroups[0].Instances[].[InstanceId,LifecycleState,HealthStatus]' --output text
aws elbv2 describe-target-health --region ap-south-1 --target-group-arn "$(aws elbv2 describe-target-groups \
  --region ap-south-1 --names school-os-production-app --query 'TargetGroups[0].TargetGroupArn' --output text)" \
  --query 'TargetHealthDescriptions[].[Target.Id,TargetHealth.State,TargetHealth.Reason]' --output text
# The last 15 minutes of the API's errors:
aws logs tail /school-os/production/app --region ap-south-1 --since 15m --filter-pattern '{ $.level = "error" }'
```

---

## alb-5xx-rate (API errors)

**What it means.** More than 5% of API requests failed with a 5xx (from the servers or the load balancer itself) for
10 minutes. Quiet periods (fewer than 20 requests in 5 minutes) never fire it.

**How to check.**
1. Read the errors (the `aws logs tail` above). Look at `msg`:
   - `database unavailable`: the database could not be reached or had no free connection within 2 seconds. People
     got "busy, try again" (503 with `Retry-After: 2`), and the app and the attendance queue retry by themselves.
     Go to [db-cpu / db-connections](#db-cpu-and-db-connections-the-database-is-busy), or
     [Database down](database-down.md) if `/api/health/ready` says `"database":"fail"`.
   - `unhandled error`: a bug. Same path again and again after a deploy means the deploy.
2. Was there a deploy in the last hour ([first 15 minutes](first-15-minutes.md), step 6)?

**What to do.**
- After a deploy: **roll it back** ([Deploy and rollback](deploy-and-rollback.md)).
- `database unavailable` only, and the database is fine (`/api/health/ready` ok): a burst. If it lasts more than
  10 minutes, follow [database busy](#db-cpu-and-db-connections-the-database-is-busy).
- 502/504 from the load balancer with healthy-looking logs: a server is dying; see
  [unhealthy-hosts](#unhealthy-hosts-a-server-is-failing-its-health-check).

**Escalate** if it is still firing 15 minutes after a rollback, or at once between 7:30 and 10:00 on a school day.

## api-latency-p95 (the API is slow)

**What it means.** For 15 minutes, 5% of API requests took longer than 1.5 s at the load balancer. The load test's
budget is 0.5 s ([load-test.md](load-test.md)), so this is three times worse than planned.

**How to check.**
1. Database CPU and connections in the console (RDS → `school-os-production` → Monitoring), or the `db-cpu` alarm.
2. Performance Insights (RDS console → the instance → Performance Insights) shows the slowest queries of the last
   hour. Statements slower than 1 s are also in the log group `/aws/rds/instance/school-os-production/postgresql`.
3. App server CPU (the `app-cpu` alarm, or EC2 → Auto Scaling groups → `school-os-production-app` → Monitoring).

**What to do.**
- One new slow query after a deploy: roll back.
- Database CPU high with no deploy: [database busy](#db-cpu-and-db-connections-the-database-is-busy).
- App CPU high: [app servers busy](#app-cpu-and-app-memory-the-app-servers-are-busy).

**Escalate** if p95 stays above 1.5 s through 8 to 9 am: teachers are marking attendance.

## unhealthy-hosts (a server is failing its health check)

**What it means.** For 3 minutes at least one app server has failed `GET /api/health` (every 15 s, 3 failures in a
row). `/api/health` depends on nothing but the server process, so this is the server itself: crashed, stuck, out of
memory, or a deploy whose new build does not start.

**How to check.** The `describe-target-health` command above shows which one and why
(`Target.Timeout`, `Target.FailedHealthChecks`, `Target.ResponseCodeMismatch`). The server's own log: Systems Manager →
Session Manager → start a session to that instance, then **[not run]**:

```sh
sudo systemctl status school-os --no-pager
sudo tail -n 100 /var/log/school-os/app.log
```

A 503 with `auth_key_missing` in the body: the server is missing an `AUTH_SECRET` key that enrolled authenticators
need (`server/README.md`, "Sign-in"): a configuration problem, not a crash.

**What to do.**
- During an instance refresh (a deploy): wait. The refresh replaces it, and if the new build never gets healthy the
  deploy rolls itself back (`docs/backend/deploy.md`, "When a rollout fails").
- Otherwise the Auto Scaling group replaces an unhealthy server by itself within a few minutes (it uses the load
  balancer's checks). To replace it at once **[not run]**:
  ```sh
  aws autoscaling terminate-instance-in-auto-scaling-group --region ap-south-1 \
    --instance-id <i-...> --no-should-decrement-desired-capacity
  ```
  See [A server lost](server-failover.md).

**Escalate** if a replacement also goes unhealthy (it is the build or the configuration, not the machine).

## no-healthy-hosts (the API is down)

**What it means.** Production only. For 2 minutes no app server was healthy: **every request fails**. (Staging has
no such alarm: it has no servers at night on purpose.)

**What to do, now.**
1. [The first 15 minutes](first-15-minutes.md), steps 1 to 6.
2. If a deploy is in progress or just finished: roll back.
3. Otherwise [A server lost](server-failover.md), "Both servers are down".

**Escalate** immediately.

## app-cpu and app-memory (the app servers are busy)

**What it means.** The app servers' average CPU above 80%, or their memory above 85% (the CloudWatch agent's
`mem_used_percent`), for 15 minutes. The servers are t4g.small (2 vCPU, burstable, 2 GiB): in production
`cpu_credits = "unlimited"`, so a busy morning bills extra CPU rather than slowing down; staging is `standard` and
slows down instead.

**How to check.** Is it every server or one? (EC2 console → the instances → Monitoring.) One server: that server
(see unhealthy-hosts). All: load. Sign-ins are the heaviest requests (each password check is about 0.1 s of a CPU
core): a wave of staff sign-ins at 7:45 shows here ([load-test.md](load-test.md), "Sign-in burst").

**What to do.**
- Memory climbing steadily on one server: replace it (above) and report it as a possible leak.
- Load: add a server for the morning **[not run]** (production allows up to 4):
  ```sh
  aws autoscaling set-desired-capacity --region ap-south-1 --auto-scaling-group-name school-os-production-app \
    --desired-capacity 3
  ```
  Each new server needs about 3 to 5 minutes to boot and pass its checks. Put it back to 2 after the peak
  (`--desired-capacity 2`); the next `terraform apply` would also set it back.

**Escalate** if it happens every morning: the instance size needs a decision ([load-test.md](load-test.md)).

## db-cpu and db-connections (the database is busy)

**What it means.** `db-cpu`: the database's CPU above 80% for 15 minutes. `db-connections`: more than 180 connections
in production (80 in staging) for 10 minutes. Each API server keeps at most 18 (10 for requests, 4 for jobs, 3 for the
platform console, 1 for its readiness check), so 2 servers use about 36 and 4 during a deploy about 72. Far more than
that means something else is connected, or connections are leaking.

**How to check.**
1. RDS → `school-os-production` → Performance Insights: the top statements and what they wait on.
   `IO:WALSync` / `LWLock:WALWrite` at the top means writes waiting for the disk.
2. Who is connected: Performance Insights → "Database load" sliced by **Application** (and by User). The API's
   connections are named `school-os-api`, `school-os-health`, `school-os-platform` and `school-os-jobs` (pg-boss);
   `school-os-migrate`, `school-os-seed`, `school-os-platform-owner`, `school-os-load-seed` and
   `school-os-restore-verify` are the operators' tools. Anything else is
   someone's manual session.
3. In the API log, `database unavailable` lines mean people are already being asked to retry.

**What to do.**
- A long-running statement from someone's manual session: ask them to stop it. (Cancelling another role's query
  needs the RDS master user; escalate rather than doing it alone.)
- During the morning peak with no single culprit: the database is too small for the load. Short term, nothing to do
  but ride it out (requests are retried); the decision is the instance size ([load-test.md](load-test.md),
  "What a staging run needs"). Changing the instance class restarts the database: never between 7:30 and 10:00.

**Escalate** if CPU stays above 80% through the peak, or connections keep climbing.

## db-free-storage (the database disk is filling)

**What it means.** Less than 2 GB free. Production has 20 GB that grows by itself up to 100 GB
(`db_max_allocated_storage_gb`); staging has a fixed 20 GB. A database that runs out of disk stops accepting writes.

**What to do.**
- Production: storage autoscaling should add space within minutes. If the alarm stays, check the RDS console's
  "Storage" and the log group for "could not extend file".
- Staging: grow it by changing `db_allocated_storage_gb` in `infra/envs/staging/terraform.tfvars` and applying
  (needs the owner's OK: it is an infrastructure change).
- Never delete rows to make room: the fee ledger and the audit log are append-only on purpose.

**Escalate** at once if writes are failing.

## office-hours-schedule-errors (staging only)

**What it means.** EventBridge Scheduler failed to start or stop staging's database. See
[Staging office hours](staging-office-hours.md).
