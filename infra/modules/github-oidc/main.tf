# GitHub Actions → AWS without stored keys: the GitHub OIDC identity provider and one deploy role per GitHub
# environment. The permissions cover exactly the steps in .github/workflows/deploy.yml (docs/backend/deploy.md).

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}
data "aws_region" "current" {}

locals {
  github_oidc_host = "token.actions.githubusercontent.com"
  account_id       = data.aws_caller_identity.current.account_id
  partition        = data.aws_partition.current.partition
  region           = data.aws_region.current.region

  # Trusted subjects per environment. "environment" (default): GitHub's default
  # sub claim, repo:<repo>:environment:<env>. "workflow_ref": the repository's
  # customised sub claim (include_claim_keys repo, context, job_workflow_ref;
  # see README), which also pins the reusable workflow file and the branch it
  # was loaded from.
  subject_repository = var.subject_repository != "" ? var.subject_repository : var.repository

  subjects = {
    for env, cfg in var.environments : env => (
      var.subject_mode == "environment"
      ? ["repo:${local.subject_repository}:environment:${env}"]
      : [
        for wf in cfg.allowed_workflows :
        "repo:${local.subject_repository}:environment:${env}:job_workflow_ref:${var.repository}/.github/workflows/${wf}@${var.workflow_ref}"
      ]
    )
  }

  oidc_provider_arn = (
    var.create_oidc_provider ? aws_iam_openid_connect_provider.github[0].arn :
    var.oidc_provider_arn != "" ? var.oidc_provider_arn :
    data.aws_iam_openid_connect_provider.github[0].arn
  )
}

resource "aws_iam_openid_connect_provider" "github" {
  count = var.create_oidc_provider ? 1 : 0

  url            = "https://${local.github_oidc_host}"
  client_id_list = ["sts.amazonaws.com"]
  tags           = var.tags
}

data "aws_iam_openid_connect_provider" "github" {
  count = !var.create_oidc_provider && var.oidc_provider_arn == "" ? 1 : 0

  url = "https://${local.github_oidc_host}"
}

# Trust: only jobs running in GitHub environment <env> of this repository. Environment-scoped subjects mean a pull
# request, another branch's workflow or a fork can never get these credentials; the environment's own protection
# rules (deployment branches, required reviewers) gate who reaches it.
data "aws_iam_policy_document" "trust" {
  for_each = var.environments

  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_host}:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.github_oidc_host}:sub"
      values   = local.subjects[each.key]
    }
  }
}

