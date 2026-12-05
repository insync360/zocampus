# ZoCampus mobile app (Expo)

`npm run mobile:start` (staging API unless `APP_VARIANT=production` is set), `npm run mobile:test`, `npm run mobile:typecheck`.
`APP_VARIANT` picks the package id and API host at build time; unset means staging. Production builds come from the `production` EAS profile.

## Dependencies

All versions are pinned exactly; Expo packages follow SDK 58's `bundledNativeModules`.

| Package                                                                           | Why                                                                                    |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `expo`                                                                            | The SDK: build tooling, Metro config, prebuild.                                        |
| `react`, `react-native`                                                           | Same React 19.3.0 as the web app, so npm hoists a single copy.                         |
| `expo-router`                                                                     | File-based routing (`app/`).                                                           |
| `expo-constants`                                                                  | Reads `extra.variant` and `extra.apiBase` from `app.config.ts` (`src/config.ts`).      |
| `expo-font`                                                                       | Loads Plus Jakarta Sans and the Noto faces.                                            |
| `expo-splash-screen`                                                              | Holds the splash until fonts load.                                                     |
| `expo-status-bar`                                                                 | Status bar style.                                                                      |
| `expo-linking`                                                                    | Peer of Expo Router (deep links).                                                      |
| `react-native-safe-area-context`                                                  | Safe-area insets in `Screen`; Router peer.                                             |
| `react-native-screens`                                                            | Native screen containers; Router peer.                                                 |
| `@expo-google-fonts/plus-jakarta-sans`                                            | Brand font.                                                                            |
| `@expo-google-fonts/noto-sans-devanagari`, `@expo-google-fonts/noto-sans-kannada` | Hindi and Kannada text.                                                                |
| `expo-secure-store`                                                               | The app session's tokens (Android Keystore); never AsyncStorage (`src/api/tokens.ts`). |
| `@react-native-async-storage/async-storage`                                       | Preferences (language, school, device id) and the persisted query cache.               |
| `expo-crypto`                                                                     | The install's device id and Idempotency-Keys (`randomUUID`).                           |
| `expo-notifications`                                                              | Notification permission and the FCM device token (the server sends through FCM).       |
| `zustand`                                                                         | Small client state (`src/store/prefs.ts`); same version as the web.                    |
| `@tanstack/react-query`                                                           | Server data, as on the web (same version).                                             |
| `@tanstack/react-query-persist-client`, `@tanstack/query-async-storage-persister` | The query cache kept on the phone for 7 days, so screens open offline.                 |
| `zod`                                                                             | `shared/app-auth.ts` schemas parse the API's answers (same version as the server).     |
| dev: `jest`, `jest-expo`, `@react-native/jest-preset`                             | Test runner and the React Native preset (jest-expo peer).                              |
| dev: `@testing-library/react-native`, `test-renderer`                             | Component tests (RNTL 14 peer).                                                        |
| dev: `@types/jest`                                                                | Test globals for `tsc`.                                                                |
| dev: `pngjs`                                                                      | `scripts/make-icons.mjs` draws the staging icon badge.                                 |

`react-server-dom-webpack` (a jest-expo peer) is deliberately not installed: it pulls react-dom 19.3.1 and would split the web app's React.
