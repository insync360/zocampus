output "path_prefix" {
  description = "Root of this environment's parameters, e.g. /school-os/staging."
  value       = local.root
}

output "app_path" {
  description = "Parameters under this path become the server's environment variables."
  value       = "${local.root}/app"
}

output "server_release_parameter_name" {
  value = aws_ssm_parameter.server_release.name
}

output "origin_secret" {
  description = "Secret origin header value (CloudFront -> ALB)."
  value       = random_password.origin_secret.result
  sensitive   = true
}

output "origin_secret_parameter_name" {
  value = aws_ssm_parameter.origin_secret.name
}
