# School OS environment root module. infra/envs/staging/main.tf and
# infra/envs/production/main.tf are identical; the environments differ only in
# terraform.tfvars. Keep them in sync (CI can diff them).

locals {
  tags = {
    Project     = "school-os"
    Environment = var.environment
    ManagedBy   = "terraform"
  }

  # Where the app is: the attached domain, else the CloudFront domain.
  app_base_url = var.attach_domain && var.domain_name != null ? "https://${var.domain_name}" : "https://${module.edge.cloudfront_domain_name}"
  # Every origin the app is served from: the app, the school subdomains the distribution serves once a domain is
  # attached (modules/edge aliases: exactly one label under the domain), and the *.cloudfront.net name, which keeps
  # working after a domain is attached. Used for the API's Origin checks (APP_ORIGINS, where the server matches
  # https://*.<domain> as one DNS label: server/src/http/origins.ts) and the files bucket's CORS rule.
  app_origins = distinct(concat(
    [local.app_base_url],
    var.attach_domain && var.domain_name != null ? ["https://*.${var.domain_name}"] : [],
    ["https://${module.edge.cloudfront_domain_name}"],
  ))
}

module "network" {
  source = "../../modules/network"

  environment      = var.environment
  vpc_cidr         = var.vpc_cidr
  azs              = var.azs
  app_port         = var.app_port
  enable_flow_logs = var.enable_flow_logs
}

module "storage" {
  source = "../../modules/storage"

  environment                   = var.environment
  force_destroy                 = var.storage_force_destroy
  files_expire_after_days       = var.files_expire_after_days
  files_noncurrent_version_days = var.files_noncurrent_version_days
  # Documents (Prompt 9): browsers PUT to presigned URLs on the files bucket from the app's origin(s).
  files_cors_enabled         = var.enable_document_store
  files_cors_allowed_origins = var.enable_document_store ? local.app_origins : []
}

module "database" {
  source = "../../modules/database"

  environment              = var.environment
  vpc_id                   = module.network.vpc_id
  private_subnet_ids       = module.network.private_subnet_ids
  app_security_group_id    = module.network.app_security_group_id
  engine_version           = var.db_engine_version
  instance_class           = var.db_instance_class
  multi_az                 = var.db_multi_az
  allocated_storage_gb     = var.db_allocated_storage_gb
  max_allocated_storage_gb = var.db_max_allocated_storage_gb
  deletion_protection      = var.db_deletion_protection
  final_snapshot           = var.db_final_snapshot
  backup_window            = var.db_backup_window
  maintenance_window       = var.db_maintenance_window
  apply_immediately        = var.db_apply_immediately
}

module "params" {
  source = "../../modules/params"

  environment          = var.environment
  region               = var.region
  app_port             = var.app_port
  files_bucket_name    = module.storage.files_bucket_name
  db_address           = module.database.address
  db_port              = module.database.port
  db_name              = module.database.db_name
  db_master_secret_arn = module.database.master_user_secret_arn
  # The platform console (Prompt 7) signs in as platform_app.
  platform_db_user = "platform_app"

  ip_hash_secret_version = var.ip_hash_secret_version

  # Sign-in (Prompt 5).
  auth_secret_version = var.auth_secret_version
  school_resolution   = var.school_resolution
  school_base_domain  = var.school_base_domain
  default_school      = var.default_school
  # Invite links point here when schools have no addresses of their own.
  app_base_url          = local.app_base_url
  app_origins           = local.app_origins
  trust_forwarded_host  = module.edge.forwards_viewer_host
  auth_log_codes        = var.auth_log_codes
  create_demo_password  = var.create_demo_password
  demo_password_version = var.demo_password_version

  # Documents (Prompt 9).
  file_store_s3 = var.enable_document_store

  # "Write with AI".
  ai_model = var.ai_model

  # Native app push.
  fcm_project_id = var.fcm_project_id

  # WhatsApp sign-in codes and (staging) the outbound allowlist.
  whatsapp_phone_number_id = var.whatsapp_phone_number_id
  outbound_allowlist       = var.outbound_allowlist

  # Web push (Prompt 15): on when vapid_public_key is set in tfvars; the private key comes from TF_VAR_vapid_private_key.
  vapid_public_key  = var.vapid_public_key
  vapid_subject     = var.vapid_subject
  vapid_private_key = var.vapid_private_key
  vapid_key_version = var.vapid_key_version
}

module "edge" {
  source = "../../modules/edge"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  environment                     = var.environment
  vpc_id                          = module.network.vpc_id
  private_subnet_ids              = module.network.private_subnet_ids
  alb_security_group_id           = module.network.alb_security_group_id
  app_port                        = var.app_port
  app_bucket_name                 = module.storage.app_bucket_name
  app_bucket_arn                  = module.storage.app_bucket_arn
  app_bucket_regional_domain_name = module.storage.app_bucket_regional_domain_name
  noindex                         = var.noindex
  alb_deletion_protection         = var.alb_deletion_protection
  domain_name                     = var.domain_name
  # The bare domain's front page goes to the landing page on www (owner, 15 Dec 2026); /platform, school sign-in and
  # /.well-known on the bare domain are unchanged.
  root_redirect_url = var.domain_name == null ? null : "https://www.${var.domain_name}/"
  attach_domain     = var.attach_domain
  dns_zone_name     = var.dns_zone_name
  # Prompt 36 (needs the owner's OK): the app's full CSP as a CloudFront header, naming this environment's files bucket.
  app_csp_files_origin = var.enable_app_csp_header ? "https://${module.storage.files_bucket_name}.s3.${var.region}.amazonaws.com" : null
}

