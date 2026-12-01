variable "environment" {
  type = string
}

variable "subnet_ids" {
  description = "Public subnets the ASG launches into (one per AZ)."
  type        = list(string)
}

variable "app_security_group_id" {
  type = string
}

variable "target_group_arns" {
  type = list(string)
}

variable "app_port" {
  type    = number
  default = 3000
}

variable "instance_type" {
  type    = string
  default = "t4g.small"
}

variable "cpu_credits" {
  description = "T-instance credit mode. \"unlimited\" never throttles but bills surplus CPU (published rate $0.04 per vCPU-hour) if usage stays above baseline; \"standard\" throttles instead."
  type        = string
  default     = "unlimited"
}

variable "root_volume_gb" {
  type    = number
  default = 16
}

variable "ami_id" {
  description = "Pinned AMI (Amazon Linux 2023, arm64). Change it deliberately to roll a new image."
  type        = string
  default     = null

  validation {
    condition     = var.use_latest_ami || (var.ami_id != null && can(regex("^ami-[0-9a-f]{8,17}$", var.ami_id)))
    error_message = "Set ami_id to a pinned AMI id (ami-...), or opt in to use_latest_ami."
  }
}

variable "use_latest_ami" {
  description = "Opt-in: ignore ami_id and follow the latest AL2023 arm64 image from SSM (every new image then shows in plans)."
  type        = bool
  default     = false
}

variable "ami_ssm_parameter" {
  description = "Public SSM parameter holding the latest AMI id (used only with use_latest_ami)."
  type        = string
  default     = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

variable "min_size" {
  type = number
}

variable "max_size" {
  type = number
}

variable "desired_capacity" {
  description = "Managed desired capacity, or null to leave it to scheduled actions (staging office hours; AWS then starts at min_size)."
  type        = number
  default     = null
}

variable "refresh_min_healthy" {
  description = "Instance refresh MinHealthyPercentage (100 = never below desired capacity)."
  type        = number
  default     = 100
}

variable "refresh_max_healthy" {
  description = "Instance refresh MaxHealthyPercentage; 200 = launch replacements before terminating. Needs max_size headroom."
  type        = number
  default     = 200
}

variable "deploy_bucket_name" {
  type = string
}

variable "deploy_bucket_arn" {
  type = string
}

variable "files_bucket_arn" {
  type = string
}

variable "files_documents_only" {
  description = "Limit the files-bucket grant to s3:GetObject/s3:PutObject on schools/* (the document keys the API presigns, Prompt 9). false keeps the earlier Get/Put/Delete on every key plus ListBucket."
  type        = bool
  default     = false
}

variable "files_school_deletion" {
  description = "With files_documents_only: also s3:DeleteObject on schools/* and s3:ListBucket limited to the schools/ prefix, so offboarding (Prompt 35) can delete a school's files. Needs the owner's OK (Prompt 36). false adds nothing."
  type        = bool
  default     = false
}

variable "app_log_group_name" {
  type = string
}

variable "system_log_group_name" {
  type = string
}

variable "tags" {
  description = "Tags for instances and volumes launched from the template (provider default tags don't reach them)."
  type        = map(string)
  default     = {}
}

variable "db_connect_arns" {
  description = <<-EOT
    rds-db:connect resources the app servers may sign in as with IAM tokens:
    arn:aws:rds-db:<region>:<account>:dbuser:<DbiResourceId>/<user>. app_user (and platform_app once the server uses
    it). Never migrator or the master user: migrations run from the deploy workflow, not on the app servers.
  EOT
  type        = list(string)
  default     = []

  validation {
    condition = alltrue([
      for arn in var.db_connect_arns :
      can(regex("^arn:[a-z-]+:rds-db:[a-z0-9-]+:[0-9]{12}:dbuser:db-[A-Z0-9]+/(app_user|platform_app)$", arn))
    ])
    error_message = "db_connect_arns may only name the app_user or platform_app database users of one instance (never migrator)."
  }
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
