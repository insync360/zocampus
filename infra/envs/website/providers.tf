provider "aws" {
  region = "ap-south-1"
  default_tags {
    tags = { Project = "school-os", Environment = "website", ManagedBy = "terraform" }
  }
}

# CloudFront takes certificates from us-east-1 only.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
  default_tags {
    tags = { Project = "school-os", Environment = "website", ManagedBy = "terraform" }
  }
}
