# database

RDS PostgreSQL 16 in the private subnets.

- **Version** pinned to `16.15` (the newest 16.x in ap-south-1 on 3 Oct 2026, found with `aws rds describe-db-engine-versions`). `auto_minor_version_upgrade` is off so upgrades are deliberate: bump `engine_version`.
- **Storage:** gp3, encrypted with the AWS-managed KMS key (`aws/rds`, no key charge).
- **Network:** private subnets, not publicly accessible; its security group allows 5432 only from the app servers' security group, with no egress.
- **Backups:** 7-day automated backups (point-in-time recovery). The staging backup window must fall inside 09:00–21:00 IST, because the instance is stopped at night.
- **Deletion:** `deletion_protection` and `final_snapshot` are variables (on in production, off in staging).
- **Performance Insights:** on, at the free 7-day retention.
- **Parameters:** `rds.force_ssl = 1`, slow-statement logging at 1 s, lock-wait logging. The PostgreSQL log goes to CloudWatch with 14-day retention.
- **IAM database authentication: on** (`iam_database_authentication_enabled`). `app_user`, `platform_app` and `migrator` are members of `rds_iam` (migration 0002), so they can sign in only with IAM tokens and have no passwords. Turning it on is an instance modification without a reboot (AWS documents it as not needing one; not observed here yet). With `apply_immediately = false` (production) it waits for the maintenance window, so apply it well ahead of the deploy that needs it.
- **The database tunnel:** an SSM Session document, `school-os-<env>-db-tunnel`, that port-forwards to this instance's endpoint on 5432 and nowhere else (the host is fixed in the document, not a parameter). The deploy role may start sessions only with this document (`modules/github-oidc`), never with `AWS-StartPortForwardingSessionToRemoteHost`. Used by `scripts/deploy/migrate-remote.sh`.

## Master password: Secrets Manager (`manage_master_user_password = true`)

RDS generates the master password, stores it in a Secrets Manager secret it manages, and can rotate it. **Cost: $0.40 per secret per month** (about ₹35) plus $0.05 per 10,000 API calls, so about $0.80/month for both environments.

The alternative was a `random_password` stored as an SSM SecureString (free). We chose Secrets Manager because the password then never appears in Terraform state, which anyone with state-bucket read access could otherwise read in plain text. For ₹70 a month across both environments that is worth it. The app does not use the master user: it signs in as `app_user` with IAM tokens. Only the first migration uses the master password, read by an operator with their own credentials (`docs/backend/deploy.md`, "The first migration"); neither the instance role nor the deploy role can read the secret.

| Input                  | Default        | Staging                   | Production     |
| ---------------------- | -------------- | ------------------------- | -------------- |
| `instance_class`       | `db.t4g.micro` | `db.t4g.micro`            | `db.t4g.small` |
| `multi_az`             | `false`        | `false`                   | `false` (spec) |
| `allocated_storage_gb` | `20`           | `20`                      | `20`           |
| `deletion_protection`  | `true`         | `false`                   | `true`         |
| `final_snapshot`       | `true`         | `false`                   | `true`         |
| `backup_window` (UTC)  | `20:00-20:30`  | `06:30-07:00` (12:00 IST) | `20:00-20:30`  |

Outputs: `instance_id`, `instance_arn`, `address`, `port`, `db_name`, `master_username`, `master_user_secret_arn`, `security_group_id`, `resource_id` (the `DbiResourceId`), `dbuser_arn_prefix` (append `/<user>` for `rds-db:connect`), `tunnel_document_name`, `tunnel_document_arn`.