data "aws_iam_policy_document" "deploy" {
  for_each = var.environments

  # aws s3 sync / cp / rm on the app bucket (no reads needed: sync compares listings).
  statement {
    sid       = "AppBucketList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:${local.partition}:s3:::${each.value.app_bucket_name}"]
  }

  statement {
    sid       = "AppBucketWrite"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["arn:${local.partition}:s3:::${each.value.app_bucket_name}/*"]
  }

  # Release archives, server/current and server/history: read (rollback, history), write, prune.
  statement {
    sid       = "DeployBucketList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:${local.partition}:s3:::${each.value.deploy_bucket_name}"]
  }

  statement {
    sid     = "DeployBucketReadWrite"
    actions = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = [
      "arn:${local.partition}:s3:::${each.value.deploy_bucket_name}/server/*",
      "arn:${local.partition}:s3:::${each.value.deploy_bucket_name}/app/*",
    ]
  }

  statement {
    sid = "InstanceRefresh"
    # Cancel: the deploy cancels a refresh that overruns, so nothing keeps replacing instances after a failure.
    actions = ["autoscaling:StartInstanceRefresh", "autoscaling:CancelInstanceRefresh"]
    resources = [
      "arn:${local.partition}:autoscaling:${local.region}:${local.account_id}:autoScalingGroup:*:autoScalingGroupName/${each.value.asg_name}",
    ]
  }

  # Describe calls cannot be scoped to one group (AWS supports only "*" for them). They are read-only.
  statement {
    sid       = "InstanceRefreshStatus"
    actions   = ["autoscaling:DescribeInstanceRefreshes", "autoscaling:DescribeAutoScalingGroups"]
    resources = ["*"]
  }

  statement {
    sid     = "CloudFrontInvalidation"
    actions = ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation"]
    resources = [
      "arn:${local.partition}:cloudfront::${local.account_id}:distribution/${each.value.cloudfront_distribution_id}",
    ]
  }

  # Promotion copies the exact archives another environment (staging) verified:
  # read-only, release archives only, nothing else in that bucket.
  dynamic "statement" {
    for_each = each.value.promote_from_bucket_name == null ? [] : [1]
    content {
      sid     = "PromoteFromBucketRead"
      actions = ["s3:GetObject"]
      resources = [
        "arn:${local.partition}:s3:::${each.value.promote_from_bucket_name}/server/server-*.tgz",
        "arn:${local.partition}:s3:::${each.value.promote_from_bucket_name}/app/app-*.tgz",
      ]
    }
  }

  # The migrate step (scripts/deploy/migrate-remote.sh): sign in to the database as migrator with an IAM token, through
  # an SSM port-forwarding session on one of this environment's app servers, using only the Session document whose
  # destination is fixed to the database. SessionDocumentAccessCheck makes a StartSession without a document (a shell
  # on the instance, SSM-SessionManagerRunShell) need its own grant, which this role doesn't have. The role never
  # gets the master password (Secrets Manager); the first migration, which creates the roles, is run by an operator.
  dynamic "statement" {
    for_each = each.value.migrate == null ? [] : [1]
    content {
      sid       = "MigrateSignInAsMigrator"
      actions   = ["rds-db:connect"]
      resources = [each.value.migrate.db_user_arn]
    }
  }

  dynamic "statement" {
    for_each = each.value.migrate == null ? [] : [1]
    content {
      sid       = "MigrateTunnelDocument"
      actions   = ["ssm:StartSession"]
      resources = [each.value.migrate.tunnel_document_arn]
    }
  }

  dynamic "statement" {
    for_each = each.value.migrate == null ? [] : [1]
    content {
      sid       = "MigrateTunnelThroughAppServers"
      actions   = ["ssm:StartSession"]
      resources = ["arn:${local.partition}:ec2:${local.region}:${local.account_id}:instance/*"]

      dynamic "condition" {
        for_each = each.value.migrate.instance_tags
        content {
          test     = "StringEquals"
          variable = "ssm:resourceTag/${condition.key}"
          values   = [condition.value]
        }
      }

      condition {
        test     = "BoolIfExists"
        variable = "ssm:SessionDocumentAccessCheck"
        values   = ["true"]
      }
    }
  }

  dynamic "statement" {
    for_each = each.value.migrate == null ? [] : [1]
    content {
      sid       = "MigrateReadDatabaseSettings"
      actions   = ["ssm:GetParameters"]
      resources = each.value.migrate.parameter_arns
    }
  }

  # Lets the migrate step close its own tunnel session (best effort; an idle session also times out). The resource
  # condition is AWS's documented form for an assumed role (Session Manager tags each session with
  # aws:ssmmessages:session-id = the starter's role-id:session-name, i.e. its aws:userid). Terraform's $${...} escape
  # leaves the IAM variable literal.
  dynamic "statement" {
    for_each = each.value.migrate == null ? [] : [1]
    content {
      sid       = "MigrateEndOwnSessions"
      actions   = ["ssm:TerminateSession"]
      resources = ["arn:${local.partition}:ssm:${local.region}:${local.account_id}:session/*"]
      condition {
        test     = "StringLike"
        variable = "ssm:resourceTag/aws:ssmmessages:session-id"
        values   = ["$${aws:userid}*"]
      }
    }
  }

  # AWS's current Session Manager policy examples also grant the session's starter ssmmessages:OpenDataChannel on its
  # own sessions; without it the port-forwarding data channel may be refused.
  dynamic "statement" {
    for_each = each.value.migrate == null ? [] : [1]
    content {
      sid       = "MigrateOpenOwnDataChannel"
      actions   = ["ssmmessages:OpenDataChannel"]
      resources = ["arn:${local.partition}:ssm:*:*:session/$${aws:userid}-*"]
    }
  }

  dynamic "statement" {
    for_each = length(each.value.kms_key_arns) > 0 ? [1] : []
    content {
      sid       = "BucketEncryptionKeys"
      actions   = ["kms:Decrypt", "kms:GenerateDataKey"]
      resources = each.value.kms_key_arns
    }
  }
}

resource "aws_iam_role" "deploy" {
  for_each = var.environments

  name                 = "${var.name_prefix}-${each.key}-github-deploy"
  description          = "GitHub Actions deploys of ${var.repository} to ${each.key} (environment-scoped OIDC)"
  assume_role_policy   = data.aws_iam_policy_document.trust[each.key].json
  max_session_duration = var.max_session_duration
  tags                 = merge(var.tags, { Environment = each.key })
}

resource "aws_iam_role_policy" "deploy" {
  for_each = var.environments

  name   = "${var.name_prefix}-${each.key}-deploy"
  role   = aws_iam_role.deploy[each.key].id
  policy = data.aws_iam_policy_document.deploy[each.key].json
}
