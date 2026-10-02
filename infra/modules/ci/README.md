# ci

The IAM role GitHub Actions assumes, through OIDC with no stored AWS keys, to deploy one environment. The OIDC identity provider itself is account-wide and is created once by `infra/bootstrap`.

**Trust:** `token.actions.githubusercontent.com` with audience `sts.amazonaws.com`, and the subject limited to `repo:<github_repository>:<subject>` for each entry in `github_subjects`:

- staging: `ref:refs/heads/main` and `environment:staging` (merges to main deploy automatically);
- production: `environment:production` only, so the workflow must run in the GitHub `production` environment, whose required reviewers give the approval step.

**Permissions** are the minimum for the deploy contract in `modules/compute`:

- put/get `s3://<deploy bucket>/server/*`;
- sync the app bucket (put/get/delete objects, list);
- create and read CloudFront invalidations on this distribution;
- read and write the release parameter;
- `ssm:SendCommand` with `AWS-RunShellScript`, only to instances tagged `Environment=<env>` and `Role=app`, and read the command results;
- start or cancel an instance refresh on this ASG, and the describe calls needed to watch a rollout.

It does **not** grant Terraform permissions. Running `terraform plan`/`apply` from CI would need a separate, broader role; for now infrastructure changes are applied by a person.

Outputs: `deploy_role_arn`.
