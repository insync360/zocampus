variable "environment" {
  type = string
}

variable "db_instance_arn" {
  type = string
}

variable "dr_region" {
  description = "Region of the aws.dr provider (for naming only)."
  type        = string
  default     = "ap-south-2"
}

variable "schedule_cron_utc" {
  description = "Weekly snapshot time (UTC). Default Saturday 21:00 UTC = Sunday 02:30 IST."
  type        = string
  default     = "cron(0 21 ? * SAT *)"
}

variable "primary_retention_days" {
  description = "Days to keep the Mumbai copy of each weekly snapshot."
  type        = number
  default     = 2
}

variable "dr_retention_days" {
  description = "Days to keep each weekly copy in the DR region (35 = the last 5 weeks)."
  type        = number
  default     = 35
}
