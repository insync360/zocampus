# terraform test (plan only, no AWS calls): the app pages' own response headers policy (Prompt 36).
# Run: terraform -chdir=infra/modules/edge init -backend=false && terraform -chdir=infra/modules/edge test

provider "aws" {
  region                      = "ap-south-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
}

provider "aws" {
  alias                       = "us_east_1"
  region                      = "us-east-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
}

override_data {
  target = data.aws_cloudfront_cache_policy.caching_optimized
  values = { id = "658327ea-f89d-4fab-a63d-7e88639e58f6" }
}

override_data {
  target = data.aws_cloudfront_cache_policy.caching_disabled
  values = { id = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" }
}

override_data {
  target = data.aws_cloudfront_origin_request_policy.all_viewer_except_host
  values = { id = "b689b0a8-53d0-40ab-baf2-68738e2966ac" }
}

override_data {
  target = data.aws_security_group.cloudfront_vpc_origins
  values = { id = "sg-0aaaabbbbccccdddd" }
}

override_data {
  target = data.aws_route53_zone.this
  values = { zone_id = "Z038277367HXAF2ECN4V", name = "zocampus.in" }
}

variables {
  environment                     = "staging"
  vpc_id                          = "vpc-0123456789abcdef0"
  private_subnet_ids              = ["subnet-aaaa1111", "subnet-bbbb2222"]
  alb_security_group_id           = "sg-0123456789abcdef0"
  app_bucket_name                 = "school-os-staging-app-111122223333"
  app_bucket_arn                  = "arn:aws:s3:::school-os-staging-app-111122223333"
  app_bucket_regional_domain_name = "school-os-staging-app-111122223333.s3.ap-south-1.amazonaws.com"
}

run "without_a_files_origin_nothing_changes" {
  command = plan

  assert {
    condition     = length(aws_cloudfront_response_headers_policy.app) == 0
    error_message = "no app headers policy unless app_csp_files_origin is set"
  }
}

run "with_a_files_origin_the_pages_get_the_full_csp" {
  command = plan

  variables {
    app_csp_files_origin = "https://school-os-staging-files-111122223333.s3.ap-south-1.amazonaws.com"
  }

  assert {
    condition = (
      strcontains(local.app_csp, "script-src 'self' https://checkout.razorpay.com;")
      && !strcontains(local.app_csp, "unsafe-eval")
      && strcontains(local.app_csp, "connect-src 'self' https://school-os-staging-files-111122223333.s3.ap-south-1.amazonaws.com ")
      && strcontains(local.app_csp, "frame-ancestors 'none'")
    )
    error_message = "the app's CSP: strict scripts, this environment's bucket for uploads, no framing"
  }

  assert {
    condition     = one(aws_cloudfront_response_headers_policy.app[0].security_headers_config[0].content_security_policy).override == true
    error_message = "the app's own CSP replaces the shared frame-ancestors-only one"
  }
}

run "refuses_a_files_origin_that_is_not_an_s3_bucket" {
  command = plan

  variables {
    app_csp_files_origin = "https://evil.example"
  }

  expect_failures = [var.app_csp_files_origin]
}
