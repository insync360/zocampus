variable "environment" {
  type = string
}

variable "github_repository" {
  description = "owner/repo allowed to assume the deploy role."
  type        = string
}

variable "github_subjects" {
  description = "Allowed OIDC subject suffixes after repo:<owner/repo>:, e.g. \"ref:refs/heads/main\" or \"environment:production\"."
  type        = list(string)
}

variable "deploy_bucket_arn" {
  type = string
}

variable "app_bucket_arn" {
  type = string
}

variable "cloudfront_distribution_arn" {
  type = string
}

variable "server_release_parameter_name" {
  type = string
}

variable "asg_arn" {
  type = string
}
