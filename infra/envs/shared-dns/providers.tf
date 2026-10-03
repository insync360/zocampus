# Route 53 is a global service; the region only sets where the API calls are signed.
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
