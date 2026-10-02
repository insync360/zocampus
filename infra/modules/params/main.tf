locals {
  root = "/school-os/${var.environment}"

  # Everything under <root>/app/ is written into the server's environment file
  # by the instance deploy script (last path segment = variable name).
  app_params = merge({
    APP_ENV      = var.environment
    NODE_ENV     = "production"
    PORT         = tostring(var.app_port)
    AWS_REGION   = var.region
    FILES_BUCKET = var.files_bucket_name
    # No password here: the app's database password is a separate SecureString
    # (PGPASSWORD) added when the app_user role is created (Prompt 4).
    DATABASE_URL = "postgres://${var.app_db_user}@${var.db_address}:${var.db_port}/${var.db_name}?sslmode=require"
  }, var.extra_app_params)
}

resource "aws_ssm_parameter" "app" {
  for_each = local.app_params

  name  = "${local.root}/app/${each.key}"
  type  = "String"
  value = each.value
  tier  = "Standard"
}

# Secret header value that CloudFront sends to the ALB; the ALB listener
# rejects requests without it. Generated here, never committed.
resource "random_password" "origin_secret" {
  length  = 48
  special = false
}

resource "aws_ssm_parameter" "origin_secret" {
  name  = "${local.root}/infra/origin_secret"
  type  = "SecureString" # aws/ssm AWS-managed key: free
  value = random_password.origin_secret.result
  tier  = "Standard"
}

# Release pointer: the commit sha of the server build the instances should
# run. Written by the deploy workflow; Terraform only creates it.
resource "aws_ssm_parameter" "server_release" {
  name  = "${local.root}/infra/server_release"
  type  = "String"
  value = "none"
  tier  = "Standard"

  lifecycle {
    ignore_changes = [value]
  }
}

resource "aws_ssm_parameter" "db_master_secret_arn" {
  name  = "${local.root}/infra/db_master_secret_arn"
  type  = "String"
  value = var.db_master_secret_arn
  tier  = "Standard"
}
