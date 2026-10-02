# storage

Three private S3 buckets per environment, named `school-os-<env>-<purpose>-<account id>`. All have Block Public Access on, `BucketOwnerEnforced` ownership (no ACLs) and encryption at rest.

| Bucket | Purpose | Encryption | Versioning | Lifecycle |
|---|---|---|---|---|
| `app` | The React build, served only through CloudFront (OAC). Its bucket policy is in `modules/edge`. | SSE-S3 (OAC can't use the AWS-managed `aws/s3` KMS key) | off | none |
| `files` | Uploaded files (signed URLs only, 5-minute expiry, set by the API). | SSE-KMS `aws/s3` + bucket key | on | production: Intelligent-Tiering after 90 days; staging: delete after 30 days. Old versions deleted after `files_noncurrent_version_days`. |
| `deploy` | Server build artifacts `server/server-<sha>.tgz` (see `modules/compute`). | SSE-S3 | on | artifacts deleted after 90 days |

The `files` and `deploy` buckets deny any request not made over TLS.

Not here yet: CORS on the files bucket for browser uploads. Add it with the upload endpoint, when the allowed origin (the CloudFront or custom domain) is known.

Outputs: `app_bucket_name`, `app_bucket_arn`, `app_bucket_regional_domain_name`, `files_bucket_name`, `files_bucket_arn`, `deploy_bucket_name`, `deploy_bucket_arn`.