module "observability" {
  source = "../../modules/observability"

  environment               = var.environment
  alarm_emails              = var.alarm_emails
  alb_arn_suffix            = module.edge.alb_arn_suffix
  target_group_arn_suffix   = module.edge.target_group_arn_suffix
  asg_name                  = module.compute.asg_name
  db_instance_id            = module.database.instance_id
  alarm_on_no_healthy_hosts = var.alarm_on_no_healthy_hosts
  db_connections_max        = var.db_connections_alarm
}

module "compute" {
  source = "../../modules/compute"

  environment           = var.environment
  subnet_ids            = module.network.public_subnet_ids
  app_security_group_id = module.network.app_security_group_id
  target_group_arns     = [module.edge.target_group_arn]
  app_port              = var.app_port
  instance_type         = var.instance_type
  ami_id                = var.ami_id
  use_latest_ami        = var.use_latest_ami
  cpu_credits           = var.cpu_credits
  min_size              = var.asg_min_size
  max_size              = var.asg_max_size
  desired_capacity      = var.asg_desired_capacity
  refresh_min_healthy   = var.refresh_min_healthy_percentage
  refresh_max_healthy   = var.refresh_max_healthy_percentage
  deploy_bucket_name    = module.storage.deploy_bucket_name
  deploy_bucket_arn     = module.storage.deploy_bucket_arn
  files_bucket_arn      = module.storage.files_bucket_arn
  files_documents_only  = var.enable_document_store
  # Prompt 35's offboarding deletes a school's files (needs the owner's OK; Prompt 36 report).
  files_school_deletion = var.enable_document_store && var.enable_school_file_deletion
  ai_model              = var.ai_model
  app_log_group_name    = module.observability.app_log_group_name
  system_log_group_name = module.observability.system_log_group_name
  tags                  = local.tags
  # The API signs in as app_user (school requests) and platform_app (/api/platform/*, Prompt 7) with IAM tokens;
  # migrator never (the migrate step runs from the deploy workflow).
  db_connect_arns = [
    "${module.database.dbuser_arn_prefix}/app_user",
    "${module.database.dbuser_arn_prefix}/platform_app",
  ]
}

module "scheduler" {
  source = "../../modules/scheduler"
  count  = var.enable_office_hours_schedule ? 1 : 0

  environment               = var.environment
  asg_name                  = module.compute.asg_name
  asg_min_size              = var.asg_min_size
  asg_max_size              = var.asg_max_size
  asg_office_hours_capacity = var.asg_office_hours_capacity
  db_instance_id            = module.database.instance_id
  db_instance_arn           = module.database.instance_arn
  alarm_topic_arn           = module.observability.alarm_topic_arn
}

module "backup" {
  source = "../../modules/backup"
  count  = var.enable_dr_backup ? 1 : 0
  providers = {
    aws    = aws
    aws.dr = aws.dr
  }

  environment     = var.environment
  db_instance_arn = module.database.instance_arn
  dr_region       = var.dr_region
}

module "email" {
  source = "../../modules/email"

  domain_name        = var.ses_domain_name
  dmarc_report_email = var.dmarc_report_email
}

# One GitHub Actions deploy role for this environment, trusted only by jobs in
# the GitHub environment of the same name (repo:insync360/zocampus:environment:<env>).
# The OIDC provider is created once by infra/bootstrap; its ARN is deterministic,
# so it is passed in rather than looked up (a lookup would fail the plan before
# bootstrap has been applied).
module "github_oidc" {
  source = "../../modules/github-oidc"

  repository           = var.github_repository
  subject_repository   = var.github_subject_repository
  name_prefix          = "school-os"
  create_oidc_provider = false
  oidc_provider_arn    = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:oidc-provider/token.actions.githubusercontent.com"
  max_session_duration = 7200
  subject_mode         = var.github_subject_mode

  environments = {
    (var.environment) = {
      app_bucket_name            = module.storage.app_bucket_name
      deploy_bucket_name         = module.storage.deploy_bucket_name
      asg_name                   = module.compute.asg_name
      cloudfront_distribution_id = module.edge.cloudfront_distribution_id
      # The app and deploy buckets use SSE-S3, so no KMS keys are needed.
      allowed_workflows        = var.github_allowed_workflows
      promote_from_bucket_name = local.promote_from_bucket
      # The migrate step: migrator with IAM, through the database-only SSM tunnel on this environment's app servers.
      migrate = {
        db_user_arn         = "${module.database.dbuser_arn_prefix}/migrator"
        tunnel_document_arn = module.database.tunnel_document_arn
        instance_tags       = { Environment = var.environment, Role = "app" }
        parameter_arns = [
          for name in ["DB_HOST", "DB_PORT", "DB_NAME"] :
          "arn:aws:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:parameter${module.params.app_path}/${name}"
        ]
      }
    }
  }

  tags = local.tags
}

data "aws_caller_identity" "current" {}

# Production promotes the exact archives staging verified, read from staging's
# deploy bucket (its name is deterministic: modules/storage).
locals {
  promote_from_bucket = (
    var.promote_from_environment == null ? null :
    "school-os-${var.promote_from_environment}-deploy-${data.aws_caller_identity.current.account_id}"
  )
}
