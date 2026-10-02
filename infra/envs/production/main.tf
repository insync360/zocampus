# School OS environment root module. infra/envs/staging/main.tf and
# infra/envs/production/main.tf are identical; the environments differ only in
# terraform.tfvars. Keep them in sync (CI can diff them).

locals {
  tags = {
    Project     = "school-os"
    Environment = var.environment
    ManagedBy   = "terraform"
  }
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
}

module "edge" {
  source = "../../modules/edge"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  environment                     = var.environment
  vpc_id                          = module.network.vpc_id
  public_subnet_ids               = module.network.public_subnet_ids
  alb_security_group_id           = module.network.alb_security_group_id
  app_port                        = var.app_port
  origin_secret                   = module.params.origin_secret
  app_bucket_name                 = module.storage.app_bucket_name
  app_bucket_arn                  = module.storage.app_bucket_arn
  app_bucket_regional_domain_name = module.storage.app_bucket_regional_domain_name
  noindex                         = var.noindex
  alb_deletion_protection         = var.alb_deletion_protection
  domain_name                     = var.domain_name
  attach_domain                   = var.attach_domain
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
  cpu_credits           = var.cpu_credits
  min_size              = var.asg_min_size
  max_size              = var.asg_max_size
  desired_capacity      = var.asg_desired_capacity
  deploy_bucket_name    = module.storage.deploy_bucket_name
  deploy_bucket_arn     = module.storage.deploy_bucket_arn
  files_bucket_arn      = module.storage.files_bucket_arn
  db_master_secret_arn  = module.database.master_user_secret_arn
  app_log_group_name    = module.observability.app_log_group_name
  system_log_group_name = module.observability.system_log_group_name
  tags                  = local.tags
}

module "scheduler" {
  source = "../../modules/scheduler"
  count  = var.enable_office_hours_schedule ? 1 : 0

  environment          = var.environment
  asg_name             = module.compute.asg_name
  asg_arn              = module.compute.asg_arn
  asg_min_size         = var.asg_min_size
  asg_desired_capacity = var.asg_desired_capacity
  db_instance_id       = module.database.instance_id
  db_instance_arn      = module.database.instance_arn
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

module "ci" {
  source = "../../modules/ci"
  count  = var.github_repository == null ? 0 : 1

  environment                   = var.environment
  github_repository             = var.github_repository
  github_subjects               = var.github_subjects
  deploy_bucket_arn             = module.storage.deploy_bucket_arn
  app_bucket_arn                = module.storage.app_bucket_arn
  cloudfront_distribution_arn   = module.edge.cloudfront_distribution_arn
  server_release_parameter_name = module.params.server_release_parameter_name
  asg_arn                       = module.compute.asg_arn
}
