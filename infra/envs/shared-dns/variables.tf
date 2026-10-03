variable "region" {
  type    = string
  default = "ap-south-1"
}

variable "domain_name" {
  description = "The product domain (registered at GoDaddy; its nameservers point at this zone)."
  type        = string
  default     = "zocampus.in"
}
