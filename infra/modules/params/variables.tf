variable "environment" {
  type = string
}

variable "region" {
  type = string
}

variable "app_port" {
  type = number
}

variable "files_bucket_name" {
  type = string
}

variable "db_address" {
  type = string
}

variable "db_port" {
  type = number
}

variable "db_name" {
  type = string
}

variable "app_db_user" {
  description = "Database role the API connects as (no BYPASSRLS). Created by the migrations in Prompt 4."
  type        = string
  default     = "app_user"
}

variable "db_master_secret_arn" {
  description = "Secrets Manager ARN of the RDS master password."
  type        = string
}

variable "extra_app_params" {
  description = "Additional non-secret app settings (name => value) under /school-os/<env>/app/."
  type        = map(string)
  default     = {}
}

variable "ip_hash_secret_version" {
  description = "Bump to rotate IP_HASH_SECRET: Terraform then writes a newly generated value. The value itself never enters plan or state."
  type        = number
  default     = 1
}
