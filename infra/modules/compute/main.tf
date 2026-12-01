data "aws_caller_identity" "current" {}
data "aws_region" "current" {}
data "aws_partition" "current" {}

locals {
  name       = "school-os-${var.environment}"
  region     = data.aws_region.current.region
  account_id = data.aws_caller_identity.current.account_id
  partition  = data.aws_partition.current.partition

  ai_model_plain   = var.ai_model != null && startswith(coalesce(var.ai_model, "-"), "openai.")
  ai_model_profile = var.ai_model != null && !local.ai_model_plain
  bedrock_region   = "arn:${data.aws_partition.current.partition}:bedrock:${data.aws_region.current.region}"
  bedrock_account  = "${local.bedrock_region}:${data.aws_caller_identity.current.account_id}"

  param_root     = "/school-os/${var.environment}"
  cw_config_name = "AmazonCloudWatch-school-os-${var.environment}"
}

# The AMI is pinned (var.ami_id) so a plan never changes it by surprise; a new
# image is rolled deliberately by changing ami_id in terraform.tfvars, which
# creates a new launch template version and an instance refresh. Following
# AWS's latest published image is an explicit opt-in (use_latest_ami).
data "aws_ssm_parameter" "al2023_arm64" {
  count = var.use_latest_ami ? 1 : 0
  name  = var.ami_ssm_parameter
}

locals {
  ami_id = var.use_latest_ami ? data.aws_ssm_parameter.al2023_arm64[0].insecure_value : var.ami_id
}

# ---------------------------------------------------------------------------
# Instance role
# ---------------------------------------------------------------------------

data "aws_iam_policy_document" "assume_ec2" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "app" {
  name               = "${local.name}-app"
  assume_role_policy = data.aws_iam_policy_document.assume_ec2.json
}

