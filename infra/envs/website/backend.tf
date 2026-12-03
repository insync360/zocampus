# The landing page's own state (docs/superpowers/specs/2026-12-03-landing-page-design.md), separate from the app's
# environments: nothing here can touch the app. The bucket name holds the account id, so it is passed at init:
#
#   terraform init -backend-config="bucket=school-os-tfstate-<ACCOUNT_ID>"
terraform {
  backend "s3" {
    key          = "envs/website/terraform.tfstate"
    region       = "ap-south-1"
    encrypt      = true
    use_lockfile = true
  }
}
