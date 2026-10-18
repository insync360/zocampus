# Database down

The database is one RDS PostgreSQL 16 instance per environment, `school-os-<env>`, in Mumbai, **single-AZ**
(`db_multi_az = false`: a standby would double its cost; a decision recorded in the spec). There is **no automatic
failover**: if the instance or its zone fails, RDS recovers it in place, or we restore to a new one.

## How you notice

- `/api/health/ready` answers 503 with `"database":"fail"` (while `/api/health` stays ok: the servers stay in service
  on purpose, so they come back by themselves when the database does).
- The API answers **503 "The service is busy right now"** with `Retry-After: 2` to anything that needs the database
  (since Prompt 37; before, these were 500s). The log says `database unavailable`. The app retries, and attendance
  marked during the outage waits in the phone's queue and goes out when the database is back.
- The `alb-5xx-rate` alarm fires after 10 minutes.

## How to check

1. The instance's state **[not run]**:
   ```sh
   aws rds describe-db-instances --region ap-south-1 --db-instance-identifier school-os-production \
     --query 'DBInstances[0].[DBInstanceStatus,PendingModifiedValues]' --output text
   aws rds describe-events --region ap-south-1 --source-type db-instance \
     --source-identifier school-os-production --duration 120 --query 'Events[].[Date,Message]' --output text
   ```
   `available` is normal. `rebooting`, `modifying`, `backing-up` (brief), `storage-full`, `stopped` (staging at night:
   [Staging office hours](staging-office-hours.md)), `failed`, `inaccessible-encryption-credentials` are not.
2. AWS Health Dashboard (console → Health) for an RDS or ap-south-1 event.
3. The weekly maintenance window is Mon 02:30 to 03:00 IST (production); a restart then is planned.

## What to do

| State | Do |
| --- | --- |
| `rebooting` / `modifying` / `backing-up` | Wait; it comes back by itself (usually under 5 minutes). Post a status notice if schools are affected. |
| `storage-full` | See [db-free-storage](alarms.md#db-free-storage-the-database-disk-is-filling). |
| `available`, but the API can't connect | The API's side: the security group, IAM sign-in (`28P01` in the logs: a token was refused), or the pool. Check the API log's `err` on `database unavailable` lines. If every server shows `timeout exceeded when trying to connect` and the database's CPU is pegged: [database busy](alarms.md#db-cpu-and-db-connections-the-database-is-busy). |
| stuck: not `available` 20 minutes after an event, or `failed` | Reboot it once **[not run]**: `aws rds reboot-db-instance --region ap-south-1 --db-instance-identifier school-os-production`. If that does not bring it back within 15 minutes, **restore to a new instance** ([Restore](restore.md), "A real restore") and point the app at it. |

Recovery targets (PRD): at most **5 minutes of lost data**, recovery in **about 1 hour** for a database restore.

## Pointing the app at a restored instance

Only after the owner agreed, and the restored copy passed every check ([Restore](restore.md), "A real restore"):

1. Make the copy the managed instance (a developer with the owner): either rename the old instance out of the way
   and the copy to `school-os-production` (RDS → Modify → instance identifier; a rename changes the endpoint), or
   `terraform import` the copy. Either way the app servers' IAM role then needs `rds-db:connect` on the copy (its
   DbiResourceId differs: `infra/modules/compute` `db_connect_arns`): a Terraform change.
2. Set `/school-os/production/app/DB_HOST` to the copy's endpoint **as it is after step 1** (Parameter Store). The
   servers read it at boot.
3. Replace the servers with an instance refresh only, not a deploy (see step 4) **[not run]**:
   `aws autoscaling start-instance-refresh --region ap-south-1 --auto-scaling-group-name school-os-production-app`.
4. The database-only SSM tunnel (`school-os-production-db-tunnel`) has the **old** endpoint fixed in it, and so do
   the deploy's Migrate step and the drills that use it: until Terraform manages the new instance (step 2), they
   still reach the old one. Don't deploy until that is done.

**Escalate** to the owner and the developer before step 1: changing which database production uses is the most
consequential thing in these runbooks.

## Prevention and decisions

- Multi-AZ (a standby in a second zone, automatic failover in about 1 to 2 minutes) roughly doubles the database's
  cost. With 10 schools the PRD's "about 1 hour" restore is the agreed fallback. Revisit before more schools.
