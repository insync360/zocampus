# The first 15 minutes

One page. Print it. Follow it in order when the app is broken or an alarm fires, before reading anything else.

**Schools mark attendance 7:45 to 9:30 am.** Between 7:30 and 10:00 on a school day, fixing it now beats fixing it
properly: roll back first, investigate after.

## Minute 0 to 2: is it real?

1. Open the app yourself. `<domain>` below is the environment's address: staging is `staging.zocampus.in` (schools
   at `<school>.staging.zocampus.in`, the demo school `aarambh.staging.zocampus.in`); production has no domain yet,
   so until it does use its CloudFront address (`terraform output cloudfront_domain` in `infra/envs/production`, or
   the GitHub production environment's `CLOUDFRONT_DOMAIN` variable).
2. Ask the API directly:
   ```sh
   curl -s https://<domain>/api/health          # {"status":"ok","release":"<sha>",...}: the server is up
   curl -s https://<domain>/api/health/ready    # all three "ok": database, migrations, jobs
   ```
   **[tested]** against a local copy of the API (`http://127.0.0.1:3037`, see [load-test.md](load-test.md)).
   - `/api/health` does not answer, or 502/504, or a 503 error page from CloudFront or the load balancer (not our
     JSON): the servers are down. Go to
     [A server lost](server-failover.md).
   - `/api/health` answers 503 with `"reason":"auth_key_missing"`: the servers run but are missing a key (a
     configuration problem, not a crash): [unhealthy-hosts](alarms.md#unhealthy-hosts-a-server-is-failing-its-health-check).
   - `/api/health` is ok but `/api/health/ready` says `"database":"fail"`: go to [Database down](database-down.md).
   - Both ok, but people see errors: keep going.
3. Which alarms are firing right now? **[not run]**
   ```sh
   aws cloudwatch describe-alarms --region ap-south-1 --alarm-name-prefix school-os-production \
     --state-value ALARM --query 'MetricAlarms[].[AlarmName,StateReason]' --output text
   ```

## Minute 2 to 5: tell people

4. Post in the on-call channel: "Investigating: <what you see>, started <time>." ([contacts](contacts.md))
5. If schools are affected during the morning, post an incident notice from the platform console's Support page
   (`/platform/support`, notices). The schools' banners and the public status page show it.

## Minute 5 to 10: what changed?

6. Was there a deploy in the last hour? GitHub → Actions → "Deploy staging" / "Promote to production". Or **[not run]**:
   ```sh
   aws s3 cp s3://school-os-production-deploy-<account id>/server/history - | tail -n 3
   ```
   **A deploy in the last hour and things broke: roll it back now** ([Deploy and rollback](deploy-and-rollback.md),
   about 10 minutes). The blackout rule refuses deploys and rollbacks 7:30 to 10:00; give an override reason.
7. What do the servers say? The last 15 minutes of errors: **[not run]**
   ```sh
   aws logs tail /school-os/production/app --region ap-south-1 --since 15m \
     --filter-pattern '{ $.level = "error" }' --format short
   ```
   - `database unavailable` lines: the API could not get a database connection in 2 seconds and told people to try
     again (503 with Retry-After). A few during a busy minute are expected; hundreds mean [Database down](database-down.md)
     or [database busy](alarms.md#db-cpu-and-db-connections-the-database-is-busy).
   - `unhandled error` lines: a bug. Note the `requestId` and the path; it goes to Sentry too.

## Minute 10 to 15: decide

8. If you can't see the cause by now, escalate (call the next person on [contacts](contacts.md)); don't stay alone.
9. Write down, as you go: what you saw, when, what you did. It becomes the incident note.
10. Personal data shown to the wrong person, or a database or bucket open to the internet: stop here and follow
    [Suspected data leak](data-leak.md) at once.

## Things never to do

- Don't delete or "clean up" anything in the database, a bucket or the deploy bucket to make an error go away.
- Don't run `terraform apply` to fix an incident unless the runbook says so and the owner agreed.
- Don't restore over the live database. A restore always goes to a **new** instance ([Restore](restore.md)).
- Don't send messages to parents from the console to "test" something.
