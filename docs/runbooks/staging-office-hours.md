# Staging office hours

Staging runs **09:00 to 21:00 IST** to save money (`infra/modules/scheduler`):

| When (IST) | What | How |
| --- | --- | --- |
| 08:45 | the database starts | EventBridge Scheduler `db-start` (group `school-os-staging-office-hours`) |
| 09:00 | 1 app server starts | Auto Scaling scheduled action `office-hours-start` (desired 1) |
| 21:00 | the app server stops | scheduled action `office-hours-stop` (desired 0) |
| 21:00 | the database stops | Scheduler `db-stop` |

Outside those hours `https://staging.zocampus.in` shows the app but every API call fails, deploys can't migrate
(the Migrate step needs a running server to tunnel through) and `seed-remote.sh`, `migrate-remote.sh` and the drills
exit 3 ("no running app server"). That is expected. **RDS starts a stopped database by itself after 7 days**; the
21:00 schedule stops it again that night.

## The `office-hours-schedule-errors` alarm

A start or stop failed after 3 retries, or was dropped. **[not run]**

```sh
aws scheduler list-schedules --region ap-south-1 --group-name school-os-staging-office-hours \
  --query 'Schedules[].[Name,State]' --output text
aws rds describe-db-instances --region ap-south-1 --db-instance-identifier school-os-staging \
  --query 'DBInstances[0].DBInstanceStatus' --output text
```

- The database **didn't stop** (still `available` after 21:15): stop it by hand, or leave it until tomorrow (it
  costs a night of a db.t4g.micro): `aws rds stop-db-instance --region ap-south-1 --db-instance-identifier school-os-staging`.
- It **didn't start** (still `stopped` at 09:00): start it, then the server comes up by itself:
  `aws rds start-db-instance --region ap-south-1 --db-instance-identifier school-os-staging`.
- A stop fails while a backup or modification is running (`InvalidDBInstanceState`): it is retried at the next 21:00.

## Using staging outside office hours

Start it, use it, and stop it again (or leave it for the 21:00 stop) **[not run]**:

```sh
aws rds start-db-instance --region ap-south-1 --db-instance-identifier school-os-staging
aws rds wait db-instance-available --region ap-south-1 --db-instance-identifier school-os-staging
aws autoscaling set-desired-capacity --region ap-south-1 --auto-scaling-group-name school-os-staging-app --desired-capacity 1
# ...and afterwards:
aws autoscaling set-desired-capacity --region ap-south-1 --auto-scaling-group-name school-os-staging-app --desired-capacity 0
aws rds stop-db-instance --region ap-south-1 --db-instance-identifier school-os-staging
```

Start the database first: a server that boots while the database is stopped stays up (its health check doesn't need
the database), but `/api/health/ready` fails until the database is available.
