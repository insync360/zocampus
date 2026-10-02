# storage

Three private S3 buckets per environment, named `school-os-<env>-<purpose>-<account id>`. All have Block Public Access on, `BucketOwnerEnforced` ownership (no ACLs) and encryption at rest.

| Bucket   | Purpose                                                                                                                                                                             | Encryption                                              | Versioning | Lifecycle                                                                                                                                                                          |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`    | The React build, served only through CloudFront (OAC). Its bucket policy is in `modules/edge`.                                                                                      | SSE-S3 (OAC can't use the AWS-managed `aws/s3` KMS key) | off        | none                                                                                                                                                                               |
| `files`  | Uploaded files (signed URLs only, 5-minute expiry, set by the API).                                                                                                                 | SSE-KMS `aws/s3` + bucket key                           | on         | production: Intelligent-Tiering after 90 days; staging: delete after 30 days. Old versions deleted after `files_noncurrent_version_days`.                                          |
| `deploy` | Releases, as specified in `docs/backend/deploy.md`: `server/server-<sha>.tgz`, `app/app-<sha>.tgz`, `server/current` (the sha instances boot), `server/history`, `server/verified`. | SSE-S3                                                  | on         | **no expiry of current objects**: `server/current` must never vanish, and the deploy workflow prunes archives itself (it keeps 10). Superseded versions are deleted after 30 days. |

The `files` and `deploy` buckets deny any request not made over TLS.

Not here yet: CORS on the files bucket for browser uploads. Add it with the upload endpoint, when the allowed origin (the CloudFront or custom domain) is known.

Outputs: `app_bucket_name`, `app_bucket_arn`, `app_bucket_regional_domain_name`, `files_bucket_name`, `files_bucket_arn`, `deploy_bucket_name`, `deploy_bucket_arn`.
