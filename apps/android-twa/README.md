# Zocampus for Android (Trusted Web Activity)

The Play Store app is the web app in a Trusted Web Activity (TWA): Chrome shows our pages full screen, under the app's
own icon and name, with web push delivered as the app's own notifications. There is no second code base: a new web
deploy is a new app version for everyone, without a Play release. A Play release is needed only to change what is in
this folder (name, icons, colours, the school list, Android settings).

This folder is the project **definition**. The Android project itself (Gradle files, `app/`) is generated from it by
[Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap) and is git-ignored.

| File                        | What it is                                                                                                                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `twa-manifest.json`         | Bubblewrap's input. **Generated** by `npm run twa:manifest` from `shared/appIdentity.ts`, `schools.json` and `release.json`; a test fails while it is out of date. Don't edit it by hand. |
| `schools.json`              | Every school's subdomain label. Each becomes a trusted origin (`<school>.zocampus.in`), so its pages show without a browser bar.                                                          |
| `release.json`              | `versionCode` (one higher for every upload to Play) and `versionName`.                                                                                                                    |
| `signing-fingerprints.json` | The SHA-256 fingerprints of the app's signing certificates. Public values, not secrets. The build turns them into `/.well-known/assetlinks.json`. Empty until the owner has a key.        |
| `store/`                    | The Play listing: text in English, Hindi and Kannada (`listing.json`), the 512 px icon, the 1024 × 500 feature graphic and phone screenshots.                                             |
| `.gitignore`                | Keeps keystores, passwords and every generated file out of git.                                                                                                                           |

## How one app serves every school

Every school has its own address and its own sign-in cookies (`__Host-` cookies are tied to one host), but an app
opens one fixed address. So:

