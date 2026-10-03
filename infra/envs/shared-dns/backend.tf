# Remote state in the bucket created by infra/bootstrap, with Terraform's native S3 lockfile (no DynamoDB table).
# Its own key, separate from every environment, so destroying staging or production never touches the zone.
# The bucket name contains the AWS account id, so it is passed at init time instead of being committed:
#
#   terraform init -backend-config="bucket=school-os-tfstate-<ACCOUNT_ID>"
#
terraform {
  backend "s3" {
    key          = "envs/shared-dns/terraform.tfstate"
    region       = "ap-south-1"
    encrypt      = true
    use_lockfile = true
  }
}
