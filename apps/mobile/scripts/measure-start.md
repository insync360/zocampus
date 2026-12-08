# Measuring start-up time

Lane 3d changed what the app waits for before its first screen:

- The splash now waits only for the regular weight of the language the app opens in. That is Plus Jakarta, plus Noto Devanagari or Noto Kannada for Hindi or Kannada.
- Before, it waited for all 13 faces.
- The other weights and the other scripts load behind the first screen (`src/fonts.ts`, `app/_layout.tsx`).

The numbers below compare a build from before the change with a build from after it, on the same phone. They come from the owner's phone check. No build is made for this note.

There are two measures:

1. **`adb shell am start -W`**: Android's own launch timing. `TotalTime` runs from the tap to the first frame the app draws. With a splash screen, that first frame is the splash.
2. **The `first_screen` trace**: Firebase Performance, defined in `src/reporting.ts`. It runs from the moment the JS bundle starts (`initReporting`) to the first tab showing its data (`markFirstScreen` in `app/(parent)/index.tsx` and `app/(staff)/index.tsx`). It is the time a person waits for something useful.
   - The trace runs only in a release build with a Firebase app (`reportingAllowed()`), and only when the app opens on the first tab. A launch that goes to sign-in, or opens on a notification's screen, is dropped.

## Before you start

- Use one phone, plugged in, with USB debugging on. Check it is connected with `adb devices`.
- Use release builds, both of the same variant: one from before lane 3d and one from after. Debug builds load the bundle from Metro, so their times mean nothing.
- Sign in once on each build, so that a launch opens on the first tab, not on sign-in.
- Close other apps. Keep the phone on the same Wi-Fi or data, and the same battery-saver setting, for every run.

The package is `in.zocampus.app` for production and `in.zocampus.app.staging` for staging. The examples use staging.

## 1. Cold start with `am start -W`

A cold start means the app's process isn't running. `am force-stop` ensures that.

```sh
PKG=in.zocampus.app.staging
for i in 1 2 3 4 5 6 7 8 9 10; do
  adb shell am force-stop $PKG
  sleep 2
  adb shell am start -W -n $PKG/.MainActivity | grep -E "TotalTime|WaitTime"
  sleep 5
done
```

- Note `TotalTime` for each of the 10 runs.
- Drop the first run: it warms the disk cache.
- Take the median of the other nine.
- If `.MainActivity` isn't found, get the launcher activity with `adb shell cmd package resolve-activity --brief $PKG`.

Because the splash is the first frame, `TotalTime` hardly changes with this lane. The splash's own end is what moved. To see it, measure `first_screen`.

## 2. Time to the first screen (`first_screen`)

### Firebase console

1. Open Performance, then Custom traces, then `first_screen`, for the variant's Firebase project.
2. Filter by app version: the before build and the after build each have their own `versionCode`.
3. Compare the medians (the 50th percentile) and the 90th percentiles.

Traces reach the console after a delay of up to about 12 hours, so leave the runs time to arrive.

### On the phone, straight away

Performance logs each trace it sends once its debug logging is on:

```sh
adb shell setprop log.tag.FirebasePerformance DEBUG
adb logcat -c
# Launch cold as in step 1, about ten times, then:
adb logcat -d -s FirebasePerformance | grep -i "first_screen"
```

Each launch logs a line with the trace's duration. Take the median, as in step 1. When you're done, turn the logging off again:

```sh
adb shell setprop log.tag.FirebasePerformance INFO
```

## 3. Recording the result

Note these for each build:

- the phone model and its Android version;
- the variant and the `versionCode`;
- the language the app was in. English waits for one face, Hindi and Kannada for two.
- the median and the slowest `TotalTime`;
- the median and the slowest `first_screen`.

The before and after numbers go in the lane 3d report's start-up section, which currently says they are owed to this check.

## What else to watch on the phone

- **The first screen's fonts.** Until the other weights arrive, headings ask for the regular face with a bold weight, which Android may draw bolder. That is meant to last a fraction of a second. If a font fails to load, the text it was for is drawn in the phone's system font, not in the app's own. Headings, Hindi or Kannada in a different-looking font after the first second mean a font failed to load: report it.
- **Text size at 200%.** Set the largest font in Settings, then Display, then Font size, then open each tab:
  - Nothing should be cut off.
  - The attendance register's status codes should move under the names.
  - Tab labels grow to 130% and the tab bar grows with them.