1. The app opens **`https://app.zocampus.in/?source=twa`**. `app` is a reserved name, so the server treats it as the
   root address (the parent's school picker), and the wildcard certificate and CloudFront alias already cover it.
2. The root address remembers, on the phone, the school the person uses (`src/lib/appHome.ts`): a parent signs in
   with their number there and is sent to their school (one school straight away, several through the picker); a staff
   member types their school's address once. At the next launch the root address sends them straight on to
   `https://<school>.zocampus.in/`, where their session already is. This happens only in a window of the app (a launch with `?source=twa`, or a standalone app window on a phone
   that has launched the app before); in a Chrome tab the root address always shows the sign-in and picker, so a mistyped address can
   never keep anyone from it. A staff member's typed address is not checked before it is remembered; a wrong one
   shows "There is no school at this address" with "Not your school? Choose another" right under it.
3. Every school's address is in `additionalTrustedOrigins` (from `schools.json`), and every address serves the same
   `/.well-known/assetlinks.json`, so Chrome verifies each one and shows it full screen.
4. "Not your school? Choose another" on a school's sign-in page (inside the app only) goes back with `?forget=1`.

**Adding a school** to the app = add its subdomain to `schools.json`, bump `versionCode`, `npm run twa:manifest`,
rebuild and upload. Until that release reaches a phone the school still works in the app, but its pages show Chrome's
small address bar (a Custom Tab), because its origin is not yet trusted. Nothing breaks.

Why not one app address for every school? Sign-in, cookies and the school's identity are built on the school's own
host (Prompt 5). Moving every school onto one host would change the auth module; this design leaves it alone.

## Building it (the owner, on a machine with the Android toolchain)

Bubblewrap needs Node, a JDK 17 and the Android SDK; on first run `bubblewrap doctor` offers to download both into
`~/.bubblewrap`. **The Android build was not run while writing this**: this machine had no JDK or Android SDK, and
installing them was out of scope.

```
npm i -g @bubblewrap/cli                  # once; note the version you installed here
cd apps/android-twa
bubblewrap doctor                         # checks (or installs) the JDK and the Android SDK
bubblewrap update --manifest=./twa-manifest.json --skipVersionUpgrade
                                          # writes the Android project from twa-manifest.json (git-ignored)
bubblewrap build --skipPwaValidation      # asks for the keystore passwords; writes app-release-bundle.aab
                                          # (and a signed APK for a test phone)
```

`bubblewrap update` downloads the icons from `https://app.zocampus.in/icons/…`, so the web app must be deployed on
that domain first (for staging, use the test app below).

An unsigned debug build for a quick look: after `bubblewrap update`, run `./gradlew assembleDebug` in this folder. It
installs on a phone with `adb install app/build/outputs/apk/debug/app-debug.apk`, but its debug certificate isn't in
`assetlinks.json`, so it shows an address bar unless you add the debug fingerprint for that test.

## The staging test app

`staging/` defines a second app, "Zocampus Test" (`in.zocampus.app.staging`), that opens `app.staging.zocampus.in`. It
has its own key and is never uploaded to Play. `npm run twa:manifest` writes its `twa-manifest.json` and
`assetlinks.json`. The links file is not part of the web build, because production is given the archive staging
verified: `publish-app.sh activate` puts it on staging's app bucket and on no other.

Build it in a folder outside the repo whose path has no spaces: copy `staging/twa-manifest.json` there, then
`bubblewrap update --manifest=./twa-manifest.json --skipVersionUpgrade`,
`bubblewrap build --skipPwaValidation --skipSigning`, and sign with
`apksigner sign --ks <test keystore> --ks-key-alias test --ks-pass file:<password file> <apk>`. The key lives outside
the repo. Whoever loses it makes a new one, changes `staging/signing-fingerprints.json`, deploys staging, and
uninstalls the old test app before installing the new one.

## Signing (the owner)

1. Create the **upload key** once, and keep it outside the repo (a password manager plus an offline copy):
   `keytool -genkeypair -v -keystore upload-keystore.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000`.
   Put the file at `apps/android-twa/upload-keystore.jks` only while building (it is git-ignored). Never commit it,
   never paste its password anywhere in the repo.
2. In Play Console, opt in to **Play App Signing** (the default). Google keeps the app signing key; you upload bundles
   signed with your upload key.
3. Play Console → _Test and release → App integrity → App signing_ shows two certificates. Copy the **SHA-256** of the
   **app signing key** (and, so the APK you install from your own machine also verifies, the upload key's) into
   `signing-fingerprints.json`:

   ```json
   { "sha256": ["AA:BB:…(32 pairs)…", "CC:DD:…"] }
   ```

   The build refuses anything that isn't 32 upper-case hex pairs. Deploy the web app: every school address then serves
   them in `/.well-known/assetlinks.json`. Check with
   `curl -i https://aarambh.zocampus.in/.well-known/assetlinks.json` (200, `application/json`, no redirect) and with
   Google's _Statement List Generator and Tester_.

4. Keep `twa-manifest.json`'s `fingerprints` empty: Bubblewrap only uses it to print a sample `assetlinks.json`.

## Push inside the app

`enableNotifications: true` turns on notification delegation: when the site (a school's address) asks for notification
permission inside the app, Android asks for the app's permission (Android 13+ shows its own dialog), and pushes appear
as the app's notifications, with the app's icon. The service worker is the same one the web uses; a tap opens the
notification's screen in the app. Nothing on the server changes: a push subscription made inside the app is one more
device in `push_subscriptions`.

## Settings, and why

| Setting                      | Value                             | Why                                                                                                           |
| ---------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `packageId`                  | `in.zocampus.app`                 | The reverse of zocampus.in. Permanent once published.                                                         |
| `host` / `startUrl`          | `app.zocampus.in`, `/?source=twa` | The root address; see above. `source=twa` tells the web app it runs inside the app (no install offers there). |
| `minSdkVersion`              | 24 (Android 7)                    | The screens need Chrome 111+ (Tailwind v4 CSS); Android 6 stops at Chrome 106, Android 7 reaches 119.         |
| `display`                    | `standalone`                      | Android's status bar stays; the app looks like an app.                                                        |
| `orientation`                | `default`                         | Phones held either way, tablets too.                                                                          |
| `fallbackType`               | `customtabs`                      | A phone without a TWA-capable browser still opens the app, with a small address bar.                          |
| `enableSiteSettingsShortcut` | true                              | A long-press shortcut to the app's site settings (notifications, storage).                                    |
