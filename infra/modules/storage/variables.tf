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

variable "files_cors_enabled" {
  description = "Write the files bucket's CORS rule for files_cors_allowed_origins. A bool, not the list's length: the list can hold values known only after apply."
  type        = bool
  default     = false
}

variable "files_cors_allowed_origins" {
  description = <<-EOT
    Origins (https://host, one "*" label allowed) the browser may PUT documents to the files bucket from, with the
    presigned URLs the API makes (Prompt 9: server/src/storage/s3.ts). Empty: no CORS rule (browser uploads blocked).
  EOT
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for o in var.files_cors_allowed_origins : can(regex("^https://(\\*\\.)?[a-z0-9-]+(\\.[a-z0-9-]+)+$", o))])
    error_message = "files_cors_allowed_origins must be https://<host> origins (no path or port; at most a leading *. label), never a bare *."
  }
}
