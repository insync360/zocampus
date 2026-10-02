data "aws_caller_identity" "current" {}
data "aws_region" "current" {}
data "aws_partition" "current" {}

locals {
  name       = "school-os-${var.environment}"
  region     = data.aws_region.current.region
  account_id = data.aws_caller_identity.current.account_id
  partition  = data.aws_partition.current.partition

  param_root     = "/school-os/${var.environment}"
  cw_config_name = "AmazonCloudWatch-school-os-${var.environment}"
}

# Amazon Linux 2023, ARM64 (Graviton), latest published image. A new AMI shows
# up in the plan as a new launch template version; applying it rolls the ASG.
data "aws_ssm_parameter" "al2023_arm64" {
  name = var.ami_ssm_parameter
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

  # server/current (the sha to boot) and server/server-<sha>.tgz. GetObject
  # only: without ListBucket a missing server/current reads as 403, which the
  # boot script treats as "no release yet" (see README).
  statement {
    sid       = "ReadReleases"
    actions   = ["s3:GetObject"]
    resources = ["${var.deploy_bucket_arn}/server/*"]
  }

  statement {
    sid       = "FilesBucketObjects"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${var.files_bucket_arn}/*"]
  }

  statement {
    sid       = "FilesBucketList"
    actions   = ["s3:ListBucket"]
    resources = [var.files_bucket_arn]
  }

  # Migrations run on an app instance (the database is private), and need the
  # master password to create roles. See the README's open question.
  dynamic "statement" {
    for_each = var.db_master_secret_arn == null ? [] : [1]
    content {
      sid       = "ReadDbMasterSecret"
      actions   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
      resources = [var.db_master_secret_arn]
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
  image_id               = data.aws_ssm_parameter.al2023_arm64.insecure_value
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

  lifecycle {
    # The staging scheduler changes capacity (0 at night).
    ignore_changes = [desired_capacity]
  }
}
