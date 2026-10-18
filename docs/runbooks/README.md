# Runbooks

What to do when something goes wrong, written for whoever is on call at 8 am on a school day. Start with
**[The first 15 minutes](first-15-minutes.md)**. Every runbook has the same shape: what it means, how to check, what
to do, when to escalate.

Who to call: **[On-call contacts](contacts.md)** (fill these in before the first school goes live).

## When an alarm emails you

| Alarm (subject line contains) | Runbook |
| --- | --- |
| `alb-5xx-rate` | [Alarms: errors](alarms.md#alb-5xx-rate-api-errors) |
| `api-latency-p95` | [Alarms: slow API](alarms.md#api-latency-p95-the-api-is-slow) |
| `unhealthy-hosts` | [Alarms: a server failing its health check](alarms.md#unhealthy-hosts-a-server-is-failing-its-health-check) |
| `no-healthy-hosts` | [Alarms: the API is down](alarms.md#no-healthy-hosts-the-api-is-down) |
| `app-cpu`, `app-memory` | [Alarms: app servers busy](alarms.md#app-cpu-and-app-memory-the-app-servers-are-busy) |
| `db-cpu`, `db-connections` | [Alarms: database busy](alarms.md#db-cpu-and-db-connections-the-database-is-busy) |
| `db-free-storage` | [Alarms: database disk](alarms.md#db-free-storage-the-database-disk-is-filling) |
| `office-hours-schedule-errors` (staging) | [Staging office hours](staging-office-hours.md) |

## When something is reported

| Symptom | Runbook |
| --- | --- |
| Nobody can open the app, or every page errors | [The first 15 minutes](first-15-minutes.md), then [Database down](database-down.md) or [A server lost](server-failover.md) |
| A deploy went wrong, or you need to undo one | [Deploy and rollback](deploy-and-rollback.md) |
| A migration failed or broke something | [A bad migration](bad-migration.md) |
| Data is lost or wrong and must come back from a backup | [Restore](restore.md) (database and files) |
| A school, or one person, cannot sign in | [A school locked out](school-locked-out.md) |
| Parents paid online but it does not show | [Payment webhook backlog](payment-webhook-backlog.md) |
| Codes, SMS, WhatsApp or emails are not arriving | [Message provider outage](messaging-outage.md) |
| Someone may have seen another school's or another family's data | [Suspected data leak](data-leak.md) |
| "Not secure", certificate or address errors | [Certificates and DNS](certificates-dns.md) |
| The AWS bill jumped | [Cost spike](cost-spike.md) |
| The app shows an old version, or "Update" does nothing | [Old version / update stuck](app-old-version.md) |
| Staging is off, or stayed on overnight | [Staging office hours](staging-office-hours.md) |
| The year rollover went wrong, or a school rolled over too early | [Year rollover](year-rollover.md) |
| A school is leaving (export, deletion, certificate) | [Offboarding](offboarding.md) (Prompt 35) |

## Drills (Prompt 37)

| Drill | Runbook | Target (docs/PRD.md) |
| --- | --- | --- |
| 8 am load test | [Load test](load-test.md) | 300 registers in 15 minutes with 3,000 people online |
| Database restore | [Restore](restore.md) | about 1 hour; at most 5 minutes of data lost |
| Server failover | [A server lost](server-failover.md) | 15 minutes; no failed requests beyond retries |
| Release rollback | [Deploy and rollback](deploy-and-rollback.md) | under 10 minutes |

Run the restore drill every quarter (PRD), and the load test before each new school goes live.

## Related

- DPDP (Prompt 35): [Breach notification](breach-notification.md) (the legal steps after a suspected leak; start
  with [Suspected data leak](data-leak.md)) and [Offboarding](offboarding.md).
- How deploys work: `docs/backend/deploy.md`. Infrastructure: `infra/README.md`.

## About the commands here

Each command is marked:

- **[tested]**: run on a development machine while writing this (Prompt 37, October 2026), against local Docker
  copies, and it worked as shown.
- **[not run]**: needs the real AWS account, so it could not be run while writing this. It is a standard AWS CLI v2
  command with our resource names (`school-os-<environment>-...`, from `infra/`); check its output makes sense the
  first time you use it, and fix this page if it does not.

Every AWS command assumes you have signed in: `aws sso login` (or the profile you were given), region `ap-south-1`.
Replace `production` with `staging` where you mean staging.
