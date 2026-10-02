variable "domain_name" {
  description = "Sending domain. null = no SES identity yet (no domain)."
  type        = string
  default     = null
}

variable "dmarc_report_email" {
  description = "Where DMARC aggregate reports go (rua). Used only in the suggested DMARC record."
  type        = string
  default     = null
}
