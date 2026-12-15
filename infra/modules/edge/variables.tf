variable "environment" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "private_subnet_ids" {
  description = "Private subnets for the internal load balancer (at least two AZs)."
  type        = list(string)
}

variable "alb_security_group_id" {
  type = string
}

variable "app_port" {
  type    = number
  default = 3000
}

variable "app_bucket_name" {
  type = string
}

variable "app_bucket_arn" {
  type = string
}

variable "app_bucket_regional_domain_name" {
  type = string
}

variable "price_class" {
  description = "PriceClass_200 is the cheapest class that includes India edge locations."
  type        = string
  default     = "PriceClass_200"
}

variable "noindex" {
  description = "Send X-Robots-Tag: noindex (staging)."
  type        = bool
  default     = false
}

variable "alb_deletion_protection" {
  type    = bool
  default = false
}

variable "domain_name" {
  description = "Product domain (e.g. schoolos.in). null = no domain: CloudFront's *.cloudfront.net certificate is used. Setting it creates an ACM certificate for the domain and *.domain in us-east-1."
  type        = string
  default     = null
}

variable "attach_domain" {
  description = "Attach domain_name (and *.domain_name) to CloudFront. Set true only after the ACM validation records are in DNS."
  type        = bool
  default     = false
}

variable "dns_zone_name" {
  description = "Public Route 53 zone (e.g. zocampus.in, from infra/envs/shared-dns) to write the certificate's validation record and, with attach_domain, the <domain> / *.<domain> alias records in. null = publish them at the DNS host by hand (the acm_validation_records output)."
  type        = string
  default     = null

  validation {
    condition     = var.dns_zone_name == null || var.domain_name == null || var.domain_name == var.dns_zone_name || endswith(coalesce(var.domain_name, "-"), ".${coalesce(var.dns_zone_name, "-")}")
    error_message = "domain_name must be dns_zone_name itself or a name under it."
  }
}

variable "app_csp_files_origin" {
  description = <<-EOT
    Prompt 36 (needs the owner's OK to apply): the files bucket's origin (https://<bucket>.s3.<region>.amazonaws.com),
    to which the app uploads. When set, the app's pages (the default S3 behaviour) get their own response headers
    policy: the full Content-Security-Policy, Permissions-Policy and Cross-Origin-Opener-Policy as well as the headers
    they get today (scripts/security/csp.ts is the source; scripts/security/__tests__/infra-csp.test.ts keeps them
    equal). null (the default) changes nothing: the pages keep the shared policy with frame-ancestors only.
  EOT
  type        = string
  default     = null

  validation {
    condition     = var.app_csp_files_origin == null || can(regex("^https://[a-z0-9.-]+[.]s3[.][a-z0-9-]+[.]amazonaws[.]com$", var.app_csp_files_origin))
    error_message = "app_csp_files_origin is https://<bucket>.s3.<region>.amazonaws.com, or null."
  }
}

variable "root_redirect_url" {
  description = "Send the bare domain's front page (https://<domain_name>/ only) here with a 301, e.g. the landing page on www. Other paths on the bare domain still reach the app. null = off."
  type        = string
  default     = null
  validation {
    condition     = var.root_redirect_url == null || can(regex("^https://[a-z0-9.-]+/$", var.root_redirect_url))
    error_message = "root_redirect_url must look like https://www.example.in/ (https, a host and a trailing slash)."
  }
}
