locals {
  name = "school-os-${var.environment}"
}

data "aws_iam_policy_document" "assume_scheduler" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

data "aws_caller_identity" "current" {}

resource "aws_iam_role" "scheduler" {
  name               = "${local.name}-office-hours"
  assume_role_policy = data.aws_iam_policy_document.assume_scheduler.json
}

data "aws_iam_policy_document" "scheduler" {
  statement {
    actions   = ["autoscaling:UpdateAutoScalingGroup"]
    resources = [var.asg_arn]
  }

  statement {
    actions   = ["rds:StopDBInstance", "rds:StartDBInstance"]
    resources = [var.db_instance_arn]
  }
}

resource "aws_iam_role_policy" "scheduler" {
  name   = "office-hours"
  role   = aws_iam_role.scheduler.id
  policy = data.aws_iam_policy_document.scheduler.json
}

resource "aws_scheduler_schedule_group" "this" {
  name = "${local.name}-office-hours"
}

# All expressions are UTC. IST = UTC + 5:30.
#   21:00 IST = 15:30 UTC (stop)
#   08:45 IST = 03:15 UTC (start the database; it takes ~5-10 minutes)
#   09:00 IST = 03:30 UTC (start the app servers)

resource "aws_scheduler_schedule" "asg_stop" {
  name                         = "asg-stop"
  group_name                   = aws_scheduler_schedule_group.this.name
  description                  = "Scale the app servers to 0 at 21:00 IST"
  schedule_expression          = var.stop_cron_utc
  schedule_expression_timezone = "UTC"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = "arn:aws:scheduler:::aws-sdk:autoscaling:updateAutoScalingGroup"
    role_arn = aws_iam_role.scheduler.arn
    input = jsonencode({
      AutoScalingGroupName = var.asg_name
      MinSize              = 0
      DesiredCapacity      = 0
    })

    retry_policy {
      maximum_retry_attempts = 3
    }
  }
}

resource "aws_scheduler_schedule" "asg_start" {
  name                         = "asg-start"
  group_name                   = aws_scheduler_schedule_group.this.name
  description                  = "Scale the app servers back up at 09:00 IST"
  schedule_expression          = var.app_start_cron_utc
  schedule_expression_timezone = "UTC"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = "arn:aws:scheduler:::aws-sdk:autoscaling:updateAutoScalingGroup"
    role_arn = aws_iam_role.scheduler.arn
    input = jsonencode({
      AutoScalingGroupName = var.asg_name
      MinSize              = var.asg_min_size
      DesiredCapacity      = var.asg_desired_capacity
    })

    retry_policy {
      maximum_retry_attempts = 3
    }
  }
}

resource "aws_scheduler_schedule" "db_stop" {
  name                         = "db-stop"
  group_name                   = aws_scheduler_schedule_group.this.name
  description                  = "Stop the database at 21:00 IST"
  schedule_expression          = var.stop_cron_utc
  schedule_expression_timezone = "UTC"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = "arn:aws:scheduler:::aws-sdk:rds:stopDBInstance"
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ DbInstanceIdentifier = var.db_instance_id })

    retry_policy {
      maximum_retry_attempts = 3
    }
  }
}

resource "aws_scheduler_schedule" "db_start" {
  name                         = "db-start"
  group_name                   = aws_scheduler_schedule_group.this.name
  description                  = "Start the database at 08:45 IST, ahead of the app servers"
  schedule_expression          = var.db_start_cron_utc
  schedule_expression_timezone = "UTC"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = "arn:aws:scheduler:::aws-sdk:rds:startDBInstance"
    role_arn = aws_iam_role.scheduler.arn
    input    = jsonencode({ DbInstanceIdentifier = var.db_instance_id })

    retry_policy {
      maximum_retry_attempts = 3
    }
  }
}
