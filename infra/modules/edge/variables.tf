variable "environment" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "public_subnet_ids" {
  type = list(string)
}

variable "alb_security_group_id" {
  type = string
}

variable "app_port" {
  type    = number
  default = 3000
}

variable "origin_secret" {
  description = "Secret value of the X-Origin-Verify header CloudFront adds and the ALB requires."
  type        = string
  sensitive   = true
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
