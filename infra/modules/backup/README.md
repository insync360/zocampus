# backup (production only)

A weekly snapshot of the RDS instance, copied to Hyderabad (`ap-south-2`) with AWS Backup. The data stays in India (spec section 11).

- **Plan:** every Saturday 21:00 UTC (Sunday 02:30 IST), snapshot into the `school-os-production-primary` vault in Mumbai (kept 2 days), then copy to `school-os-production-dr` in Hyderabad (kept 35 days, so the last 5 weekly copies).
- **Vaults** use the AWS-managed `aws/backup` key in each region. The copy is re-encrypted in Hyderabad, so no customer-managed KMS key ($1/month each) is needed.
- **Role:** `AWSBackupServiceRolePolicyForBackup` and `...ForRestores`, assumable by `backup.amazonaws.com`. **No `aws:SourceAccount` condition, on purpose:** it isn't confirmed that AWS Backup passes that key when it assumes the role, and a condition that silently breaks the weekly DR copy is worse than the confused-deputy risk. The role can only back up and restore, and only this account's plans reference it. The flow-logs and scheduler roles do keep the condition.

## Why AWS Backup and not RDS cross-region automated-backup replication

|                | AWS Backup weekly copy (chosen)                                    | RDS automated-backup replication                                                                                           |
| -------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| What is copied | One snapshot a week (incremental after the first)                  | Every snapshot **plus the continuous transaction log**                                                                     |
| Cadence        | Weekly, which is what the spec asks for                            | Continuous (point-in-time restore in Hyderabad)                                                                            |
| Cost driver    | Cross-region transfer $0.086/GB per copy + $0.095/GB-month storage | The same rates, applied to all the WAL as well. pg-boss writes a lot of WAL, so this grows with job volume, not data size. |
| Resources      | 2 vaults, a plan, a selection, a role (all free)                   | 1 resource, plus the destination's KMS key                                                                                 |

For a database of a few GB the weekly copy costs under $2 a month and is predictable. In-region recovery (5-minute RPO) is covered by RDS's own 7-day point-in-time recovery. The Hyderabad copy is the regional-disaster fallback, where a week of RPO is what the spec accepts. If a tighter cross-region RPO is wanted later, switch to `aws_db_instance_automated_backups_replication`.

**Restore drill** (spec section 12, before go-live and then quarterly): AWS Backup console → `school-os-production-dr` vault → recovery point → Restore, into a temporary instance; then delete it.

Outputs: `plan_id`, `primary_vault_name`, `dr_vault_arn`.
