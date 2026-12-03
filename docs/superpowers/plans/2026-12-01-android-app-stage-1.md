# Android app, stage 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (native execution: the owner said "approved, start stage 1"). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A signed "ZoCampus Test" APK that opens staging full screen on the owner's phone.

**Architecture:** The Prompt 38 Trusted Web Activity definition gains a staging variant generated from the same code. Staging's copy of `assetlinks.json` is replaced at publish time, because the build archive itself is promoted to production.

**Tech Stack:** TypeScript, Vitest, Bash, Bubblewrap 1.28.1, JDK 17, Android SDK.

**Spec:** `docs/superpowers/specs/2026-12-01-android-app-design.md`

## Global Constraints

- Package `in.zocampus.app.staging`, name "ZoCampus Test", host `app.staging.zocampus.in`.
- `apps/android-twa/twa-manifest.json` (production) stays byte for byte the same.
- Production must never trust the test key. No key or password in the repo or in any output.
- Target SDK 36, read back from the built APK.
- No new npm dependency in the repo; Bubblewrap is a tool on this PC.

## Review Focus

- Publishing to a production or unknown bucket: it gets the build's own asset links, never staging's.
- A bucket name that merely contains "staging": treated as not staging.
- The staging links file missing or not valid: the publish stops before uploading anything.
- A rollback or repeat publish to staging: the test app stays trusted.
- A malformed test fingerprint: generating the files fails.

### Task 1: The staging variant's files

**Files:** Modify `shared/appIdentity.ts`, `scripts/pwa/write-twa-manifest.ts`, `apps/android-twa/README.md`. Create `apps/android-twa/staging/{signing-fingerprints,twa-manifest,assetlinks}.json`. Test `scripts/pwa/__tests__/install-files.test.ts`.

**Produces:** `STAGING_APP_IDENTITY: AppIdentity`; `twaManifestText(dir?, identity?)`; `stagingAssetLinksText(dir?)`; `npm run twa:manifest` writes all three generated files.

- [ ] Tests: the staging manifest has the package, name, host and trusted origin `aarambh.staging.zocampus.in`; committed files equal the generated text; the production manifest names nothing from staging; the two packages differ; the build's own asset links never name the staging package.
- [ ] See them fail, implement, see them pass, commit.

### Task 2: Publishing staging's asset links

**Files:** Modify `scripts/deploy/publish-app.sh`, `docs/backend/deploy.md`. Test `scripts/deploy/__tests__/asset-links.test.ts`, with a fake `aws` as in `prune.test.ts`.

- [ ] Tests, one per Review Focus line on publishing.
- [ ] `activate` uses `apps/android-twa/staging/assetlinks.json` only when the bucket is staging's app bucket, matched exactly by its fixed prefix; every other bucket is unchanged.
- [ ] See them pass, commit.

### Task 3: Tools, key and build

- [ ] Download the JDK and Android command-line tools from their publishers and verify checksums; accept the SDK licence (owner approved).
- [ ] Create the key outside the repo, password in a file beside it, never printed. Put its SHA-256 in Task 1's file and regenerate.
- [ ] `bubblewrap update` and `bubblewrap build`. Read back package, target SDK and certificate with `aapt2` and `apksigner`.

### Task 4: Review, staging deploy, hand over

- [ ] Typecheck, lint, tests, independent review; fix findings.
- [ ] One squashed commit on `main`, staging deploy by `docs/backend/deploy.md`, no `.env` in the worktree at build time.
- [ ] `assetlinks.json` on both staging hosts names the test package and Google's Digital Asset Links check accepts it.
- [ ] Board updated; the owner gets the APK path, install steps and checklist.
