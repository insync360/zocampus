variable "subject_repository" {
  description = <<-EOT
    The repository as it appears in the OIDC sub claim, when that differs from owner/name. A repository using GitHub's
    immutable subjects (use_immutable_subject) sends owner@<owner id>/name@<repo id>, which survives renames and can't be
    claimed by a recreated repository of the same name. Empty means var.repository.
  EOT
  type        = string
  default     = ""

  validation {
    condition     = var.subject_repository == "" || can(regex("^[A-Za-z0-9_.-]+@[0-9]+/[A-Za-z0-9_.-]+@[0-9]+$", var.subject_repository))
    error_message = "subject_repository must be empty or look like owner@<id>/name@<id>."
  }
}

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
      allowed_workflows          Optional, subject_mode "workflow_ref" only: workflow files (in .github/workflows) whose
                                 jobs may assume the role. Default ["deploy.yml"], the reusable deploy workflow.
      promote_from_bucket_name   Optional: another environment's deploy bucket whose release archives this role may
                                 read (production promotes the exact bytes staging verified).
      migrate                    Optional: lets the deploy job run the migrate step (scripts/deploy/migrate-remote.sh)
                                 through an SSM tunnel to the private database:
                                   db_user_arn          rds-db:connect resource for the migrator database user
                                   tunnel_document_arn  the SSM Session document that forwards to the database only
                                   instance_tags        tags an app server must carry to be tunnelled through
                                   parameter_arns       Parameter Store parameters holding DB_HOST, DB_PORT, DB_NAME
  EOT
  type = map(object({
    app_bucket_name            = string
    deploy_bucket_name         = string
    asg_name                   = string
    cloudfront_distribution_id = string
    kms_key_arns               = optional(list(string), [])
    allowed_workflows          = optional(list(string), ["deploy.yml"])
    promote_from_bucket_name   = optional(string)
    migrate = optional(object({
      db_user_arn         = string
      tunnel_document_arn = string
      instance_tags       = map(string)
      parameter_arns      = list(string)
    }))
  }))
  default = {}

  validation {
    condition     = alltrue([for name in keys(var.environments) : can(regex("^[A-Za-z0-9_-]+$", name))])
    error_message = "Environment names may only contain letters, digits, - and _ (they become part of the IAM role name)."
  }

  validation {
    # The deploy role signs in as migrator only, and tunnels only through instances it can name by tag.
    condition = alltrue([
      for cfg in values(var.environments) : cfg.migrate == null || (
        endswith(cfg.migrate.db_user_arn, "/migrator") && length(cfg.migrate.instance_tags) > 0
      )
    ])
    error_message = "migrate.db_user_arn must be the migrator database user, and migrate.instance_tags must not be empty."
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

variable "subject_mode" {
  description = <<-EOT
    How the trust policy matches the OIDC sub claim:
      environment  (default) repo:<repo>:environment:<env>, GitHub's default claim.
      workflow_ref           repo:<repo>:environment:<env>:job_workflow_ref:<repo>/.github/workflows/<file>@<workflow_ref>.
                             Needs the repository's OIDC sub claim customised first (README). Defence in depth: the job
                             must also run one of the named workflow files, loaded from main.
  EOT
  type        = string
  default     = "environment"

  validation {
    condition     = contains(["environment", "workflow_ref"], var.subject_mode)
    error_message = "subject_mode must be environment or workflow_ref."
  }
}

variable "workflow_ref" {
  description = "Git ref the trusted workflow files must be loaded from (subject_mode workflow_ref)."
  type        = string
  default     = "refs/heads/main"
}
