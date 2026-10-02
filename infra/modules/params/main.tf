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
    # Proxies that append to X-Forwarded-For in front of the app: CloudFront (VPC origin), then the internal ALB.
    # The API reads the client IP from that position (rate limits) and refuses to start in production without it.
    TRUSTED_PROXY_HOPS = "2"
  }, var.extra_app_params)
}

resource "aws_ssm_parameter" "app" {
  for_each = local.app_params

  name  = "${local.root}/app/${each.key}"
  type  = "String"
  value = each.value
  tier  = "Standard"
}

resource "aws_ssm_parameter" "db_master_secret_arn" {
  name  = "${local.root}/infra/db_master_secret_arn"
  type  = "String"
  value = var.db_master_secret_arn
  tier  = "Standard"
}
