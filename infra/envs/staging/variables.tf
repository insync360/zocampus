# Same file in every environment; values are in terraform.tfvars.

variable "environment" {
  type = string
  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment must be staging or production."
  }
}

variable "region" {
  type    = string
  default = "ap-south-1"
}

variable "dr_region" {
  type    = string
  default = "ap-south-2"
}

# --- network
variable "vpc_cidr" {
  type = string
}

variable "azs" {
  type    = list(string)
  default = ["ap-south-1a", "ap-south-1b"]
}

variable "enable_flow_logs" {
  type    = bool
  default = false
}

# --- app servers
variable "app_port" {
  type    = number
  default = 3000
}

variable "instance_type" {
  type    = string
  default = "t4g.small"
}

variable "cpu_credits" {
  type    = string
  default = "unlimited"
}

variable "asg_min_size" {
  type = number
}

variable "asg_max_size" {
  type = number
}

variable "asg_desired_capacity" {
  description = "Managed desired capacity; null when the office-hours schedule owns it (staging)."
  type        = number
  default     = null
}

variable "asg_office_hours_capacity" {
  description = "Desired capacity the office-hours schedule sets at 09:00 IST (staging)."
  type        = number
  default     = 1
}

variable "ami_id" {
  description = "Pinned Amazon Linux 2023 arm64 AMI. Roll a new image by changing it (see infra/README.md)."
  type        = string
  default     = null
}

variable "use_latest_ami" {
  description = "Opt-in: follow the latest AL2023 arm64 AMI from SSM instead of ami_id."
  type        = bool
  default     = false
}

variable "refresh_min_healthy_percentage" {
  description = "Instance refresh MinHealthyPercentage. Must match min_healthy_percentage in the GitHub deploy workflow for this environment."
  type        = number
}

variable "refresh_max_healthy_percentage" {
  description = "Instance refresh MaxHealthyPercentage (> 100 = launch before terminate). Must match the GitHub deploy workflow."
  type        = number
}

# --- database
variable "db_engine_version" {
  type    = string
  default = "16.15"
}

variable "db_instance_class" {
  type = string
}

variable "db_multi_az" {
  type    = bool
  default = false
}

variable "db_allocated_storage_gb" {
  type    = number
  default = 20
}

variable "db_max_allocated_storage_gb" {
  type    = number
  default = 0
}

variable "db_deletion_protection" {
  type = bool
}

variable "db_final_snapshot" {
  type = bool
}

variable "db_backup_window" {
  type = string
}

variable "db_maintenance_window" {
  type = string
}

variable "db_apply_immediately" {
  type    = bool
  default = false
}

variable "db_connections_alarm" {
  type = number
}

# --- storage
variable "storage_force_destroy" {
  type    = bool
  default = false
}

variable "files_expire_after_days" {
  type    = number
  default = null
}

variable "files_noncurrent_version_days" {
  type    = number
  default = 90
}

# --- edge
variable "noindex" {
  type    = bool
  default = false
}

variable "alb_deletion_protection" {
  type    = bool
  default = false
}

variable "domain_name" {
  description = "Custom domain for CloudFront: the certificate covers it and *.<it>. staging: staging.zocampus.in; production: zocampus.in. null = the *.cloudfront.net name only."
  type        = string
  default     = null
}

variable "attach_domain" {
  description = "Attach domain_name and *.domain_name to CloudFront (and, with dns_zone_name, point them at it in Route 53)."
  type        = bool
  default     = false
}

variable "dns_zone_name" {
  description = "The shared Route 53 zone (infra/envs/shared-dns), looked up by name. Set: Terraform writes the certificate validation and alias records there. null: publish them by hand."
  type        = string
  default     = null
}

# --- email
variable "ses_domain_name" {
  description = "Per-environment SES identity. Leave null: the account-wide zocampus.in identity (SES identities are per account and region) lives in infra/envs/shared-dns, with its DNS records."
  type        = string
  default     = null

  validation {
    condition     = var.ses_domain_name == null ? true : !(var.ses_domain_name == "zocampus.in" || endswith(var.ses_domain_name, ".zocampus.in"))
    error_message = "zocampus.in's SES identity is managed in infra/envs/shared-dns; a second one here would collide with it. Leave ses_domain_name null."
  }
}

variable "dmarc_report_email" {
  type    = string
  default = null
}

# --- monitoring
variable "alarm_emails" {
  type    = list(string)
  default = []
}

variable "alarm_on_no_healthy_hosts" {
  type    = bool
  default = true
}

# --- schedules and backups
variable "enable_office_hours_schedule" {
  description = "Stop the app servers and database 21:00-09:00 IST (staging)."
  type        = bool
  default     = false
}

variable "enable_dr_backup" {
  description = "Weekly RDS snapshot copy to the DR region (production)."
  type        = bool
  default     = false
}

# --- CI
variable "github_subject_mode" {
  description = "OIDC trust matching: environment (GitHub's default sub claim) or workflow_ref (after customising the repo's sub claim; see infra/modules/github-oidc/README.md)."
  type        = string
  default     = "environment"
}

variable "github_allowed_workflows" {
  description = "Workflow files allowed to assume the deploy role in workflow_ref mode."
  type        = list(string)
  default     = ["deploy.yml"]
}

variable "promote_from_environment" {
  description = "Environment whose verified release archives this one promotes (production: staging). null = none."
  type        = string
  default     = null
}

variable "github_subject_repository" {
  description = "The repository as GitHub's OIDC sub claim names it (owner@id/name@id with immutable subjects); empty = github_repository."
  type        = string
  default     = ""
}

