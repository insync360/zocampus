variable "environment" {
  type = string
}

variable "asg_name" {
  type = string
}

variable "asg_arn" {
  type = string
}

variable "asg_min_size" {
  description = "MinSize restored in the morning."
  type        = number
}

variable "asg_desired_capacity" {
  description = "DesiredCapacity restored in the morning."
  type        = number
}

variable "db_instance_id" {
  type = string
}

variable "db_instance_arn" {
  type = string
}

variable "stop_cron_utc" {
  description = "When to stop everything (UTC). Default 15:30 UTC = 21:00 IST, every day."
  type        = string
  default     = "cron(30 15 * * ? *)"
}

variable "db_start_cron_utc" {
  description = "When to start the database (UTC). Default 03:15 UTC = 08:45 IST."
  type        = string
  default     = "cron(15 3 * * ? *)"
}

variable "app_start_cron_utc" {
  description = "When to start the app servers (UTC). Default 03:30 UTC = 09:00 IST."
  type        = string
  default     = "cron(30 3 * * ? *)"
}
