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

run "immutable_subjects_trust_the_repository_by_id" {
  command = plan

  variables {
    subject_repository = "insync360@248216871/zocampus@1401248614"
  }

  assert {
    condition = (
      jsondecode(data.aws_iam_policy_document.trust["staging"].json).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:sub"]
      == "repo:insync360@248216871/zocampus@1401248614:environment:staging"
    )
    error_message = "with subject_repository set, the staging role must trust the immutable subject only"
  }
}

run "subject_repository_must_carry_ids" {
  command = plan

  variables {
    subject_repository = "insync360/zocampus"
  }

  expect_failures = [var.subject_repository]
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
  assert {
    condition = (
      toset([for s in jsondecode(data.aws_iam_policy_document.deploy["production"].json).Statement : s.Resource if s.Sid == "DeployBucketReadWrite"][0])
      == toset([
        "arn:aws:s3:::school-os-production-deploy/server/*",
        "arn:aws:s3:::school-os-production-deploy/app/*",
      ])
      && [for s in jsondecode(data.aws_iam_policy_document.deploy["production"].json).Statement : s.Resource if s.Sid == "DeployBucketList"][0]
      == "arn:aws:s3:::school-os-production-deploy"
    )
    error_message = "the production role's deploy-bucket access must cover only its own deploy bucket"
  }

  assert {
    condition = (
      toset([for s in jsondecode(data.aws_iam_policy_document.deploy["staging"].json).Statement : s.Resource if s.Sid == "DeployBucketReadWrite"][0])
      == toset([
        "arn:aws:s3:::school-os-staging-deploy/server/*",
        "arn:aws:s3:::school-os-staging-deploy/app/*",
      ])
    )
    error_message = "the staging role's deploy-bucket access must cover only its own deploy bucket"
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

run "workflow_ref_mode_pins_environment_and_workflow" {
  command = plan

  variables {
    subject_mode = "workflow_ref"
    environments = {
      staging = {
        app_bucket_name            = "school-os-staging-app"
        deploy_bucket_name         = "school-os-staging-deploy"
        asg_name                   = "school-os-staging-api"
        cloudfront_distribution_id = "E2STAGING"
        allowed_workflows          = ["deploy.yml", "promote-production.yml"]
      }
      production = {
        app_bucket_name            = "school-os-production-app"
        deploy_bucket_name         = "school-os-production-deploy"
        asg_name                   = "school-os-production-api"
        cloudfront_distribution_id = "E2PRODUCTION"
      }
    }
  }

  assert {
    condition = (
      jsondecode(data.aws_iam_policy_document.trust["production"].json).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:sub"]
      == "repo:insync360/zocampus:environment:production:job_workflow_ref:insync360/zocampus/.github/workflows/deploy.yml@refs/heads/main"
    )
    error_message = "production must trust only deploy.yml from main, running in the production environment"
  }

  assert {
    condition = (
      toset(jsondecode(data.aws_iam_policy_document.trust["staging"].json).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:sub"])
      == toset([
        "repo:insync360/zocampus:environment:staging:job_workflow_ref:insync360/zocampus/.github/workflows/deploy.yml@refs/heads/main",
        "repo:insync360/zocampus:environment:staging:job_workflow_ref:insync360/zocampus/.github/workflows/promote-production.yml@refs/heads/main",
      ])
    )
    error_message = "staging must trust exactly its two workflows, from main"
  }
}

run "environment_mode_is_the_default" {
  command = plan

  assert {
    condition     = var.subject_mode == "environment"
    error_message = "subject_mode must default to environment (GitHub's default sub claim)"
  }

  assert {
    condition = (
      jsondecode(data.aws_iam_policy_document.trust["staging"].json).Statement[0].Condition.StringEquals["token.actions.githubusercontent.com:sub"]
      == "repo:insync360/zocampus:environment:staging"
    )
    error_message = "environment mode trusts the plain environment subject"
  }
}

run "rejects_an_unknown_subject_mode" {
  command = plan

  variables {
    subject_mode = "branch"
  }

  expect_failures = [var.subject_mode]
}

run "promotion_reads_only_the_source_release_archives" {
  command = plan

  variables {
    environments = {
      production = {
        app_bucket_name            = "school-os-production-app"
        deploy_bucket_name         = "school-os-production-deploy"
        asg_name                   = "school-os-production-api"
        cloudfront_distribution_id = "E2PRODUCTION"
        promote_from_bucket_name   = "school-os-staging-deploy"
      }
      staging = {
        app_bucket_name            = "school-os-staging-app"
        deploy_bucket_name         = "school-os-staging-deploy"
        asg_name                   = "school-os-staging-api"
        cloudfront_distribution_id = "E2STAGING"
      }
    }
  }

  assert {
    condition = (
      toset([for s in jsondecode(data.aws_iam_policy_document.deploy["production"].json).Statement : s.Resource if s.Sid == "PromoteFromBucketRead"][0])
      == toset([
        "arn:aws:s3:::school-os-staging-deploy/server/server-*.tgz",
        "arn:aws:s3:::school-os-staging-deploy/app/app-*.tgz",
      ])
    )
    error_message = "production may read only staging's release archives"
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.deploy["production"].json).Statement : s.Action if s.Sid == "PromoteFromBucketRead"][0]
      == "s3:GetObject"
    )
    error_message = "the cross-environment access must be read-only"
  }

  assert {
    condition     = length([for s in jsondecode(data.aws_iam_policy_document.deploy["staging"].json).Statement : s if s.Sid == "PromoteFromBucketRead"]) == 0
    error_message = "staging gets no cross-environment access"
  }
}

