output "asg_name" {
  value = aws_autoscaling_group.app.name
}

output "asg_arn" {
  value = aws_autoscaling_group.app.arn
}

output "launch_template_id" {
  value = aws_launch_template.app.id
}

output "instance_role_name" {
  value = aws_iam_role.app.name
}

output "instance_role_arn" {
  value = aws_iam_role.app.arn
}

output "ami_id" {
  description = "AMI the launch template currently uses."
  value       = data.aws_ssm_parameter.al2023_arm64.insecure_value
}
