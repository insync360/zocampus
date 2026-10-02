# scheduler (staging only)

Runs staging only during office hours, 09:00–21:00 IST. Every schedule is written in **Asia/Kolkata** time.

| What              | Mechanism                                              | Time (IST) | Action                                                                    |
| ----------------- | ------------------------------------------------------ | ---------- | ------------------------------------------------------------------------- |
| Database start    | EventBridge Scheduler `db-start`, `cron(45 8 * * ? *)` | 08:45      | `rds:StartDBInstance` (takes about 5–10 min, so it starts before the app) |
| App servers start | ASG scheduled action `office-hours-start`, `0 9 * * *` | 09:00      | desired capacity 1 (min 0, max 2)                                         |
| App servers stop  | ASG scheduled action `office-hours-stop`, `0 21 * * *` | 21:00      | desired capacity 0                                                        |
| Database stop     | EventBridge Scheduler `db-stop`, `cron(0 21 * * ? *)`  | 21:00      | `rds:StopDBInstance`                                                      |

## No drift at night

- The ASG's start and stop are native **ASG scheduled actions**, which need no IAM role. They change only the **desired capacity**; min stays 0 and max stays 2.
- In staging, Terraform does not manage desired capacity (`asg_desired_capacity = null`). `min_size` and `max_size` match what the actions set.
- So a plan at 23:00 shows no changes, and an apply never starts an instance early. This replaces the earlier design, which ignored `desired_capacity` and set `min_size` from EventBridge, and so drifted every night.
- Production has no scheduler. There Terraform manages desired capacity fully and nothing else changes it.
- **One consequence:** the first apply of staging creates the ASG with desired = min = 0, so no instance runs until the next 09:00 IST start.

## Database (EventBridge Scheduler)

- RDS has no native schedule, so the database uses EventBridge Scheduler's universal targets.
- The role can be assumed only by `scheduler.amazonaws.com` from this account (`aws:SourceAccount`), and may only stop and start this one DB instance.
- If an action fails, the scheduler retries it 3 times.
- **Alarm:** `school-os-staging-office-hours-schedule-errors` fires on `AWS/Scheduler` `TargetErrorCount` + `InvocationDroppedCount` for the schedule group, and emails the alarm topic. Otherwise a failed stop would leave the database up all night without anyone knowing.
- ASG scheduled-action failures show in the ASG's activity history. There is no metric for them to alarm on.
- RDS restarts a stopped instance by itself after 7 days. That never matters here, because the schedule starts it every morning.

**Cost:** about $0.20/month for the alarm (2 metrics). EventBridge Scheduler's 14 million free invocations a month cover about 60 runs.

Outputs: `schedule_group_name`, `role_arn`.
