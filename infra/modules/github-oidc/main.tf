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
      values   = ["repo:${var.repository}:environment:${each.key}"]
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
