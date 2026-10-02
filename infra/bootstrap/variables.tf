variable "region" {
  description = "Region for the state bucket."
  type        = string
  default     = "ap-south-1"
}

variable "create_github_oidc_provider" {
  description = "Create the account-wide GitHub Actions OIDC identity provider used by the deploy roles."
  type        = bool
  default     = true
}
