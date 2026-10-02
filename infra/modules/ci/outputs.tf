output "deploy_role_arn" {
  description = "Role GitHub Actions assumes (aws-actions/configure-aws-credentials, role-to-assume)."
  value       = aws_iam_role.deploy.arn
}