run "migrate_step_signs_in_as_migrator_through_the_database_tunnel_only" {
  command = plan

  variables {
    environments = {
      staging = {
        app_bucket_name            = "school-os-staging-app"
        deploy_bucket_name         = "school-os-staging-deploy"
        asg_name                   = "school-os-staging-api"
        cloudfront_distribution_id = "E2STAGING"
        migrate = {
          db_user_arn         = "arn:aws:rds-db:ap-south-1:111122223333:dbuser:db-ABC123/migrator"
          tunnel_document_arn = "arn:aws:ssm:ap-south-1:111122223333:document/school-os-staging-db-tunnel"
          instance_tags       = { Environment = "staging", Role = "app" }
          parameter_arns      = ["arn:aws:ssm:ap-south-1:111122223333:parameter/school-os/staging/app/DB_HOST"]
        }
      }
    }
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.deploy["staging"].json).Statement : s.Resource if s.Sid == "MigrateSignInAsMigrator"][0]
      == "arn:aws:rds-db:ap-south-1:111122223333:dbuser:db-ABC123/migrator"
    )
    error_message = "the deploy role signs in as migrator only"
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.deploy["staging"].json).Statement : s.Resource if s.Sid == "MigrateTunnelDocument"][0]
      == "arn:aws:ssm:ap-south-1:111122223333:document/school-os-staging-db-tunnel"
    )
    error_message = "sessions may use only the database tunnel document"
  }

  assert {
    condition = alltrue([
      for s in jsondecode(data.aws_iam_policy_document.deploy["staging"].json).Statement :
      s.Condition.StringEquals["ssm:resourceTag/Environment"] == "staging"
      && s.Condition.StringEquals["ssm:resourceTag/Role"] == "app"
      && s.Condition.BoolIfExists["ssm:SessionDocumentAccessCheck"] == "true"
      if s.Sid == "MigrateTunnelThroughAppServers"
    ])
    error_message = "sessions only on this environment's app servers, with the document access check (no default shell)"
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.deploy["staging"].json).Statement : s.Resource if s.Sid == "MigrateEndOwnSessions"][0]
      == "arn:aws:ssm:ap-south-1:111122223333:session/*"
      && [for s in jsondecode(data.aws_iam_policy_document.deploy["staging"].json).Statement : s.Condition.StringLike["ssm:resourceTag/aws:ssmmessages:session-id"] if s.Sid == "MigrateEndOwnSessions"][0]
      == "$${aws:userid}*"
    )
    error_message = "the role may terminate only its own sessions (session-id tag condition)"
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.deploy["staging"].json).Statement : s.Resource if s.Sid == "MigrateOpenOwnDataChannel"][0]
      == "arn:aws:ssm:*:*:session/$${aws:userid}-*"
    )
    error_message = "the role may open data channels on its own sessions only"
  }

  assert {
    condition = length([
      for s in jsondecode(data.aws_iam_policy_document.deploy["staging"].json).Statement : s
      if anytrue([for a in flatten([s.Action]) : startswith(a, "secretsmanager:") || a == "ssm:SendCommand" || a == "ssm:*"])
    ]) == 0
    error_message = "the deploy role must never read the master secret or run commands on instances"
  }
}

run "no_migrate_permissions_without_migrate" {
  command = plan

  assert {
    condition = length([
      for s in jsondecode(data.aws_iam_policy_document.deploy["production"].json).Statement : s
      if startswith(s.Sid, "Migrate")
    ]) == 0
    error_message = "migrate permissions only when configured"
  }
}

run "migrate_must_name_migrator" {
  command = plan

  variables {
    environments = {
      staging = {
        app_bucket_name            = "school-os-staging-app"
        deploy_bucket_name         = "school-os-staging-deploy"
        asg_name                   = "school-os-staging-api"
        cloudfront_distribution_id = "E2STAGING"
        migrate = {
          db_user_arn         = "arn:aws:rds-db:ap-south-1:111122223333:dbuser:db-ABC123/school_os_admin"
          tunnel_document_arn = "arn:aws:ssm:ap-south-1:111122223333:document/school-os-staging-db-tunnel"
          instance_tags       = { Environment = "staging" }
          parameter_arns      = []
        }
      }
    }
  }

  expect_failures = [var.environments]
}
