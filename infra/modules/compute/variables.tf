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

variable "ami_ssm_parameter" {
  description = "Public SSM parameter holding the AMI id."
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
  type = number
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

variable "db_master_secret_arn" {
  description = "Secrets Manager ARN of the RDS master password, readable by the instances for migrations. null = no access."
  type        = string
  default     = null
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
