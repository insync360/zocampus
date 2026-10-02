locals {
  name = "school-os-${var.environment}"
}

resource "aws_db_subnet_group" "this" {
  name       = local.name
  subnet_ids = var.private_subnet_ids

  tags = { Name = local.name }
}

resource "aws_security_group" "db" {
  name        = "${local.name}-db"
  description = "PostgreSQL: 5432 from the app servers only"
  vpc_id      = var.vpc_id

  tags = { Name = "${local.name}-db" }
}

resource "aws_vpc_security_group_ingress_rule" "db_from_app" {
  security_group_id            = aws_security_group.db.id
  description                  = "PostgreSQL from the app servers"
  referenced_security_group_id = var.app_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

# No egress rules: the database never initiates connections.

resource "aws_db_parameter_group" "this" {
  name        = "${local.name}-pg16"
  family      = "postgres16"
  description = "School OS ${var.environment} PostgreSQL 16"

  # Static parameter: RDS records it as pending-reboot, so declaring that avoids a permanent plan diff.
  parameter {
    name         = "rds.force_ssl"
    value        = "1"
    apply_method = "pending-reboot"
  }

  # Log statements slower than 1 s (to CloudWatch via the postgresql log export).
  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }

  parameter {
    name  = "log_lock_waits"
    value = "1"
  }

  lifecycle {
    create_before_destroy = true
  }
}

# RDS creates this log group on first export; we create it first so the
# retention is 14 days instead of "never expire".
resource "aws_cloudwatch_log_group" "postgresql" {
  count = var.export_postgresql_logs ? 1 : 0

  name              = "/aws/rds/instance/${local.name}/postgresql"
  retention_in_days = var.log_retention_days
}

resource "aws_db_instance" "this" {
  identifier = local.name

  engine         = "postgres"
  engine_version = var.engine_version
  # Minor upgrades are done deliberately (bump engine_version), so the plan never
  # fights an AWS-initiated upgrade.
  auto_minor_version_upgrade  = false
  allow_major_version_upgrade = false

  instance_class        = var.instance_class
  multi_az              = var.multi_az
  storage_type          = "gp3"
  allocated_storage     = var.allocated_storage_gb
  max_allocated_storage = var.max_allocated_storage_gb > var.allocated_storage_gb ? var.max_allocated_storage_gb : 0
  storage_encrypted     = true # AWS-managed KMS key (aws/rds)

  db_name  = var.db_name
  username = var.master_username
  # The master password is generated and kept by RDS in Secrets Manager. It is
  # never in Terraform state or in git.
  manage_master_user_password = true

  db_subnet_group_name   = aws_db_subnet_group.this.name
  vpc_security_group_ids = [aws_security_group.db.id]
  parameter_group_name   = aws_db_parameter_group.this.name
  publicly_accessible    = false
  port                   = 5432

  backup_retention_period  = var.backup_retention_days
  backup_window            = var.backup_window
  maintenance_window       = var.maintenance_window
  copy_tags_to_snapshot    = true
  delete_automated_backups = !var.deletion_protection

  deletion_protection       = var.deletion_protection
  skip_final_snapshot       = !var.final_snapshot
  final_snapshot_identifier = var.final_snapshot ? "${local.name}-final" : null

  performance_insights_enabled          = true
  performance_insights_retention_period = 7 # the free tier

  enabled_cloudwatch_logs_exports = var.export_postgresql_logs ? ["postgresql"] : []

  apply_immediately = var.apply_immediately

  tags = { Name = local.name }

  depends_on = [aws_cloudwatch_log_group.postgresql]
}
