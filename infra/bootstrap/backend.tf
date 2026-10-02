# Bootstrap state lives in the bucket bootstrap itself created (migrated after the first, local-state apply).
# The bucket name is passed at init so the account id isn't committed:
#   terraform init -backend-config="bucket=school-os-tfstate-<account id>"
terraform {
  backend "s3" {
    key          = "bootstrap/terraform.tfstate"
    region       = "ap-south-1"
    encrypt      = true
    use_lockfile = true
  }
}
