variable "environment" {
  type = string
}

variable "asg_name" {
  type = string
}

variable "asg_min_size" {
  description = "The ASG's min_size (0 in staging); the scheduled actions keep it."
  type        = number
}

variable "asg_max_size" {
  description = "The ASG's max_size; the scheduled actions keep it."
  type        = number
}

variable "asg_office_hours_capacity" {
  description = "Desired capacity during office hours."
  type        = number
}

variable "db_instance_id" {
  type = string
}

variable "db_instance_arn" {
  type = string
}

variable "enable_error_alarm" {
  description = "Alarm (to alarm_topic_arn) when a database start/stop fails or is dropped."
  type        = bool
  default     = true
}

variable "alarm_topic_arn" {
  description = "SNS topic for the schedule-error alarm (required when enable_error_alarm is true)."
  type        = string
  default     = null

  validation {
    condition     = !var.enable_error_alarm || var.alarm_topic_arn != null
    error_message = "enable_error_alarm = true needs alarm_topic_arn."
  }
}

# All times are IST (Asia/Kolkata).

variable "app_start_cron" {
  description = "ASG scheduled action, Unix cron in IST. Default 09:00 every day."
  type        = string
  default     = "0 9 * * *"
}

variable "stop_cron" {
  description = "ASG scheduled action, Unix cron in IST. Default 21:00 every day."
  type        = string
  default     = "0 21 * * *"
}

variable "db_start_cron" {
  description = "EventBridge Scheduler cron fields (inside cron(...)), IST. Default 08:45 every day, before the app servers."
  type        = string
  default     = "45 8 * * ? *"
}

variable "db_stop_cron" {
  description = "EventBridge Scheduler cron fields (inside cron(...)), IST. Default 21:00 every day."
  type        = string
  default     = "0 21 * * ? *"
}
