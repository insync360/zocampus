variable "environment" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "private_subnet_ids" {
  description = "Private subnets (at least two AZs) for the DB subnet group."
  type        = list(string)
}

variable "app_security_group_id" {
  description = "The app servers' security group; the only source allowed on 5432."
  type        = string
}

variable "engine_version" {
  description = "Pinned PostgreSQL version. 16.15 was the newest 16.x in ap-south-1 on 3 Oct 2026."
  type        = string
  default     = "16.15"
}

variable "instance_class" {
  type    = string
  default = "db.t4g.micro"
}

variable "multi_az" {
  description = "Multi-AZ standby. Off for now per the spec (doubles the instance cost)."
  type        = bool
  default     = false
}

variable "allocated_storage_gb" {
  type    = number
  default = 20
}

variable "max_allocated_storage_gb" {
  description = "Storage autoscaling ceiling. Set equal to allocated_storage_gb (or lower) to disable."
  type        = number
  default     = 0
}

variable "db_name" {
  type    = string
  default = "school_os"
}

variable "master_username" {
  type    = string
  default = "school_os_admin"
}

variable "backup_retention_days" {
  description = "Automated backups / point-in-time recovery window."
  type        = number
  default     = 7
}

variable "backup_window" {
  description = "Daily backup window in UTC. Must fall while the instance is running (staging is stopped 21:00-09:00 IST)."
  type        = string
  default     = "20:00-20:30" # 01:30-02:00 IST
}

variable "maintenance_window" {
  description = "Weekly maintenance window in UTC."
  type        = string
  default     = "sun:21:00-sun:21:30" # Mon 02:30-03:00 IST
}

variable "deletion_protection" {
  type    = bool
  default = true
}

variable "final_snapshot" {
  description = "Take a final snapshot when the instance is deleted."
  type        = bool
  default     = true
}

variable "export_postgresql_logs" {
  description = "Export the PostgreSQL log (slow queries, errors) to CloudWatch Logs."
  type        = bool
  default     = true
}

variable "log_retention_days" {
  type    = number
  default = 14
}

variable "apply_immediately" {
  description = "Apply modifications now instead of in the maintenance window."
  type        = bool
  default     = false
}
