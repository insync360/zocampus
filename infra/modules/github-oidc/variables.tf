variable "repository" {
  description = "GitHub repository (owner/name) whose deploy jobs may assume the roles."
  type        = string
  default     = "insync360/zocampus"

  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.repository))
    error_message = "repository must look like owner/name."
  }
}

variable "name_prefix" {
  description = "Prefix for the IAM role and policy names, e.g. school-os → school-os-staging-github-deploy."
  type        = string
  default     = "school-os"
}

variable "create_oidc_provider" {
  description = <<-EOT
    Create the account-wide GitHub OIDC identity provider (token.actions.githubusercontent.com). An AWS account can
    hold only one per URL, so exactly one Terraform root creates it and every other root sets this to false; the
    module then looks the existing provider up (or uses oidc_provider_arn when given).
  EOT
  type        = bool
  default     = false
}

variable "oidc_provider_arn" {
  description = "ARN of an existing GitHub OIDC provider. Optional: when empty and create_oidc_provider is false, it is looked up by URL."
  type        = string
  default     = ""
}

variable "environments" {
  description = <<-EOT
    One deploy role per GitHub environment, keyed by the environment name (staging, production). Each role can be
    assumed only by jobs that run in that GitHub environment of var.repository, and can do only the deploy steps
    on that environment's resources:
      app_bucket_name            S3 bucket CloudFront serves the React build from (list, put, delete)
      deploy_bucket_name         S3 bucket for server and app release archives (list, get, put, delete)
      asg_name                   Auto Scaling group running the API (start and watch an instance refresh)
      cloudfront_distribution_id CloudFront distribution (create and read invalidations)
      kms_key_arns               Optional: customer-managed KMS keys encrypting those buckets (empty for SSE-S3)
  EOT
  type = map(object({
    app_bucket_name            = string
    deploy_bucket_name         = string
    asg_name                   = string
    cloudfront_distribution_id = string
    kms_key_arns               = optional(list(string), [])
  }))
  default = {}

  validation {
    condition     = alltrue([for name in keys(var.environments) : can(regex("^[A-Za-z0-9_-]+$", name))])
    error_message = "Environment names may only contain letters, digits, - and _ (they become part of the IAM role name)."
  }
}

variable "max_session_duration" {
  description = "Maximum session length in seconds for the deploy roles. The deploy job asks for 7200 (it can run up to 75 minutes)."
  type        = number
  default     = 7200
}

variable "tags" {
  description = "Tags added to every resource."
  type        = map(string)
  default     = {}
}
