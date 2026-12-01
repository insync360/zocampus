# terraform test (plan only, no AWS calls): what the app servers' instance role may do.
# Run: terraform -chdir=infra/modules/compute init -backend=false && terraform -chdir=infra/modules/compute test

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

variables {
  environment           = "staging"
  subnet_ids            = ["subnet-aaaa1111", "subnet-bbbb2222"]
  app_security_group_id = "sg-0123456789abcdef0"
  target_group_arns     = ["arn:aws:elasticloadbalancing:ap-south-1:111122223333:targetgroup/school-os-staging-app/abc"]
  min_size              = 0
  max_size              = 2
  ami_id                = "ami-0cf36b0c962e50fd7"
  deploy_bucket_name    = "school-os-staging-deploy-111122223333"
  deploy_bucket_arn     = "arn:aws:s3:::school-os-staging-deploy-111122223333"
  files_bucket_arn      = "arn:aws:s3:::school-os-staging-files-111122223333"
  app_log_group_name    = "/school-os/staging/app"
  system_log_group_name = "/school-os/staging/system"
  db_connect_arns       = ["arn:aws:rds-db:ap-south-1:111122223333:dbuser:db-ABCDEFGHIJKL0123456789/app_user"]
}

run "instance_role_has_no_secret_or_key_access" {
  command = plan

  assert {
    condition = alltrue(flatten([
      for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : [
        for a in flatten([s.Action]) : !startswith(a, "secretsmanager:") && !startswith(a, "kms:")
      ]
    ]))
    error_message = "the instance role must not read Secrets Manager (the RDS master password) or use KMS keys directly"
  }

  assert {
    condition = (
      length([for p in [aws_iam_role_policy_attachment.ssm_core.policy_arn, aws_iam_role_policy_attachment.cloudwatch_agent.policy_arn] : p if strcontains(p, "SecretsManager")]) == 0
    )
    error_message = "no Secrets Manager managed policy may be attached"
  }
}

run "release_pointer_listing_is_limited_to_server_current" {
  command = plan

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Condition.StringEquals["s3:prefix"] if s.Sid == "CheckReleasePointer"][0]
      == "server/current"
    )
    error_message = "ListBucket on the deploy bucket must be conditioned on s3:prefix = server/current"
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Action if s.Sid == "CheckReleasePointer"][0] == "s3:ListBucket"
      && [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Resource if s.Sid == "CheckReleasePointer"][0] == "arn:aws:s3:::school-os-staging-deploy-111122223333"
    )
    error_message = "the listing grant must be ListBucket on the deploy bucket only"
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Resource if s.Sid == "ReadReleases"][0]
      == "arn:aws:s3:::school-os-staging-deploy-111122223333/server/*"
    )
    error_message = "release reads must be limited to server/* in the deploy bucket"
  }

  assert {
    condition = (
      length([for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s if contains(flatten([s.Action]), "s3:ListBucket") && s.Resource == "arn:aws:s3:::school-os-staging-deploy-111122223333" && s.Sid != "CheckReleasePointer"]) == 0
    )
    error_message = "no other statement may list the deploy bucket"
  }
}

run "uses_the_pinned_ami" {
  command = plan

  assert {
    condition     = aws_launch_template.app.image_id == "ami-0cf36b0c962e50fd7" && length(data.aws_ssm_parameter.al2023_arm64) == 0
    error_message = "the launch template must use the pinned AMI, with no SSM lookup"
  }

  assert {
    condition     = aws_launch_template.app.metadata_options[0].http_tokens == "required"
    error_message = "IMDSv2 must be required"
  }
}

run "requires_a_pinned_ami_or_the_opt_in" {
  command = plan

  variables {
    ami_id = null
  }

  expect_failures = [var.ami_id]
}

run "signs_in_to_the_database_as_app_user_only" {
  command = plan

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Action if s.Sid == "ConnectToDatabaseAsAppRoles"][0] == "rds-db:connect"
      && [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Resource if s.Sid == "ConnectToDatabaseAsAppRoles"][0] == "arn:aws:rds-db:ap-south-1:111122223333:dbuser:db-ABCDEFGHIJKL0123456789/app_user"
    )
    error_message = "the instance role must have rds-db:connect for app_user, on exactly one dbuser ARN"
  }

  assert {
    condition = length([
      for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s
      if anytrue([for a in flatten([s.Action]) : startswith(a, "rds-db:") || startswith(a, "rds:")]) && s.Sid != "ConnectToDatabaseAsAppRoles"
    ]) == 0
    error_message = "no other statement may grant RDS or rds-db actions"
  }

  assert {
    condition = alltrue(flatten([
      for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : [
        for r in flatten([s.Resource]) : !endswith(r, "/migrator")
      ]
    ]))
    error_message = "the app servers must never be able to sign in as migrator"
  }
}

