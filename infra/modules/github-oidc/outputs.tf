output "oidc_provider_arn" {
  description = "ARN of the GitHub OIDC identity provider (created here or looked up)."
  value       = local.oidc_provider_arn
}

output "role_arns" {
  description = "Deploy role ARN per GitHub environment. Set each as that environment's AWS_DEPLOY_ROLE_ARN variable."
  value       = { for name, role in aws_iam_role.deploy : name => role.arn }
}

output "role_names" {
  description = "Deploy role name per GitHub environment."
  value       = { for name, role in aws_iam_role.deploy : name => role.name }
}
