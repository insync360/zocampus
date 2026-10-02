# Remote state in the bucket created by infra/bootstrap, with Terraform's native
# S3 lockfile (no DynamoDB table). The bucket name contains the AWS account id,
# so it is passed at init time instead of being committed:
#
#   terraform init -backend-config="bucket=school-os-tfstate-<ACCOUNT_ID>"
#
terraform {
  backend "s3" {
    key          = "envs/production/terraform.tfstate"
    region       = "ap-south-1"
    encrypt      = true
    use_lockfile = true
  }
}
