variable "environment" {
  type = string
}

variable "log_retention_days" {
  type    = number
  default = 14
}

variable "alarm_emails" {
  description = "Email addresses subscribed to the alarm topic (each must confirm by email)."
  type        = list(string)
  default     = []
}

variable "alb_arn_suffix" {
  type = string
}

variable "target_group_arn_suffix" {
  type = string
}

variable "asg_name" {
  type = string
}

variable "db_instance_id" {
  type = string
}

variable "alarm_on_no_healthy_hosts" {
  description = "Alarm when no healthy app server is registered. Off in staging (scaled to zero at night)."
  type        = bool
  default     = true
}

variable "alb_5xx_rate_percent" {
  type    = number
  default = 5
}

variable "latency_p95_seconds" {
  type    = number
  default = 1.5
}

variable "cpu_percent" {
  type    = number
  default = 80
}

variable "memory_percent" {
  type    = number
  default = 85
}

variable "db_free_storage_gb" {
  type    = number
  default = 2
}

variable "db_connections_max" {
  description = "Alarm threshold. RDS max_connections is about 112 on db.t4g.micro and about 225 on db.t4g.small (LEAST(memory/9531392, 5000))."
  type        = number
  default     = 80
}