resource "aws_iam_role_policy_attachment" "ssm_core" {
  role       = aws_iam_role.app.name
  policy_arn = "arn:${local.partition}:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy_attachment" "cloudwatch_agent" {
  role       = aws_iam_role.app.name
  policy_arn = "arn:${local.partition}:iam::aws:policy/CloudWatchAgentServerPolicy"
}

data "aws_iam_policy_document" "app" {
  statement {
    sid     = "ReadOwnEnvironmentParameters"
    actions = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath"]
    resources = [
      "arn:${local.partition}:ssm:${local.region}:${local.account_id}:parameter${local.param_root}",
      "arn:${local.partition}:ssm:${local.region}:${local.account_id}:parameter${local.param_root}/*",
    ]
  }

  # server/current (the sha to boot) and server/server-<sha>.tgz.
  statement {
    sid       = "ReadReleases"
    actions   = ["s3:GetObject"]
    resources = ["${var.deploy_bucket_arn}/server/*"]
  }

  # Lets the boot script ask "does server/current exist?" with a listing of
  # exactly that key, so "nothing deployed yet" is a positive answer rather
  # than an inferred 403. Only that one prefix can be listed.
  statement {
    sid       = "CheckReleasePointer"
    actions   = ["s3:ListBucket"]
    resources = [var.deploy_bucket_arn]
    condition {
      test     = "StringEquals"
      variable = "s3:prefix"
      values   = ["server/current"]
    }
  }

  # Documents (Prompt 9; files_documents_only): the API signs presigned PUT and
  # GET links and makes one signed HEAD (authorised by s3:GetObject), all on
  # schools/<schoolId>/<students|staff>/... (server/src/storage/files.ts
  # documentKey). Nothing else: no delete, no listing (a missing key answers
  # 403, which the API reads as "not uploaded"). The bucket's aws/s3 KMS key
  # lets any principal allowed to use S3 in this account encrypt and decrypt
  # through S3, so no kms: grant is needed.
  dynamic "statement" {
    for_each = var.files_documents_only ? [1] : []
    content {
      sid       = "FilesBucketDocuments"
      actions   = ["s3:GetObject", "s3:PutObject"]
      resources = ["${var.files_bucket_arn}/schools/*"]
    }
  }

  # Prompt 35's offboarding deletes every file of a school (schools/<school>/...), page by page from a listing
  # (server/src/storage/s3.ts list and delete). Only with files_school_deletion, which needs the owner's OK: deleting
  # stays limited to schools/*, and listing to keys under schools/. (The bucket is versioned: a delete leaves a delete
  # marker, and the noncurrent version goes with the bucket's lifecycle rule.)
  dynamic "statement" {
    for_each = var.files_documents_only && var.files_school_deletion ? [1] : []
    content {
      sid       = "FilesBucketSchoolDeletion"
      actions   = ["s3:DeleteObject"]
      resources = ["${var.files_bucket_arn}/schools/*"]
    }
  }

  dynamic "statement" {
    for_each = var.files_documents_only && var.files_school_deletion ? [1] : []
    content {
      sid       = "FilesBucketListSchools"
      actions   = ["s3:ListBucket"]
      resources = [var.files_bucket_arn]
      condition {
        test     = "StringLike"
        variable = "s3:prefix"
        values   = ["schools/*"]
      }
    }
  }

  # Before documents: read, write and delete anywhere in the files bucket.
  dynamic "statement" {
    for_each = var.files_documents_only ? [] : [1]
    content {
      sid       = "FilesBucketObjects"
      actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
      resources = ["${var.files_bucket_arn}/*"]
    }
  }

  dynamic "statement" {
    for_each = var.files_documents_only ? [] : [1]
    content {
      sid       = "FilesBucketList"
      actions   = ["s3:ListBucket"]
      resources = [var.files_bucket_arn]
    }
  }

  # "Write with AI" (server/src/ai): one Bedrock model (ai_model). A plain model (openai.gpt-oss-120b-1:0) is called in this
  # region only. An inference profile (global.… or in.…) is authorized on the profile, on the account's default Bedrock
  # project (OpenAI models), and on the model in every region it routes to, reachable only through that profile.
  dynamic "statement" {
    for_each = local.ai_model_plain ? [1] : []
    content {
      sid       = "InvokeAiModel"
      actions   = ["bedrock:InvokeModel"]
      resources = ["${local.bedrock_region}::foundation-model/${var.ai_model}"]
    }
  }
  dynamic "statement" {
    for_each = local.ai_model_profile ? [1] : []
    content {
      sid       = "InvokeAiProfile"
      actions   = ["bedrock:InvokeModel"]
      resources = ["${local.bedrock_account}:inference-profile/${var.ai_model}", "${local.bedrock_account}:project/default"]
    }
  }
  dynamic "statement" {
    for_each = local.ai_model_profile ? [1] : []
    content {
      sid       = "InvokeAiModelThroughProfile"
      actions   = ["bedrock:InvokeModel"]
      resources = ["arn:${local.partition}:bedrock:*::foundation-model/${replace(var.ai_model, "/^(global|in)\\./", "")}"]
      condition {
        test     = "StringEquals"
        variable = "bedrock:InferenceProfileArn"
        values   = ["${local.bedrock_account}:inference-profile/${var.ai_model}"]
      }
    }
  }

  # Sign in to Postgres as the app's own database roles with IAM tokens
  # (app_user; platform_app once the server uses it). Never migrator: the
  # migrate step runs from the deploy workflow through an SSM tunnel
  # (scripts/deploy/migrate-remote.sh), so a compromised app server can't run
  # DDL. No access to the RDS master-password secret either.
  dynamic "statement" {
    for_each = length(var.db_connect_arns) > 0 ? [1] : []
    content {
      sid       = "ConnectToDatabaseAsAppRoles"
      actions   = ["rds-db:connect"]
      resources = var.db_connect_arns
    }
  }
}

resource "aws_iam_role_policy" "app" {
  name   = "school-os-app"
  role   = aws_iam_role.app.id
  policy = data.aws_iam_policy_document.app.json
}

resource "aws_iam_instance_profile" "app" {
  name = "${local.name}-app"
  role = aws_iam_role.app.name
}

# ---------------------------------------------------------------------------
# CloudWatch agent configuration (fetched by the instance at boot)
# ---------------------------------------------------------------------------

resource "aws_ssm_parameter" "cloudwatch_agent_config" {
  name = local.cw_config_name
  type = "String"
  tier = "Standard"
  value = jsonencode({
    agent = {
      metrics_collection_interval = 60
      run_as_user                 = "root"
      omit_hostname               = true # no per-host dimension: keeps custom metrics per ASG
    }
    metrics = {
      namespace = "CWAgent"
      # One series per ASG (not per instance) keeps custom-metric cost flat.
      append_dimensions      = { AutoScalingGroupName = "$${aws:AutoScalingGroupName}" }
      aggregation_dimensions = [["AutoScalingGroupName"]]
      metrics_collected = {
        mem = {
          measurement = ["mem_used_percent"]
        }
        disk = {
          measurement = ["used_percent"]
          resources   = ["/"]
          drop_device = true
        }
      }
    }
    logs = {
      logs_collected = {
        files = {
          collect_list = [
            {
              file_path         = "/var/log/school-os/app.log"
              log_group_name    = var.app_log_group_name
              log_stream_name   = "{instance_id}"
              retention_in_days = -1
            },
            {
              file_path         = "/var/log/school-os/release.log"
              log_group_name    = var.system_log_group_name
              log_stream_name   = "{instance_id}/release"
              retention_in_days = -1
            },
            {
              file_path         = "/var/log/school-os-bootstrap.log"
              log_group_name    = var.system_log_group_name
              log_stream_name   = "{instance_id}/bootstrap"
              retention_in_days = -1
            },
          ]
        }
      }
    }
  })
}

# ---------------------------------------------------------------------------
# Launch template + Auto Scaling group
# ---------------------------------------------------------------------------

resource "aws_launch_template" "app" {
  name                   = "${local.name}-app"
  description            = "School OS API (${var.environment})"
  image_id               = local.ami_id
  instance_type          = var.instance_type
  update_default_version = true

  iam_instance_profile {
    arn = aws_iam_instance_profile.app.arn
  }

  # Public IPv4 for outbound internet (SSM, CloudWatch, package repos, later
  # SES/SMS/WhatsApp/payment APIs). Inbound is restricted to the ALB by the
  # security group. See the README for the cost trade-off vs NAT/endpoints.
  network_interfaces {
    associate_public_ip_address = true
    delete_on_termination       = true
    security_groups             = [var.app_security_group_id]
  }

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required" # IMDSv2 only
    http_put_response_hop_limit = 1
    instance_metadata_tags      = "disabled"
  }

  block_device_mappings {
    device_name = "/dev/xvda"
    ebs {
      volume_type           = "gp3"
      volume_size           = var.root_volume_gb
      encrypted             = true
      delete_on_termination = true
    }
  }

  credit_specification {
    cpu_credits = var.cpu_credits
  }

  monitoring {
    enabled = false # basic (5-minute) monitoring is free
  }

  user_data = base64encode(templatefile("${path.module}/user_data.sh.tftpl", {
    environment    = var.environment
    region         = local.region
    app_port       = var.app_port
    deploy_bucket  = var.deploy_bucket_name
    param_root     = local.param_root
    cw_config_name = local.cw_config_name
  }))

  tag_specifications {
    resource_type = "instance"
    tags          = merge(var.tags, { Name = "${local.name}-app", Role = "app" })
  }

  tag_specifications {
    resource_type = "volume"
    tags          = merge(var.tags, { Name = "${local.name}-app" })
  }

  tag_specifications {
    resource_type = "network-interface"
    tags          = merge(var.tags, { Name = "${local.name}-app" })
  }

  depends_on = [aws_ssm_parameter.cloudwatch_agent_config]
}

