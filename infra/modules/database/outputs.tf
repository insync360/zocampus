output "instance_id" {
  description = "DB instance identifier."
  value       = aws_db_instance.this.identifier
}

output "instance_arn" {
  value = aws_db_instance.this.arn
}

output "address" {
  description = "Endpoint hostname."
  value       = aws_db_instance.this.address
}

output "port" {
  value = aws_db_instance.this.port
}

output "db_name" {
  value = aws_db_instance.this.db_name
}

output "master_username" {
  value = aws_db_instance.this.username
}

output "master_user_secret_arn" {
  description = "Secrets Manager secret holding the master password (managed by RDS)."
  value       = aws_db_instance.this.master_user_secret[0].secret_arn
}

output "security_group_id" {
  value = aws_security_group.db.id
}

output "resource_id" {
  description = "The instance's DbiResourceId (db-...), part of every rds-db:connect ARN."
  value       = aws_db_instance.this.resource_id
}

output "dbuser_arn_prefix" {
  description = "arn:...:rds-db:<region>:<account>:dbuser:<resource id>; append /<database user> for rds-db:connect."
  value       = local.dbuser_arn_prefix
}

output "tunnel_document_name" {
  description = "SSM Session document that port-forwards to this database only (scripts/deploy/migrate-remote.sh)."
  value       = aws_ssm_document.db_tunnel.name
}

output "tunnel_document_arn" {
  value = aws_ssm_document.db_tunnel.arn
}
