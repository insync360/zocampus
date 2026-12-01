variable "region" {
  description = "Where the SES identity lives (the app sends from ap-south-1). Route 53 itself is global."
  type        = string
  default     = "ap-south-1"

  validation {
    condition     = var.region == "ap-south-1"
    error_message = "The SES identity is in ap-south-1 (Mumbai), where the app sends from; moving it is a migration, not a variable change."
  }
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

variable "apex_site_verifications" {
  description = "Other apex TXT values (site ownership proofs; public). They share the SPF record's record set."
  type        = list(string)
  # Google Search Console, for the company's Play Console account (Dec 2026). Removing it loses the verification.
  default = ["google-site-verification=ZSzal4g_9wMKTcJ09b_PGIkBA7dsJjXsyZSKsrlJ4ug"]

  validation {
    condition     = alltrue([for v in var.apex_site_verifications : !startswith(v, "v=spf1")])
    error_message = "Only one SPF record may exist: set apex_spf instead."
  }
}
