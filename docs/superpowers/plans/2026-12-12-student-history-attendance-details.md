# Student Event History attendance details

Approved scope: implement the reviewed student Event History card on branch `event-history`. Show explicit check-in and checkout states and saved times; show During only when the session currently has `duringAttendance.enabled === true`. Keep My Attendances, attendance totals, eligibility, fines, records, notifications and dismissals unchanged. No deployment, merge, push, version bump or APK release.

Use only the already loaded current student's attendance records. A dedicated history-only display policy interprets missing IN/OUT, invalid timestamps and supplementary During states without changing shared classification or database records. Keep historical coverage/eligibility uncertainty distinct from absence. Preserve separate morning/afternoon outcomes and dismissal IDs, and escape all displayed data.

- [x] Add failing history display tests for missing IN/OUT, enabled/disabled During, missed checkpoint with completed attendance, unverified data, malformed times and linked sessions.
- [x] Add the history-only policy, connect the existing loaded data to the presenter, and implement scoped compact rows and specific status/reason labels.
- [x] Check the My Attendances rendering and shared attendance/Rules policies remain byte-for-byte unchanged; no network calls are added.
- [x] Run Prettier, module checks, full regression tests, focused browser fixtures and independent review. Report local results and remaining phone verification.

Validation: failing policy tests were confirmed before implementation. Focused history tests cover timestamps, missing steps, disabled During with old confirmations, uncertainty, linked-session dismissal IDs and escaped output. An isolated dashboard test verifies own-record wiring and unchanged totals with no added requests. The My Attendances method matches the pre-change snapshot exactly. Shared attendance policies and Firestore Rules have no diff. Browser fixtures at 320px (light) and 390px (dark) showed no horizontal overflow. Read-only independent review reported no concrete issues. Full local regression suite, syntax/import checks and Prettier checks pass. No real accounts or attendance were modified; installed-phone verification remains pending a future authorized APK update.