resource "aws_autoscaling_group" "app" {
  name                = "${local.name}-app"
  vpc_zone_identifier = var.subnet_ids
  min_size            = var.min_size
  max_size            = var.max_size
  desired_capacity    = var.desired_capacity
  target_group_arns   = var.target_group_arns

  health_check_type         = "ELB"
  health_check_grace_period = 300
  default_instance_warmup   = 120

  enabled_metrics = [
    "GroupDesiredCapacity",
    "GroupInServiceInstances",
    "GroupPendingInstances",
    "GroupTerminatingInstances",
    "GroupTotalInstances",
  ]

  launch_template {
    id      = aws_launch_template.app.id
    version = aws_launch_template.app.latest_version
  }

  # Rolling replacement whenever the launch template changes (new AMI, user
  # data). Code deploys start their own refresh from GitHub Actions
  # (scripts/deploy/instance-refresh.sh) with the same percentages.
  instance_refresh {
    strategy = "Rolling"
    preferences {
      min_healthy_percentage = var.refresh_min_healthy
      max_healthy_percentage = var.refresh_max_healthy
      instance_warmup        = 120
      skip_matching          = false
    }
  }

  tag {
    key                 = "Name"
    value               = "${local.name}-app"
    propagate_at_launch = true
  }

  # No ignore_changes: production's desired capacity is managed here. In
  # staging desired_capacity is null (unmanaged) and owned by the office-hours
  # scheduled actions (modules/scheduler), so nothing drifts at night.
}
