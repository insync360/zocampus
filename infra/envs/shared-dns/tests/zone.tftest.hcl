# terraform test (plan only, no AWS calls): the shared zone is protected and only Amazon may issue certificates.
# Run: terraform -chdir=infra/envs/shared-dns init -backend=false && terraform -chdir=infra/envs/shared-dns test

provider "aws" {
  region                      = "ap-south-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
}

run "zone_is_the_product_domain" {
  command = plan

  assert {
    condition     = aws_route53_zone.main.name == "zocampus.in"
    error_message = "the shared zone must be zocampus.in"
  }

  assert {
    condition     = length(aws_route53_zone.main.vpc) == 0
    error_message = "the zone must be public (no VPC association)"
  }
}

run "caa_allows_only_amazon" {
  command = plan

  assert {
    condition     = aws_route53_record.caa.type == "CAA" && aws_route53_record.caa.name == "zocampus.in"
    error_message = "the CAA record must sit at the zone apex"
  }

  assert {
    condition = toset(aws_route53_record.caa.records) == toset([
      "0 issue \"amazon.com\"",
      "0 issue \"amazontrust.com\"",
    ])
    error_message = "the CAA record must allow only amazon.com and amazontrust.com to issue"
  }
}
