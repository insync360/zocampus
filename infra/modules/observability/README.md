# observability

CloudWatch log groups, an SNS alarm topic with email subscriptions, and the alarms.

- **Log groups** (14-day retention): `/school-os/<env>/app` (the server's stdout/stderr, shipped by the CloudWatch agent) and `/school-os/<env>/system` (bootstrap and deploy logs). The RDS PostgreSQL log group is in `modules/database`.
- **SNS topic** `school-os-<env>-alarms`. Each address in `alarm_emails` gets a subscription. **AWS sends a confirmation email that must be clicked** before any alarm is delivered; until then the subscription shows "PendingConfirmation".
- **Alarms** (each notifies on ALARM and on OK):

| Alarm                           | Metric                            | Fires when                                                       |
| ------------------------------- | --------------------------------- | ---------------------------------------------------------------- |
| `alb-5xx-rate`                  | (target 5xx + ALB 5xx) / requests | > 5% for 2 × 5 min, ignoring periods with fewer than 20 requests |
| `api-latency-p95`               | ALB `TargetResponseTime` p95      | > 1.5 s for 3 × 5 min                                            |
| `unhealthy-hosts`               | `UnHealthyHostCount`              | > 0 for 3 × 1 min                                                |
| `no-healthy-hosts` (production) | `HealthyHostCount`                | < 1 for 2 × 1 min (missing data counts as breaching)             |
| `app-cpu`                       | EC2 `CPUUtilization` by ASG       | > 80% for 3 × 5 min                                              |
| `app-memory`                    | CWAgent `mem_used_percent` by ASG | > 85% for 3 × 5 min                                              |
| `db-cpu`                        | RDS `CPUUtilization`              | > 80% for 3 × 5 min                                              |
| `db-free-storage`               | RDS `FreeStorageSpace`            | < 2 GB                                                           |
| `db-connections`                | RDS `DatabaseConnections`         | > threshold (staging 80, production 180)                         |

Missing data is "not breaching" everywhere except `no-healthy-hosts`, so the staging night shutdown doesn't page anyone. The tighter 8:00–9:30 am school-day alarms (spec section 12) come with the load test (Prompt 37).

Cost: $0.10 per standard alarm metric per month (the 5xx alarm uses 3 metrics), so about $1.10 per environment, plus about 3 agent custom metrics at $0.30 each.

Outputs: `app_log_group_name`, `system_log_group_name`, `alarm_topic_arn`.
