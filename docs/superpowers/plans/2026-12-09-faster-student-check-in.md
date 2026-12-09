# Faster Student Check-In Implementation Plan

> Execute inline on the current checkout. Do not push, deploy, change versions or release an APK.

**Subsequent authorization:** The user approved a final test, pushing to GitHub and publishing v1.9.1 with the existing signing identity and updater. This supersedes the initial local-only restriction above. Release versionCode is 62; no backend, Rules or data migration is included.

**Goal:** Reduce successful check-in round trips while keeping server acceptance, location checks, cards, duplicate protection and other attendance actions intact.

**Architecture:** Add an explicit check-in-only submission method. Normal successful check-in writes first and completes on server acknowledgement. Reuse a non-pending matching snapshot from the local SDK cache for card/bridge details when available; otherwise let the existing realtime subscription deliver exact timestamps. Read the server only to reconcile a failed or uncertain write. Default submit/checkout behavior remains unchanged.

**Tech Stack:** Existing JavaScript controllers, Firebase SDK cache and realtime subscriptions, Node tests, local Firestore emulator.

## Constraints
- Keep eligibility, registration, device-session, late-consent, geofence/proof validation and current Firestore Rules.
- Pending local writes must never be presented as server-confirmed. Do not fabricate server timestamps.
- Cancellation of late consent creates no attendance record.
- Preserve original records and timestamps on duplicates and competing-tab attempts.
- Keep checkout, During attendance, QR, reporting, surveys and backend data unchanged.
- Only loopback demo-project fixtures may be used for load tests; production endpoints and credentials are excluded.

## Tasks
- [x] Add failing tests for write-first acknowledgement, optional safe cache reuse, pending/offline states, duplicate reconciliation, rejected proofs and unchanged checkout.
- [x] Implement explicit fast check-in submission and controller handling, including real server timestamp delivery to cards through cache/listener.
- [x] Run focused/full tests, Firestore emulator security suites, Prettier and module checks. Review the implementation.
- [x] Compare the original and fast flow on the same local emulator with 500 and 1,000 synthetic students; verify counts, timestamp preservation, denied outsiders and private reads.
- [x] Test local geofence-proof acceptance/rejection without calling real Workers; distinguish this from live GPS/Worker load testing.
- [x] Clean local fixtures, stop the emulator and report correctness, waiting-time changes and limitations. Leave changes local and uncommitted.

## Review focus
- Missing or pending cache data must not trigger an extra normal-path network read or fake timestamps.
- A rejected or offline write must not display successful new attendance.
- The write wrapper must still obtain a location proof before calling setDoc.
- Default submission and checkout validation must not use the fast path.
- Load-test comparisons need equivalent fixtures, warm-up and isolation; emulator timing is not production capacity.

## Verification and review outcome
- 729 application tests passed after the final card fix; Prettier, module checks and final mobile packaging passed.
- All 17 Firestore emulator suites passed with current Rules. The fresh emulator required local Rules initialization before the successful run.
- Independent review found no fast-path regression. Its existing pending-card caveat was reproduced with a failing test and fixed only in the student attendance subscriber. New pending check-ins are hidden until confirmation; competing retries retain original confirmed records, and checkout display semantics remain unchanged.
- Local comparison (p95): 500 students 10,361.69 ms -> 5,470.42 ms; 1,000 students 19,741.12 ms -> 13,109.24 ms. All original and fast submissions were stored; no failures or duplicate records.
- Fast normal-path load cases made zero explicit server attendance reads, versus 1,000/2,000 original reads. This excludes existing listeners, Rules lookups, registration, GPS and Worker calls.
- Local proof controls accepted a valid proof and denied missing, expired and mismatched proofs. Concurrent retries preserved exact original timestamps.
- All synthetic load fixtures were verified and deleted. Real data, backend configuration, versions, native code and published releases were not changed.
- Measurements are single-run emulator comparisons, not production capacity or phone/GPS/Worker latency guarantees. Detailed ignored output: .android-tools/fast-check-in-load-results.json.

## Authorized v1.9.1 publication verification
- Final application run: 729 passed, zero failures; all 17 local Firestore suites passed.
- Release build and 11 Android unit tests passed; Prettier and module checks passed.
- v1.9.1/code 62 actual APK signature matches v1.9.0; debugging is disabled and the updater is enabled.
- Package ID, permissions and Capacitor storage configuration match v1.9.0. Of 185 public assets, only the three intended check-in/student-card JavaScript files changed.
- No phone was connected for a fresh real-device upgrade or final Play Protect check. No backend or production-data migration is required.
