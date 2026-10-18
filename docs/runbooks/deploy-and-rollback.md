# Deploy and rollback

How a release reaches staging and production is in `docs/backend/deploy.md`. This page is what to do when you need to
deploy by hand, undo a deploy, or check one, and the rollback drill.

## Is it safe to deploy now?

Production deploys and rollbacks are refused 07:30 to 10:00 IST on school days, and on the dates in
`infra/blackout-dates.txt` (fee due dates, results days, exam days). Check any moment **[tested]**:

```sh
node scripts/deploy/blackout-check.mjs                                  # now: exit 0 = open, exit 1 = blackout
node scripts/deploy/blackout-check.mjs --now 2026-10-19T08:00:00+05:30  # "inside the 07:30–10:00 school-morning window"
node scripts/deploy/blackout-check.mjs --override "rollback of a broken release"   # exit 0, with a logged warning
```

In an emergency (the app is broken during the morning), a **rollback** with an override reason is the right call:
that is what the override is for. A new feature never is.

## Deploy

- **Staging:** every merge to `main` deploys by itself (GitHub → Actions → "Deploy staging"). Staging must be up
  (09:00 to 21:00 IST, [Staging office hours](staging-office-hours.md)) or the Migrate step fails.
- **Production:** GitHub → Actions → **Promote to production** → Run workflow, from `main`. Leave **sha** empty to
  promote what staging last verified. A production reviewer approves, then it rolls out.

What a successful deploy looks like: the run is green, and **[not run]**

```sh
curl -s https://<domain>/api/health    # "release" is the sha you deployed
```

## Roll back

**When:** a deploy made things worse and the cause is not obvious within 10 minutes. Undo first, investigate after.

1. GitHub → Actions → **Promote to production** → Run workflow:
   - **rollback**: ticked;
   - **sha**: empty (the release before the current one) or the sha to go back to;
   - **override_blackout**: a reason, if it is between 07:30 and 10:00 on a school day.
2. A production reviewer approves.
3. It restores the old app files, points `server/current` at the old release and replaces the servers (launch before
   terminate: there are never fewer than 2 healthy servers). **Migrations are not undone**: they are expand-only, so
   the older build runs against the newer schema.
4. Check: `curl -s https://<domain>/api/health` shows the old sha; the app loads. Open pages show "Update available"
   for the older app; that is expected ([Old version / update stuck](app-old-version.md)).
5. Post in the on-call channel what was rolled back and why.

Rolling back again keeps going back (it never returns to a release that was rolled back away from). A release from
before IAM sign-in is refused (`release.sh compatible`).

**Staging:** there is no rollback workflow: revert the commit on `main` (a pull request) and the revert deploys.

## When a deploy fails half-way

Nothing needs doing by hand in most cases (`docs/backend/deploy.md`, "When a rollout fails or is cancelled"):

- A failed or cancelled instance refresh puts `server/current` back first, then cancels; in production the recovery
  step replaces the servers with the previous release. The app is never switched (it goes up only after the servers).
- If the **smoke test** fails after a successful refresh, nothing is undone automatically: decide, then roll back.

Check what the servers are meant to run, and what they report **[not run]**:

```sh
aws s3 cp s3://school-os-production-deploy-<account id>/server/current -
aws s3 cp s3://school-os-production-deploy-<account id>/server/history - | tail -n 5
curl -s https://<domain>/api/health
```

## The rollback drill (Prompt 37)

Target (PRD, Prompt 37): **a rollback takes under 10 minutes**, start of the workflow to the old release answering.
**Not run yet** (it needs production, or staging with two releases and the workflow). To run it, outside the blackout:

1. On **staging**: note the current sha (`/api/health`), merge a harmless change, wait for its deploy, then revert it
   on `main` and time the revert's deploy from the merge to `/api/health` showing the old sha again. (Staging has one
   server, so expect a short gap if the refresh can't launch before terminating.)
2. On **production**, before the first school: promote a release, then run **Promote to production** with
   **rollback** ticked and time it from "Run workflow" to `/api/health` showing the old sha. Keep the time, the run
   link and anything that surprised you in `docs/runbooks/drill-log.md` (create it on the first drill).

What decides the time: the approval (a person), the instance refresh (each new server boots from the release archive
and must pass two health checks 15 s apart after a grace period; about 3 to 6 minutes for t4g.small), and the
CloudFront invalidation (1 to 3 minutes). The approval is the part most likely to blow the 10 minutes at 8 am: make
sure two reviewers can be reached in the morning ([contacts](contacts.md)).
