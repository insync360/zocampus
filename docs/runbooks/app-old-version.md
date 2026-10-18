# The app shows an old version, or "Update" does nothing

The app is an installable web app with a service worker (`public/sw.js`, Prompt 38). It keeps one cache **per build**
(`zocampus-app-<version>`) holding that build's shell (`index.html`, its entry script and stylesheet, icons, the
offline page) and its hashed `/assets/` files. **It never caches anything under `/api/`**, so data is always live:
an "old version" is only the screens.

## How a new version reaches a phone (the deploy order)

The deploy (`docs/backend/deploy.md`, steps 5 to 9) uploads the new build's hashed `/assets/` files first, rolls the
servers, then uploads `sw.js` and the other unhashed files, and `index.html` **last**, all `no-cache`, then
invalidates `/index.html` and `/` in CloudFront. In the moment between `sw.js` and `index.html`, a phone can fetch the
new worker while the old `index.html` is still served: **the new worker refuses to install then** (it checks that the
served `index.html` is its own build), and simply tries again at the next check. So a worker never holds another
build's shell.

On the phone:

- A page that loads after the deploy gets the new `index.html` from the network (page loads are network-first), and
  the new worker takes over silently.
- A page that was **already open** on the old build shows **"Update available → Update"**; pressing it reloads once
  into the new build. Until then it keeps working on the old screens against the new API (the API stays compatible
  with the previous app: that is why the app switches only after the servers).
- Offline, or with no answer within 4 s, the kept `index.html` of the build the worker holds is shown.

## Someone says they see an old version

1. Ask them to **close every tab of the app (or the installed app) and open it again**, online. That is enough in
   almost every case.
2. Check what the site serves now **[not run]**:
   ```sh
   curl -sI https://<domain>/index.html | grep -iE 'cache-control|last-modified|etag'
   curl -s https://<domain>/sw.js | head -c 300      # the build's version is in its BUILD constant
   ```
   `index.html` and `sw.js` must say `Cache-Control: no-cache`. If `index.html` is old a few minutes after a deploy,
   the CloudFront invalidation did not finish: re-run it (`bash scripts/deploy/invalidate-app.sh <distribution id>`,
   **[not run]**).
3. Still old on one phone: Chrome → the site's settings → "Delete data" (or uninstall and reinstall the installed
   app). Attendance saved offline is in the phone's own queue for that person: ask them to let it send first (the
   app shows "Saved on this phone, will send when online" until it has).

## "Update" does nothing

- The new worker is still waiting to install because the old `index.html` was being served (the deploy's moment
  above, or a stale CloudFront edge): wait a minute, reload, and it installs.
- After a **rollback**, the "new" build is the older one; the update offer works the same way.
- If it never resolves on one device, clear the site's data (step 3).

**Escalate** to a developer if many people report it after a deploy: check that the deploy's "Switch the app" and
"Invalidate" steps finished.
