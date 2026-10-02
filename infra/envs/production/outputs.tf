output "url" {
  description = "Where the environment is served."
  value       = "https://${var.domain_name != null && var.attach_domain ? var.domain_name : module.edge.cloudfront_domain_name}"
}

output "cloudfront_domain_name" {
  value = module.edge.cloudfront_domain_name
}

output "cloudfront_distribution_id" {
  value = module.edge.cloudfront_distribution_id
}

output "app_bucket_name" {
  value = module.storage.app_bucket_name
}

output "files_bucket_name" {
  value = module.storage.files_bucket_name
}

output "deploy_bucket_name" {
  value = module.storage.deploy_bucket_name
}

output "asg_name" {
  value = module.compute.asg_name
}

output "server_release_parameter" {
  value = module.params.server_release_parameter_name
}

output "parameter_path" {
  value = module.params.path_prefix
}

output "deploy_role_arn" {
  value = try(module.ci[0].deploy_role_arn, null)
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
