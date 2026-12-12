# Attendance action confirmations implementation plan

The approved extension adds saved check-out and During attendance confirmations to the existing durable notification pipeline. Each action has a distinct deterministic key; During keys also include the checkpoint ID. Existing check-in jobs remain compatible. Notifications never grant attendance or change location, eligibility, QR or attendance-card behavior.

Reuse the current pipeline rather than adding listeners or another delivery system. Student checkout saves its receipt in the same Firestore batch; student During and admin QR save theirs in their existing server transaction. The delivery service checks the matching saved action timestamp and checkpoint using its existing three-document batch read, then uses the current device query, delivery lease, bounded retries and stable Android tag. Only confirmed actions gain foreground Android display. No client reads are added; each new action adds one private job write and the existing bounded delivery work.

- [x] Add failing tests for checkout/During delivery, atomic writes, QR, replay isolation, invalid timestamps/checkpoints, Rules and Android display.
- [x] Extend job validation and messages, student checkout batching, server During/QR jobs and asynchronous wake-ups.
- [x] Extend foreground/native validation for all three receipt kinds; keep reminders unchanged.
- [x] Run Prettier, module checks, application tests, local Rules emulator and native unit tests twice. Review action isolation, private access, failures, partial checkout and older check-in compatibility.
- [x] Report local verification and deployment requirements. Do not deploy, push, merge, bump a version or release an APK.

Both final passes passed 763 application tests, 17 sequential Rules emulator suites and 15 Android unit tests, plus module and Prettier checks. A fresh review found a reminder collapse-key mismatch for the new kinds; a failing serialized-payload regression reproduced it, and the corrected condition passed before both final runs. A preliminary overlapping local emulator run was discarded; final runs used clean demo fixtures and sequential execution. FCM was stubbed; real-phone display remains to be tested after an authorized Rules/Workers/client rollout. Working branch: `codex/attendance-action-notifications`; main and remote releases remain unchanged.

## Authorized rollout

The user subsequently authorized one more test pass, Rules and both Worker deployments, merging into main, pushing to GitHub and publishing an APK for phone testing. The final pre-release pass passed the same 763 application tests, 17 Rules suites and 15 Android unit tests, plus module and formatting checks. Release version: 1.9.4, Android version code 65, with the existing package, signing identity and updater and debugging disabled. No account or attendance migration is required. Verify the signed APK, deployment health, published manifest/checksum and GitHub Pages commit before reporting completion.
