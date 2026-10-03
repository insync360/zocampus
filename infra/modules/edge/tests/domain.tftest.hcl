# terraform test (plan only, no AWS calls): the custom domain on CloudFront, its certificate and its DNS records.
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

run "no_domain_keeps_the_cloudfront_certificate" {
  command = plan

  assert {
    condition     = length(aws_acm_certificate.this) == 0 && length(aws_route53_record.alias) == 0 && length(aws_route53_record.acm_validation) == 0
    error_message = "without a domain there is no certificate and no DNS record"
  }

  assert {
    condition     = try(length(aws_cloudfront_distribution.this.aliases), 0) == 0 && aws_cloudfront_distribution.this.viewer_certificate[0].cloudfront_default_certificate
    error_message = "without a domain the distribution keeps its *.cloudfront.net certificate and no aliases"
  }
}

run "staging_domain_with_dns" {
  command = plan

  variables {
    domain_name   = "staging.zocampus.in"
    attach_domain = true
    dns_zone_name = "zocampus.in"
  }

  assert {
    condition = (
      aws_acm_certificate.this[0].domain_name == "staging.zocampus.in" &&
      contains(aws_acm_certificate.this[0].subject_alternative_names, "*.staging.zocampus.in") &&
      length(setsubtract(aws_acm_certificate.this[0].subject_alternative_names, ["staging.zocampus.in", "*.staging.zocampus.in"])) == 0
    )
    error_message = "the certificate covers staging.zocampus.in and *.staging.zocampus.in only"
  }

  assert {
    condition     = aws_acm_certificate.this[0].validation_method == "DNS"
    error_message = "the certificate is DNS-validated"
  }

  assert {
    condition     = keys(aws_route53_record.acm_validation) == ["staging.zocampus.in"]
    error_message = "the apex and the wildcard share one validation record, written once"
  }

  assert {
    condition     = toset(aws_cloudfront_distribution.this.aliases) == toset(["staging.zocampus.in", "*.staging.zocampus.in"])
    error_message = "the distribution answers for staging.zocampus.in and the school subdomains"
  }

  assert {
    condition = (
      !aws_cloudfront_distribution.this.viewer_certificate[0].cloudfront_default_certificate &&
      aws_cloudfront_distribution.this.viewer_certificate[0].minimum_protocol_version == "TLSv1.2_2021" &&
      aws_cloudfront_distribution.this.viewer_certificate[0].ssl_support_method == "sni-only"
    )
    error_message = "with the domain: the ACM certificate, SNI, TLS 1.2 or newer"
  }

  assert {
    condition = toset(keys(aws_route53_record.alias)) == toset([
      "staging.zocampus.in A", "staging.zocampus.in AAAA", "*.staging.zocampus.in A", "*.staging.zocampus.in AAAA",
    ])
    error_message = "A and AAAA aliases for the domain and its wildcard"
  }

  assert {
    condition     = alltrue([for r in aws_route53_record.alias : r.zone_id == "Z038277367HXAF2ECN4V" && !one(r.alias).evaluate_target_health])
    error_message = "the aliases go into the shared zone"
  }
}

run "certificate_without_attaching" {
  command = plan

  variables {
    domain_name   = "zocampus.in"
    attach_domain = false
    dns_zone_name = "zocampus.in"
  }

  assert {
    condition     = length(aws_acm_certificate.this) == 1 && length(aws_route53_record.acm_validation) == 1
    error_message = "the certificate and its validation record come first"
  }

  assert {
    condition     = length(aws_route53_record.alias) == 0 && try(length(aws_cloudfront_distribution.this.aliases), 0) == 0
    error_message = "no name points at the distribution until attach_domain"
  }
}

run "domain_outside_the_zone_is_refused" {
  command = plan

  variables {
    domain_name   = "staging.zocampus.in.attacker.com"
    attach_domain = true
    dns_zone_name = "zocampus.in"
  }

  expect_failures = [var.dns_zone_name]
}
