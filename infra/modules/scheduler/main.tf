locals {
  name = "school-os-${var.environment}"
  tz   = "Asia/Kolkata"
}

data "aws_caller_identity" "current" {}

# ---------------------------------------------------------------------------
# App servers: ASG scheduled actions (native, no IAM role needed). They change
# only desired capacity (min stays 0, max unchanged), and the ASG's desired
# capacity is not managed by Terraform in staging (null), so applying at any
# hour shows no drift.
# ---------------------------------------------------------------------------

resource "aws_autoscaling_schedule" "app_start" {
  scheduled_action_name  = "office-hours-start"
  autoscaling_group_name = var.asg_name
  recurrence             = var.app_start_cron
  time_zone              = local.tz
  min_size               = var.asg_min_size
  max_size               = var.asg_max_size
  desired_capacity       = var.asg_office_hours_capacity
}

resource "aws_autoscaling_schedule" "app_stop" {
  scheduled_action_name  = "office-hours-stop"
  autoscaling_group_name = var.asg_name
  recurrence             = var.stop_cron
  time_zone              = local.tz
  min_size               = var.asg_min_size
  max_size               = var.asg_max_size
  desired_capacity       = 0
}

# ---------------------------------------------------------------------------
# Database: EventBridge Scheduler (RDS has no native schedule), in IST.
# ---------------------------------------------------------------------------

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

resource "aws_iam_role" "scheduler" {
  name               = "${local.name}-office-hours"
  assume_role_policy = data.aws_iam_policy_document.assume_scheduler.json
}

data "aws_iam_policy_document" "scheduler" {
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

resource "aws_scheduler_schedule" "db_stop" {
  name                         = "db-stop"
  group_name                   = aws_scheduler_schedule_group.this.name
  description                  = "Stop the database at 21:00 IST"
  schedule_expression          = "cron(${var.db_stop_cron})"
  schedule_expression_timezone = local.tz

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
  schedule_expression          = "cron(${var.db_start_cron})"
  schedule_expression_timezone = local.tz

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

# A stop or start that fails (after retries) or is dropped pages someone:
# otherwise the database could silently stay up all night, or stay down.
resource "aws_cloudwatch_metric_alarm" "scheduler_errors" {
  count = var.enable_error_alarm ? 1 : 0

  alarm_name          = "${local.name}-office-hours-schedule-errors"
  alarm_description   = "An office-hours database start/stop failed or was dropped (EventBridge Scheduler group ${aws_scheduler_schedule_group.this.name})."
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [var.alarm_topic_arn]
  ok_actions          = [var.alarm_topic_arn]

  metric_query {
    id          = "errors"
    label       = "Target errors + dropped invocations"
    return_data = true
    expression  = "FILL(te, 0) + FILL(dr, 0)"
  }

  metric_query {
    id = "te"
    metric {
      namespace   = "AWS/Scheduler"
      metric_name = "TargetErrorCount"
      period      = 300
      stat        = "Sum"
      dimensions  = { ScheduleGroup = aws_scheduler_schedule_group.this.name }
    }
  }

  metric_query {
    id = "dr"
    metric {
      namespace   = "AWS/Scheduler"
      metric_name = "InvocationDroppedCount"
      period      = 300
      stat        = "Sum"
      dimensions  = { ScheduleGroup = aws_scheduler_schedule_group.this.name }
    }
  }
}
