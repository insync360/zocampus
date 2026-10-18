# Cost spike

The plan is a lean stack (no NAT gateway, no Redis): 2 x t4g.small and a db.t4g.small in production, a smaller
staging that is off at night. The margin target is 80 to 85% of ₹10,000 a school a month, so a spike matters.

## How to check

1. Billing console → Cost Explorer → "Daily costs, grouped by Service", last 14 days. Or **[not run]** (Cost
   Explorer's API answers in us-east-1, and each call costs $0.01):
   ```sh
   aws ce get-cost-and-usage --region us-east-1 --time-period Start=2026-10-01,End=2026-10-18 \
     --granularity DAILY --metrics UnblendedCost --group-by Type=DIMENSION,Key=SERVICE \
     --query 'ResultsByTime[].[TimePeriod.Start, Groups[].[Keys[0], Metrics.UnblendedCost.Amount]]' --output json
   ```
   (Amounts are strings in USD; look for the service whose daily amount jumped.)
2. The usual suspects, by service:

| Service | Likely cause | Check |
| --- | --- | --- |
| EC2 (instances) | more app servers than 2 left running after a busy morning or a drill | command 1 below |
| EC2 (CPU credits) | t4g "unlimited" surplus credits in production after sustained CPU | the `app-cpu` alarm history |
| RDS | a restore-drill copy left running (`school-os-<env>-drill-...`); staging's database not stopped at night | command 2 below |
| S3 / CloudFront | traffic or storage growth; a loop downloading files | CloudFront → Reports → Popular objects |
| SES / SNS | an email loop | SES account dashboard |
| CloudWatch | a log flood (a component logging every request at a low level) | Log groups → stored bytes |
| Messaging (when SMS/WhatsApp exist) | a school's circulars; capped and billed back per school | platform console → Usage |

The two commands **[not run]**:

```sh
# 1. How many app servers each environment wants and runs:
aws autoscaling describe-auto-scaling-groups --region ap-south-1   --query 'AutoScalingGroups[].[AutoScalingGroupName,DesiredCapacity,length(Instances)]' --output text
# 2. Every database instance, its state and whether it is a drill copy:
aws rds describe-db-instances --region ap-south-1   --query 'DBInstances[].[DBInstanceIdentifier,DBInstanceStatus,DBInstanceClass]' --output text
```

## What to do

- A drill copy left running: delete it with the script, which deletes only tagged drill instances **[not run]**:
  `bash scripts/ops/restore-drill.sh <env> --teardown <its id> --confirm`.
- Extra app servers: `aws autoscaling set-desired-capacity ... --desired-capacity 2` (production) or wait for
  staging's 21:00 stop.
- Staging stayed up overnight: [Staging office hours](staging-office-hours.md).
- Anything else: tell the owner; set an AWS Budget alert if there is none (Billing → Budgets) with the owner.
