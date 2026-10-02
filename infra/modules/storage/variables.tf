variable "environment" {
  type = string
}

variable "force_destroy" {
  description = "Allow terraform destroy to delete non-empty buckets. Keep false in production."
  type        = bool
  default     = false
}

variable "files_expire_after_days" {
  description = "Staging: delete files after this many days. null (production) keeps them and tiers them instead."
  type        = number
  default     = null
}

variable "files_transition_to_intelligent_tiering_days" {
  description = "Production: move files to S3 Intelligent-Tiering after this many days."
  type        = number
  default     = 90
}

variable "files_noncurrent_version_days" {
  description = "Keep overwritten/deleted file versions for this many days (recovery window)."
  type        = number
  default     = 90
}

variable "deploy_noncurrent_version_days" {
  description = "Keep superseded versions of deploy-bucket objects (old server/current, server/history, pruned archives) this many days."
  type        = number
  default     = 30
}
