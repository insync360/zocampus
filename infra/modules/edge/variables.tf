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
