# database

RDS PostgreSQL 16 in the private subnets.

- **Version** pinned to `16.15` (the newest 16.x in ap-south-1 on 3 Oct 2026, found with `aws rds describe-db-engine-versions`). `auto_minor_version_upgrade` is off so upgrades are deliberate: bump `engine_version`.
- **Storage:** gp3, encrypted with the AWS-managed KMS key (`aws/rds`, no key charge).
- **Network:** private subnets, not publicly accessible; its security group allows 5432 only from the app servers' security group, with no egress.
- **Backups:** 7-day automated backups (point-in-time recovery). The staging backup window must fall inside 09:00–21:00 IST, because the instance is stopped at night.
- **Deletion:** `deletion_protection` and `final_snapshot` are variables (on in production, off in staging).
- **Performance Insights:** on, at the free 7-day retention.
- **Parameters:** `rds.force_ssl = 1`, slow-statement logging at 1 s, lock-wait logging. The PostgreSQL log goes to CloudWatch with 14-day retention.

## Master password: Secrets Manager (`manage_master_user_password = true`)

RDS generates the master password, stores it in a Secrets Manager secret it manages, and can rotate it. **Cost: $0.40 per secret per month** (about ₹35) plus $0.05 per 10,000 API calls, so about $0.80/month for both environments.

The alternative was a `random_password` stored as an SSM SecureString (free). We chose Secrets Manager because the password then never appears in Terraform state, which anyone with state-bucket read access could otherwise read in plain text. For ₹70 a month across both environments that is worth it. The app does not use the master user: it connects as `app_user` (created by the migrations in Prompt 4), whose password goes in Parameter Store.

| Input                  | Default        | Staging                   | Production     |
| ---------------------- | -------------- | ------------------------- | -------------- |
| `instance_class`       | `db.t4g.micro` | `db.t4g.micro`            | `db.t4g.small` |
| `multi_az`             | `false`        | `false`                   | `false` (spec) |
| `allocated_storage_gb` | `20`           | `20`                      | `20`           |
| `deletion_protection`  | `true`         | `false`                   | `true`         |
| `final_snapshot`       | `true`         | `false`                   | `true`         |
| `backup_window` (UTC)  | `20:00-20:30`  | `06:30-07:00` (12:00 IST) | `20:00-20:30`  |

Outputs: `instance_id`, `instance_arn`, `address`, `port`, `db_name`, `master_username`, `master_user_secret_arn`, `security_group_id`.
