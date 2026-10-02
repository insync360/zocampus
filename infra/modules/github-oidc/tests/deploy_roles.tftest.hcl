# terraform test (plan only, no AWS calls): the trust and permission policies the deploy roles get.
# Run: terraform -chdir=infra/modules/github-oidc init -backend=false && terraform -chdir=infra/modules/github-oidc test

provider "aws" {
  region                      = "ap-south-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
}

override_data {
  target = data.aws_caller_identity.current
  values = {
    account_id = "111122223333"
  }
}

override_data {
  target = data.aws_iam_openid_connect_provider.github
  values = {
    arn = "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com"
  }
}

variables {
  environments = {
    staging = {
      app_bucket_name            = "school-os-staging-app"
      deploy_bucket_name         = "school-os-staging-deploy"
      asg_name                   = "school-os-staging-api"
      cloudfront_distribution_id = "E2STAGING"
    }
    production = {
      app_bucket_name            = "school-os-production-app"
      deploy_bucket_name         = "school-os-production-deploy"
      asg_name                   = "school-os-production-api"
      cloudfront_distribution_id = "E2PRODUCTION"
      kms_key_arns               = ["arn:aws:kms:ap-south-1:111122223333:key/abcd"]
    }
  }
}

run "one_role_per_environment_trusting_only_that_environment" {
  command = plan

  assert {
    condition     = aws_iam_role.deploy["staging"].name == "school-os-staging-github-deploy"
    error_message = "unexpected staging role name"
  }

  assert {
    condition = (
      jsondecode(data.aws_iam_policy_document.trust["staging"].json).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:sub"]
      == "repo:insync360/zocampus:environment:staging"
    )
    error_message = "the staging role must trust only the staging environment of insync360/zocampus"
  }

  assert {
    condition = (
      jsondecode(data.aws_iam_policy_document.trust["production"].json).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:sub"]
      == "repo:insync360/zocampus:environment:production"
    )
    error_message = "the production role must trust only the production environment"
  }

  assert {
    condition = (
      jsondecode(data.aws_iam_policy_document.trust["staging"].json).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:aud"]
      == "sts.amazonaws.com"
    )
    error_message = "the audience must be sts.amazonaws.com"
  }

  assert {
    condition     = length(aws_iam_openid_connect_provider.github) == 0
    error_message = "the provider is created only when create_oidc_provider is true"
  }
}

run "permissions_are_scoped_to_the_environment_resources" {
  command = plan

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.deploy["staging"].json).Statement : s.Resource if s.Sid == "InstanceRefresh"][0]
      == "arn:aws:autoscaling:ap-south-1:111122223333:autoScalingGroup:*:autoScalingGroupName/school-os-staging-api"
    )
    error_message = "instance refresh must be limited to the staging group"
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.deploy["production"].json).Statement : s.Resource if s.Sid == "CloudFrontInvalidation"][0]
      == "arn:aws:cloudfront::111122223333:distribution/E2PRODUCTION"
    )
    error_message = "invalidations must be limited to the production distribution"
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.deploy["staging"].json).Statement : s.Resource if s.Sid == "AppBucketWrite"][0]
      == "arn:aws:s3:::school-os-staging-app/*"
    )
    error_message = "app writes must be limited to the staging app bucket"
  }

  assert {
    condition = (
      length([for s in jsondecode(data.aws_iam_policy_document.deploy["staging"].json).Statement : s if s.Sid == "BucketEncryptionKeys"]) == 0
      && length([for s in jsondecode(data.aws_iam_policy_document.deploy["production"].json).Statement : s if s.Sid == "BucketEncryptionKeys"]) == 1
    )
    error_message = "KMS permissions appear only when kms_key_arns is set"
  }

  assert {
    condition = alltrue([
      for s in jsondecode(data.aws_iam_policy_document.deploy["production"].json).Statement :
      s.Resource != "*" if s.Sid != "InstanceRefreshStatus"
    ])
    error_message = "only the read-only describe statement may use Resource *"
  }
}

run "creates_the_provider_when_asked" {
  command = plan

  variables {
    create_oidc_provider = true
    environments         = {}
  }

  assert {
    condition     = length(aws_iam_openid_connect_provider.github) == 1 && length(aws_iam_role.deploy) == 0
    error_message = "with create_oidc_provider and no environments, only the provider is planned"
  }
}
