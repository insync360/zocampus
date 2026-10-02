output "path_prefix" {
  description = "Root of this environment's parameters, e.g. /school-os/staging."
  value       = local.root
}

output "app_path" {
  description = "Parameters under this path become the server's environment variables."
  value       = "${local.root}/app"
}
