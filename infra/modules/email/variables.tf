variable "domain_name" {
  description = "Sending domain. null = no SES identity yet (no domain)."
  type        = string
  default     = null
}

variable "dmarc_report_email" {
  description = "Where DMARC aggregate reports go (rua). null = no rua: set it only to a mailbox someone reads."
  type        = string
  default     = null

  validation {
    condition     = var.dmarc_report_email == null || can(regex("^[^@ ;,]+@[^@ ;,]+$", var.dmarc_report_email))
    error_message = "dmarc_report_email must be a plain email address."
  }
}

variable "write_dns_records" {
  description = "Write the DKIM, MAIL FROM and DMARC records into route53_zone_id. false: publish the dns_records output by hand."
  type        = bool
  default     = false
}

variable "route53_zone_id" {
  description = "Public Route 53 zone that holds domain_name (with write_dns_records)."
  type        = string
  default     = null

  validation {
    condition     = !var.write_dns_records || var.route53_zone_id != null
    error_message = "write_dns_records needs route53_zone_id."
  }
}

variable "dmarc_policy" {
  description = "DMARC p= value. Start at none, read the reports, then quarantine, then reject (docs/backend/email.md)."
  type        = string
  default     = "none"

  validation {
    condition     = contains(["none", "quarantine", "reject"], var.dmarc_policy)
    error_message = "dmarc_policy must be none, quarantine or reject."
  }
}
