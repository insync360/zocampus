output "state_bucket_name" {
  description = "Pass to `terraform init -backend-config=\"bucket=<this>\"` in each environment."
  value       = aws_s3_bucket.state.bucket
}

output "github_oidc_provider_arn" {
  description = "ARN of the GitHub Actions OIDC provider (null when not created)."
  value       = try(aws_iam_openid_connect_provider.github[0].arn, null)
}
