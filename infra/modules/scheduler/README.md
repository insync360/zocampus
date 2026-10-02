# scheduler (staging only)

Runs staging only during office hours, 09:00–21:00 IST, with EventBridge Scheduler's universal targets (direct AWS SDK calls, no Lambda).

| Schedule    | UTC cron              | IST   | Action                                                               |
| ----------- | --------------------- | ----- | -------------------------------------------------------------------- |
| `db-start`  | `cron(15 3 * * ? *)`  | 08:45 | `rds:StartDBInstance` (needs ~5–10 min, so it starts before the app) |
| `asg-start` | `cron(30 3 * * ? *)`  | 09:00 | `autoscaling:UpdateAutoScalingGroup` MinSize/Desired back to 1       |
| `asg-stop`  | `cron(30 15 * * ? *)` | 21:00 | MinSize 0, Desired 0                                                 |
| `db-stop`   | `cron(30 15 * * ? *)` | 21:00 | `rds:StopDBInstance`                                                 |

- The role is assumable only by `scheduler.amazonaws.com` from this account, and may only update this ASG and stop or start this DB instance.
- Cost: free (EventBridge Scheduler includes 14 million invocations a month; this uses about 120).
- RDS restarts a stopped instance by itself after 7 days, which never matters here because it is started every morning.
- **Applying staging at night:** the ASG's `min_size` drifts to 0, so a plan between 21:00 and 09:00 shows `min_size 0 → 1` and applying it starts an instance early. Apply during the day, or expect that.
- If an action fails (for example the database is already stopped), the scheduler retries 3 times and then drops it; the next day's run is unaffected.

Outputs: `schedule_group_name`, `role_arn`.
