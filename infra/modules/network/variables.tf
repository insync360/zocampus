variable "environment" {
  description = "Environment name (staging or production)."
  type        = string
}

variable "vpc_cidr" {
  description = "VPC CIDR block. Public subnets take /24s 0..n, private subnets /24s 10..n."
  type        = string
  default     = "10.20.0.0/16"
}

variable "azs" {
  description = "Availability zones (one public and one private subnet each)."
  type        = list(string)
  default     = ["ap-south-1a", "ap-south-1b"]
}

variable "app_port" {
  description = "Port the API listens on (the load balancer forwards to it)."
  type        = number
  default     = 3000
}

variable "enable_flow_logs" {
  description = "Send VPC flow logs (rejected traffic only) to CloudWatch. Off by default for cost."
  type        = bool
  default     = false
}

variable "flow_logs_retention_days" {
  description = "Retention for the flow-log log group."
  type        = number
  default     = 14
}
