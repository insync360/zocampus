output "app_bucket_name" {
  value = aws_s3_bucket.this["app"].bucket
}

output "app_bucket_arn" {
  value = aws_s3_bucket.this["app"].arn
}

output "app_bucket_regional_domain_name" {
  value = aws_s3_bucket.this["app"].bucket_regional_domain_name
}

output "files_bucket_name" {
  value = aws_s3_bucket.this["files"].bucket
}

output "files_bucket_arn" {
  value = aws_s3_bucket.this["files"].arn
}

output "deploy_bucket_name" {
  value = aws_s3_bucket.this["deploy"].bucket
}

output "deploy_bucket_arn" {
  value = aws_s3_bucket.this["deploy"].arn
}
