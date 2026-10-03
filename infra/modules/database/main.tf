data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}
data "aws_region" "current" {}

locals {
  name = "school-os-${var.environment}"

  # rds-db:connect resources are arn:<partition>:rds-db:<region>:<account>:dbuser:<DbiResourceId>/<database user>.
  dbuser_arn_prefix = "arn:${data.aws_partition.current.partition}:rds-db:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:dbuser:${aws_db_instance.this.resource_id}"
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

  # The app servers (app_user) and the migrate step (migrator) sign in with RDS IAM tokens: no database password
  # exists for them anywhere. Roles granted rds_iam (migration 0002) can only sign in this way. Turning it on is an
  # online modification (no reboot); with apply_immediately = false (production) it waits for the maintenance window.
  iam_database_authentication_enabled = true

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

# The only way into the database from outside the VPC: an SSM port-forwarding session through an app server that can
# reach nothing but this instance's endpoint on 5432 (the destination is fixed here, not a parameter). The deploy
# workflow's migrate step and the first-migration operator use it (scripts/deploy/migrate-remote.sh); IAM grants
# ssm:StartSession on this document, never on the AWS-StartPortForwardingSessionToRemoteHost one, which can reach any
# host. TLS runs end to end through it, so the instance relays encrypted bytes only.
resource "aws_ssm_document" "db_tunnel" {
  name            = "${local.name}-db-tunnel"
  document_type   = "Session"
  document_format = "JSON"

  content = jsonencode({
    schemaVersion = "1.0"
    description   = "Port forwarding to the ${var.environment} database (${aws_db_instance.this.address}:5432) only"
    sessionType   = "Port"
    parameters = {
      localPortNumber = {
        type           = "String"
        description    = "Local port on the caller's machine"
        allowedPattern = "^([1-9][0-9]{0,4})$"
        default        = "15432"
      }
    }
    properties = {
      type            = "LocalPortForwarding"
      host            = aws_db_instance.this.address
      portNumber      = tostring(aws_db_instance.this.port)
      localPortNumber = "{{ localPortNumber }}"
    }
  })

  tags = { Name = "${local.name}-db-tunnel" }
}
