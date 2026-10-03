# Route 53 is global, but the region also places the SES identity (zocampus.in, Mumbai) and its MAIL FROM MX
# (feedback-smtp.<region>): changing it would create a second identity elsewhere. variables.tf pins it.
provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project     = "school-os"
      Environment = "shared"
      ManagedBy   = "terraform"
    }
  }
}
