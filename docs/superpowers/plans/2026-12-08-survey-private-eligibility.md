# Survey Loading and Private Eligibility Implementation Plan

> Execute inline with test-driven development. Merge `survey` into local `main` only after verification. No push, deployment, version change or APK release.

**Goal:** Restore student survey loading without exposing rosters or adding repeated eligibility reads.

**Architecture:** Keep survey writes and access Rules unchanged. Give student event reads the required privacy constraint; hydrate only survey candidates with the existing account/revision-scoped eligibility repository. Organizers retain unrestricted management queries. Reuse the dashboard repository when available and its session-storage cache otherwise.

**Tech Stack:** JavaScript controllers/repositories, Firebase Firestore, existing Worker eligibility API, Node tests and Firestore emulator.

## Constraints
- Full UID/course/section rosters remain private. Students receive only their own projection.
- Preserve captured course/section eligibility, legitimate new-student fallback and existing survey responses.
- Preserve admin archive, response review, survey writes, attendance, reporting and native app behavior.
- Keep event reads bounded at 100 and batch/cache eligibility through the existing 30-minute policy.
- Prettier for JavaScript; no backend or Rules weakening.

## Tasks
- [ ] Add failing repository tests for student privacy queries, private eligibility, direct links, admin reads, and bounded cached requests. Add controller failure/retry coverage and an emulator query regression.
- [ ] Update SurveyRepository student query/preparation and direct-event reads; supply cached eligibility from SurveyFeature and DashboardApplication.
- [ ] Replace misleading Rules advice and clear failed loading states without stale callbacks overwriting newer state.
- [ ] Add the privacy/openAt descending composite index required by the preserved newest-first query.
- [ ] Run focused tests, full application suite, Rules emulator checks, formatting/import checks and mobile packaging; review the diff.
- [ ] Commit on `survey` and merge into local `main` after success. Verify merged tree and retain all changes locally.

## Review focus
- An excluded student with matching current profile fields must not gain access to a captured roster.
- A captured participant whose profile changed must retain the captured assignment.
- Direct links must follow the same eligibility path as the list.
- Reopening must reuse cached own membership, while revision/account changes must not.
- A failed or late refresh must not leave loading text or replace a newer successful list.
