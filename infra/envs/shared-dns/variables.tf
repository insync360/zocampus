variable "region" {
  type    = string
  default = "ap-south-1"
}

variable "domain_name" {
  description = "The product domain (registered at GoDaddy; its nameservers point at this zone)."
  type        = string
  default     = "zocampus.in"
}

variable "dmarc_policy" {
  description = "DMARC policy for zocampus.in: none while reading reports, then quarantine, then reject (docs/backend/email.md)."
  type        = string
  default     = "none"
}

variable "dmarc_report_email" {
  description = "DMARC aggregate-report mailbox (rua). null: no rua until a mailbox that someone reads exists."
  type        = string
  default     = null
}

variable "apex_spf" {
  description = "The apex SPF record. v=spf1 -all while nothing sends as @zocampus.in except SES (through mail.zocampus.in). null = none."
  type        = string
  default     = "v=spf1 -all"

  validation {
    condition     = var.apex_spf == null || startswith(coalesce(var.apex_spf, "-"), "v=spf1 ")
    error_message = "apex_spf must be an SPF record (v=spf1 ...)."
  }
}
