locals {
  name = "school-os-${var.environment}"
}

# Vaults use the AWS-managed aws/backup KMS key in each region (no key charge).
resource "aws_backup_vault" "primary" {
  name = "${local.name}-primary"
}

resource "aws_backup_vault" "dr" {
  provider = aws.dr

  name = "${local.name}-dr"
}

data "aws_iam_policy_document" "assume_backup" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["backup.amazonaws.com"]
    }
    # Deliberately no aws:SourceAccount condition: it isn't confirmed that AWS Backup sends it when assuming the
    # role, and a trust that silently blocks the weekly DR copy is worse than the confused-deputy risk here (the
    # role can only back up and restore, and only this account's plans reference it).
  }
}

resource "aws_iam_role" "backup" {
  name               = "${local.name}-backup"
  assume_role_policy = data.aws_iam_policy_document.assume_backup.json
}

resource "aws_iam_role_policy_attachment" "backup" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackup"
}

resource "aws_iam_role_policy_attachment" "restore" {
  role       = aws_iam_role.backup.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForRestores"
}

resource "aws_backup_plan" "weekly_dr" {
  name = "${local.name}-weekly-dr"

  rule {
    rule_name         = "weekly-snapshot-to-${var.dr_region}"
    target_vault_name = aws_backup_vault.primary.name
    schedule          = var.schedule_cron_utc
    start_window      = 60
    # Also bounds how long the snapshot may take; RDS snapshots of a small
    # database finish in minutes.
    completion_window = 360

    # The Mumbai copy is only a staging point for the cross-region copy: RDS's
    # own 7-day automated backups already cover point-in-time recovery there.
    lifecycle {
      delete_after = var.primary_retention_days
    }

    copy_action {
      destination_vault_arn = aws_backup_vault.dr.arn

      lifecycle {
        delete_after = var.dr_retention_days
      }
    }
  }
}

resource "aws_backup_selection" "db" {
  name         = "${local.name}-db"
  plan_id      = aws_backup_plan.weekly_dr.id
  iam_role_arn = aws_iam_role.backup.arn
  resources    = [var.db_instance_arn]
}