variable "github_repository" {
  description = "owner/repo whose GitHub environment of the same name may assume this environment's deploy role."
  type        = string
  default     = "insync360/zocampus"
}

variable "ip_hash_secret_version" {
  description = "Version of the generated IP_HASH_SECRET in Parameter Store. Bump (e.g. in terraform.tfvars) and apply to rotate it."
  type        = number
  default     = 1
}

# ── Sign-in (Prompt 5; modules/params) ──────────────────────────────────────────────────────────────────────────────

variable "auth_secret_version" {
  description = "Version of the generated AUTH_SECRET. Bump to rotate (copy the old value to AUTH_SECRET_PREVIOUS first)."
  type        = number
  default     = 1
}

variable "school_resolution" {
  description = "subdomain (<school>.<school_base_domain>) or default (one host serves default_school, until there is a domain)."
  type        = string
  default     = "subdomain"
}

variable "school_base_domain" {
  description = "Domain schools live under (SCHOOL_BASE_DOMAIN), with school_resolution = subdomain."
  type        = string
  default     = null
}

variable "default_school" {
  description = "Subdomain of the school served with school_resolution = default."
  type        = string
  default     = null
}

variable "auth_log_codes" {
  description = "Log sign-in codes and invite links (staging only, until the SMS/WhatsApp adapters)."
  type        = bool
  default     = false
}

variable "create_demo_password" {
  description = "Create DEMO_STAFF_PASSWORD for the demo school's staff sign-ins (staging only)."
  type        = bool
  default     = false
}

variable "demo_password_version" {
  description = "Bump to rotate DEMO_STAFF_PASSWORD."
  type        = number
  default     = 1
}

# --- documents (Prompt 9)
variable "enable_document_store" {
  description = <<-EOT
    Browser uploads of student and staff documents straight to the files bucket (server/src/storage/s3.ts): writes
    FILE_STORE=s3, adds the bucket CORS rule for the app's origin, and narrows the instance role's files-bucket access
    to s3:GetObject/s3:PutObject on schools/* (the keys the API presigns). false leaves all three as they were.
  EOT
  type        = bool
  default     = false
}

# ── Web push (Prompt 15; modules/params) ────────────────────────────────────────────────────────────────────────────

variable "vapid_public_key" {
  description = "The VAPID public key (base64url). Set it in terraform.tfvars to switch web push on; null leaves it off."
  type        = string
  default     = null
}

variable "vapid_subject" {
  description = "VAPID contact, mailto: or https: (required with vapid_public_key)."
  type        = string
  default     = null
}

variable "vapid_private_key" {
  description = "The VAPID private key: only ever TF_VAR_vapid_private_key on the operator's machine. Never in tfvars."
  type        = string
  default     = null
  sensitive   = true
  ephemeral   = true
}

variable "vapid_key_version" {
  description = "Bump (with a new vapid_public_key) to rotate the VAPID keys."
  type        = number
  default     = 1
}

variable "enable_app_csp_header" {
  description = <<-EOT
    Prompt 36 (needs the owner's OK): send the app's full Content-Security-Policy, Permissions-Policy and
    Cross-Origin-Opener-Policy as CloudFront headers on the app's pages (modules/edge app_csp_files_origin). The build
    already carries the same CSP as a meta tag. false (the default) leaves the distribution as it is.
  EOT
  type        = bool
  default     = false
}

variable "enable_school_file_deletion" {
  description = <<-EOT
    Prompt 35's school offboarding deletes the school's files: with enable_document_store, this adds s3:DeleteObject on
    schools/* and s3:ListBucket for the schools/ prefix to the instance role (modules/compute files_school_deletion).
    Needs the owner's OK (Prompt 36 report). false (the default) changes nothing.
  EOT
  type        = bool
  default     = false
}

variable "ai_model" {
  description = "Bedrock model for \"Write with AI\" (e.g. openai.gpt-oss-120b-1:0, or a profile such as global.openai.gpt-5.4). null = AI off."
  type        = string
  default     = null

  validation {
    condition     = var.ai_model == null || can(regex("^(openai\\.gpt-oss-[0-9a-z-]{1,20}(:[0-9])?|(global|in)\\.openai\\.gpt-[a-z0-9.-]{1,60})$", var.ai_model))
    error_message = "ai_model must be openai.gpt-oss-… or a global. or in. inference profile of an OpenAI GPT model."
  }
}

variable "fcm_project_id" {
  description = "Firebase project id for native-app push (FCM). null = app push off. The key (FCM_SERVICE_ACCOUNT_JSON) is put into Parameter Store by hand."
  type        = string
  default     = null

  validation {
    condition     = var.fcm_project_id == null || can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.fcm_project_id))
    error_message = "fcm_project_id must be a Firebase/Google Cloud project id."
  }
}

variable "whatsapp_phone_number_id" {
  description = "Meta WhatsApp Cloud API phone number id for sign-in codes. null = WhatsApp off. Its secrets are put into Parameter Store by hand."
  type        = string
  default     = null

  validation {
    condition     = var.whatsapp_phone_number_id == null || can(regex("^[0-9]{5,30}$", var.whatsapp_phone_number_id))
    error_message = "whatsapp_phone_number_id must be the digits of Meta's phone number id."
  }
}

variable "outbound_allowlist" {
  description = "Staging only: comma-separated E.164 phones and emails real messages may reach. null = nothing real goes out."
  type        = string
  default     = null
}
