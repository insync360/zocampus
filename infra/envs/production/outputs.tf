# The first six are the GitHub environment variables the deploy workflow needs
# (docs/backend/deploy.md, "Configuring GitHub"):
#   AWS_DEPLOY_ROLE_ARN = deploy_role_arn        APP_BUCKET = app_bucket
#   DEPLOY_BUCKET       = deploy_bucket          ASG_NAME   = asg_name
#   CLOUDFRONT_DISTRIBUTION_ID = cloudfront_distribution_id
#   CLOUDFRONT_DOMAIN   = cloudfront_domain

output "deploy_role_arn" {
  description = "GitHub environment variable AWS_DEPLOY_ROLE_ARN."
  value       = module.github_oidc.role_arns[var.environment]
}

output "app_bucket" {
  description = "GitHub environment variable APP_BUCKET."
  value       = module.storage.app_bucket_name
}

output "deploy_bucket" {
  description = "GitHub environment variable DEPLOY_BUCKET."
  value       = module.storage.deploy_bucket_name
}

output "asg_name" {
  description = "GitHub environment variable ASG_NAME."
  value       = module.compute.asg_name
}

output "cloudfront_distribution_id" {
  description = "GitHub environment variable CLOUDFRONT_DISTRIBUTION_ID."
  value       = module.edge.cloudfront_distribution_id
}

output "cloudfront_domain" {
  description = "GitHub environment variable CLOUDFRONT_DOMAIN: the host name viewers use (custom domain once attached)."
  value       = var.domain_name != null && var.attach_domain ? var.domain_name : module.edge.cloudfront_domain_name
}

output "promote_from_bucket" {
  description = "GitHub environment variable PROMOTE_FROM_BUCKET (production only): staging's deploy bucket."
  value       = local.promote_from_bucket
}

output "ami_id" {
  value = module.compute.ami_id
}

output "url" {
  value = "https://${var.domain_name != null && var.attach_domain ? var.domain_name : module.edge.cloudfront_domain_name}"
}

output "files_bucket" {
  value = module.storage.files_bucket_name
}

output "parameter_path" {
  value = module.params.path_prefix
}

output "db_address" {
  value = module.database.address
}

output "db_master_secret_arn" {
  value = module.database.master_user_secret_arn
}

output "alarm_topic_arn" {
  value = module.observability.alarm_topic_arn
}

output "acm_validation_records" {
  value = module.edge.acm_validation_records
}

output "ses_dns_records" {
  value = module.email.dns_records
}

output "db_resource_id" {
  description = "The database's DbiResourceId (rds-db:connect ARNs end in dbuser:<this>/<user>)."
  value       = module.database.resource_id
}

output "db_tunnel_document" {
  description = "SSM Session document that forwards to the database only (scripts/deploy/migrate-remote.sh)."
  value       = module.database.tunnel_document_name
}
