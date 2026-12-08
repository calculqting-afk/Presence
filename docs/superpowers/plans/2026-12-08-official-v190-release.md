# Official v1.9.0 Release Implementation Plan

> Execute inline. The user approved preparing, testing, pushing and publishing this official release.

**Goal:** Publish a non-debuggable v1.9.0 APK that updates existing installations and keeps the GitHub updater working.

**Architecture:** Use the existing Android release variant with the existing installation signing key. Preserve the package ID, WebView origin, permissions, native services and web application behavior. Extend existing artifact tooling to support release output.

**Tech Stack:** Android Gradle, Capacitor, JavaScript build tools, Node and JUnit tests, Firestore emulator, GitHub releases.

**Spec:** The user's approved final release plan in this chat.

## Constraints
- Package ID stays `io.github.calculatingafk.presence`; certificate SHA-256 stays `d9332dc5c4c82a3f948a8e5dd4df6cce5fbe0fdff64a850c8704e6bb768c3170`.
- Version is 1.9.0, versionCode 61 (higher than v1.8.51/code 60).
- Release is non-debuggable and DISTRIBUTION_UPDATES is true.
- No account/attendance migration, production record writes, backend deployment, or Firebase Hosting deployment.
- Retain existing signing material outside Git. Do not generate a new key or change minification.

## Tasks
- [x] Add regression tests for release artifact generation and release CLI selection; observe expected failures.
- [x] Enable compatible official release signing/updater, set version and notes, and support release artifacts/CLI.
- [x] Run Prettier, full application tests, module checks, Firestore emulator suites and dependency audit.
- [x] Build official APK and run release Android unit tests. Verify non-debuggable manifest, updater BuildConfig, identical certificate/package/permissions, increasing version and packaged assets.
- [x] Attempt connected-device upgrade verification if available; otherwise record that limitation explicitly.
- [ ] Review final diff, commit and push main only after checks pass; publish APK and checksum manifest, then verify public bytes, tag and Pages.

## Review focus
- A release build must retain the updater despite default distribution flags.
- Switching build type must not change the installation certificate or package ID.
- Debug and beta build commands must continue working.
- Artifact metadata and SHA-256 must describe the signed release APK, not a stale beta APK.
- No app data clearing, changed storage origin or backend data migration is allowed.

## Verification evidence
- 722 application tests, all 17 Firestore emulator suites and 11 release JUnit tests passed.
- Prettier and module checks passed; npm audit reported zero known vulnerabilities.
- Actual APK: non-debuggable, updater enabled, original certificate and permissions, versionCode 61.
- All 185 public assets and Capacitor configuration are byte-identical to v1.8.51; updater highlights travel in the manifest.
- Read-only independent review found no critical or important defects. The operational signing-key dependency was addressed by verifying the actual APK fingerprint against v1.8.51.
- No phone was connected: real-device upgrade and final Play Protect verification remain unperformed. No production data or deployment changes were made.
