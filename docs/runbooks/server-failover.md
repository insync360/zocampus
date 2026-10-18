# A server lost (and the failover drill)

Production runs **2 app servers** (t4g.small) in two zones behind the load balancer, in the Auto Scaling group
`school-os-production-app` (minimum 2, maximum 4). Staging runs 1, during office hours only. The load balancer checks
`GET /api/health` on each every 15 s; 3 failures take a server out of rotation, and the Auto Scaling group replaces it
(health check grace 300 s). Target (PRD): **recovery within 15 minutes after losing a server**.

## One server down

Usually nothing to do: the other server takes the traffic, and a replacement boots by itself (3 to 6 minutes).
Requests that were on the lost server at that moment fail; the app and the attendance queue retry them.

Check, and replace by hand if it is slow to happen **[not run]**:

```sh
aws autoscaling describe-auto-scaling-groups --region ap-south-1 --auto-scaling-group-names school-os-production-app \
  --query 'AutoScalingGroups[0].Instances[].[InstanceId,AvailabilityZone,LifecycleState,HealthStatus]' --output text
aws autoscaling terminate-instance-in-auto-scaling-group --region ap-south-1 \
  --instance-id <i-...> --no-should-decrement-desired-capacity
```

**Why a replacement might not come up:** the release archive is missing from the deploy bucket, Parameter Store is
missing a value the build needs ("Invalid configuration" in `/var/log/school-os/app.log`), or the AMI changed. A
replacement that fails the same way as the lost one means the build or the configuration: roll back
([Deploy and rollback](deploy-and-rollback.md)).

## Both servers down

1. [The first 15 minutes](first-15-minutes.md).
2. Is the Auto Scaling group trying? `describe-auto-scaling-groups` above, and its activity **[not run]**:
   ```sh
   aws autoscaling describe-scaling-activities --region ap-south-1 --auto-scaling-group-name school-os-production-app \
     --max-items 5 --query 'Activities[].[StartTime,StatusCode,Description,StatusMessage]' --output text
   ```
3. On a server that is running but unhealthy (Session Manager → start a session) **[not run]**:
   ```sh
   sudo systemctl status school-os --no-pager
   sudo tail -n 100 /var/log/school-os/app.log
   sudo systemctl restart school-os
   ```
4. Still down after 10 minutes: roll back to the previous release.

## The failover drill (Prompt 37)

Target: **terminating one server during traffic causes no failed requests beyond retries.** Not run yet: it needs
two real servers and the owner's OK. Two ways, outside the blackout:

- **Staging, scaled to two servers for the drill** (the load tooling's only AWS target): with the owner's OK, raise
  the group to 2 (`aws autoscaling update-auto-scaling-group --region ap-south-1 --auto-scaling-group-name
  school-os-staging-app --desired-capacity 2`; its maximum is 2), seed the synthetic schools and start the load test
  ([load-test.md](load-test.md), "A staging run"), then terminate one server as below. Put it back to 1 afterwards.
- **Production before its first school:** the load tooling refuses production on purpose. Use steady traffic of your
  own instead, and count anything that isn't 200:
  ```sh
  while sleep 1; do curl -s -o /dev/null -w '%{http_code} ' https://<domain>/api/health/ready; done
  ```

Then:

1. Terminate one server **without** lowering the desired count (the command above), and note the time.
2. Watch: the k6 report's failed requests, `read_retries` and `submit_retries` (or your loop's non-200s); the load
   balancer's `HTTPCode_ELB_5XX_Count` in CloudWatch.
3. Pass: no request failed after its retry (`submit_gave_up` = 0, and no flow stopped), and the replacement is
   healthy within 15 minutes. Record it in `docs/runbooks/drill-log.md`.

What to expect, from the code:

- **A termination the Auto Scaling group starts** (scale-in, instance refresh): systemd sends SIGTERM; the API stops
  taking new connections, finishes in-flight requests (10 s, then 10 more), stops its job worker and exits
  (`server/README.md`, "Shutdown"). The load balancer drains the server first (deregistration delay 30 s). Few or no failed
  requests.
- **An abrupt loss** (the drill's terminate, a zone failure): requests in flight on that server fail at once, and for
  up to 45 s (3 failed checks) the load balancer still sends it some new requests, which fail. Clients retry: reads
  through the app's normal reload, writes with the same Idempotency-Key so nothing is done twice. Jobs that server had
  taken are picked up again by the other server's pg-boss after their expiry.
- Locally, Prompt 37 checked the part that can be checked on one machine: an API with no free database connection
  answers 503 with Retry-After (not 500), and the retried write goes through once
  (`server/src/__tests__/integration/api.test.ts`, "a full connection pool").
