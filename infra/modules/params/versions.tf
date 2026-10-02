terraform {
  # >= 1.11 for write-only arguments (value_wo), so the generated secret never enters plan or state.
  required_version = ">= 1.11.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.0.0"
    }
    # >= 3.7 for the ephemeral random_password.
    random = {
      source  = "hashicorp/random"
      version = ">= 3.7.0"
    }
  }
}