run "refuses_a_migrator_grant" {
  command = plan

  variables {
    db_connect_arns = ["arn:aws:rds-db:ap-south-1:111122223333:dbuser:db-ABCDEFGHIJKL0123456789/migrator"]
  }

  expect_failures = [var.db_connect_arns]
}

run "documents_grant_is_get_and_put_on_schools_only" {
  command = plan

  variables {
    files_documents_only = true
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Resource if s.Sid == "FilesBucketDocuments"][0]
      == "arn:aws:s3:::school-os-staging-files-111122223333/schools/*"
      && toset(flatten([[for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Action if s.Sid == "FilesBucketDocuments"][0]]))
      == toset(["s3:GetObject", "s3:PutObject"])
    )
    error_message = "documents: s3:GetObject and s3:PutObject on schools/* in the files bucket, nothing else"
  }

  assert {
    condition = length([
      for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s
      if s.Sid != "FilesBucketDocuments" && anytrue([for r in flatten([s.Resource]) : startswith(r, "arn:aws:s3:::school-os-staging-files-111122223333")])
    ]) == 0
    error_message = "no other statement may touch the files bucket (no delete, no listing)"
  }
}

run "files_grant_is_unchanged_without_documents" {
  command = plan

  assert {
    condition = (
      length([for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s if s.Sid == "FilesBucketDocuments"]) == 0
      && [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Resource if s.Sid == "FilesBucketObjects"][0] == "arn:aws:s3:::school-os-staging-files-111122223333/*"
      && [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Resource if s.Sid == "FilesBucketList"][0] == "arn:aws:s3:::school-os-staging-files-111122223333"
    )
    error_message = "files_documents_only = false must keep the earlier files-bucket statements"
  }
}

run "school_deletion_adds_delete_and_list_on_schools_only" {
  command = plan

  variables {
    files_documents_only  = true
    files_school_deletion = true
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Resource if s.Sid == "FilesBucketSchoolDeletion"][0]
      == "arn:aws:s3:::school-os-staging-files-111122223333/schools/*"
      && toset(flatten([[for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Action if s.Sid == "FilesBucketSchoolDeletion"][0]]))
      == toset(["s3:DeleteObject"])
    )
    error_message = "offboarding: s3:DeleteObject on schools/* only"
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Condition.StringLike["s3:prefix"] if s.Sid == "FilesBucketListSchools"][0]
      == "schools/*"
    )
    error_message = "offboarding: listing only under schools/"
  }
}

run "school_deletion_is_off_by_default" {
  command = plan

  variables {
    files_documents_only = true
  }

  assert {
    condition     = length([for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s if contains(["FilesBucketSchoolDeletion", "FilesBucketListSchools"], s.Sid)]) == 0
    error_message = "no delete or listing unless files_school_deletion is set"
  }
}

run "ai_is_off_by_default" {
  command = plan

  assert {
    condition     = !strcontains(data.aws_iam_policy_document.app.json, "bedrock:")
    error_message = "no Bedrock access unless ai_model is set"
  }
}

run "ai_grant_is_one_inference_profile" {
  command = plan

  variables {
    ai_model = "global.openai.gpt-5.4"
  }

  assert {
    condition = (
      toset([for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Resource if s.Sid == "InvokeAiProfile"][0])
      == toset([
        "arn:aws:bedrock:ap-south-1:111122223333:inference-profile/global.openai.gpt-5.4",
        "arn:aws:bedrock:ap-south-1:111122223333:project/default",
      ])
    )
    error_message = "only the named profile (and the account's default Bedrock project)"
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Resource if s.Sid == "InvokeAiModelThroughProfile"][0]
      == "arn:aws:bedrock:*::foundation-model/openai.gpt-5.4"
      && [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Condition.StringEquals["bedrock:InferenceProfileArn"] if s.Sid == "InvokeAiModelThroughProfile"][0]
      == "arn:aws:bedrock:ap-south-1:111122223333:inference-profile/global.openai.gpt-5.4"
    )
    error_message = "the model only through that profile"
  }
}

run "ai_grant_of_a_plain_model_is_this_region_only" {
  command = plan

  variables {
    ai_model = "openai.gpt-oss-120b-1:0"
  }

  assert {
    condition = (
      [for s in jsondecode(data.aws_iam_policy_document.app.json).Statement : s.Resource if can(regex("Ai", s.Sid))]
      == ["arn:aws:bedrock:ap-south-1::foundation-model/openai.gpt-oss-120b-1:0"]
    )
    error_message = "one model, in this region, and nothing else"
  }
}

run "refuses_a_model_that_needs_a_profile" {
  command = plan

  variables {
    ai_model = "openai.gpt-5.4"
  }

  expect_failures = [var.ai_model]
}
