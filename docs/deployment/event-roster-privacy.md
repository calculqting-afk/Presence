# Event roster privacy rollout

This change separates public event schedules from private membership documents.
The implementation and migration tool are local until the coordinated rollout.

## Stored data

- `events/{eventId}` contains the schedule, selected sections, `rosterPrivacy: true`, and a `rosterId` reference when a captured roster exists.
- `eventRosters/{eventId}` contains `eventId`, `attendanceRoster`, `rosterVersion`, and the original `rosterCapturedAt`.
- Authorized administrators load full rosters. Student clients receive only their own roster entry through `/v1/student/event-eligibility`.
- Attendance, survey, fine, and backend checks retain the captured roster semantics. The full roster field is excluded from indexing.

## Deployment dependencies

Deploy the admin API and notification Worker changes, indexes, database rules, updated clients, and migrated data together. Student event queries now select `rosterPrivacy == true`. New clients need migrated events and the updated eligibility endpoint. Older APKs need updating before the new event query rules take effect.

Prepare and validate the rollout while event editing is paused so an older open admin client cannot recreate embedded rosters. First deploy the compatible Worker readers and build the new indexes. Run the migration dry-run, resolve any reported conflicts, and apply the migration. Publish the updated clients and rules in the coordinated cutover, then refresh open admin sessions. Verify eligible and ineligible accounts, checkout for removed participants, reports, surveys, fines, and notification targeting before reopening event editing.

The source scan and tests do not verify the live production rule set or migrate production records. No APK version change is included in this branch.

## One-time migration

Use a short-lived authorized Google OAuth token in the `FIRESTORE_MIGRATION_TOKEN` environment variable. Do not commit or print the token.

```powershell
node tools/migrate-event-rosters.cjs
node tools/migrate-event-rosters.cjs --apply
```

The first command is a dry-run. The second commits each event and its private roster atomically, guarded by the event's update time and a create-only precondition on the private roster. Repeating the command skips completed events. A concurrent edit causes a safe failure, after which a fresh dry-run is required. The tool retains the original roster, capture timestamp, schedule, and attendance records. Legacy embedded geofences and conflicting private documents require reconciliation before migration. Events without captured rosters retain their previous section-based eligibility.

## Read costs

The one-time migration reads events in pages of 100 and checks for an existing private document for each embedded roster. Each migrated roster requires two document writes. Events without rosters need one metadata update.

During normal use, administrators load one private document per uncached event revision. Student eligibility requests contain up to 30 events, with one private document read per uncached event plus the account-session and profile checks for the request. Overlapping requests share in-flight results. Student clients persist only their own section or nonmembership result in session storage for up to 30 minutes, scoped to their UID and the event's roster revision and capture timestamp. A page refresh in the same tab can reuse those results. Changed revisions, expiration, a different account, or unavailable browser storage require normal server reads. Full admin rosters remain in memory. Final attendance checks remain authoritative and may read the private roster through Firestore Rules or the backend transaction. Measure production billing separately from HTTP request counts.

## Course and section assignment update

New course-aware events store `audienceGroups` as course-to-section lists and
`audienceGroupAssignedAt` as the corresponding assignment timestamps. An empty
group map means all four supported courses and all sections. The private roster
stores `rosterCourses` beside its existing UID-to-section map. It remains in the
same private document and is excluded from indexing. The eligibility endpoint
returns only the requesting student's captured course and section.

Existing events without these fields retain their section-only behavior. An
administrator can explicitly confirm course assignments when editing them. A
closed legacy event permits this once, with unchanged sections and schedule,
and only narrows its existing roster. Existing attendance documents are retained;
reports exclude records outside the confirmed audience and disclose the excluded
count. Already course-aware closed events retain their audience lock.

Deploy the updated admin API, notification Worker, rules, indexes and clients as
a coordinated update before creating course-aware events. Old clients do not
understand the new course boundary. No automatic data migration is required.
The course assignment update is included in v1.8.47. Both Workers, active Rules,
the course index exclusion and Firebase Hosting were deployed and verified
against the tested source before publishing that release.
The export roster cache lasts five minutes in memory and is scoped to the signed-in
account and roster revision. It is invalidated after expiry, revision changes,
permission errors, account changes and disposal. Course metadata adds no document
read to an already loaded private roster; normal authorization reads still apply.

## Dependency maintenance

Both npm lockfiles include compatible updates and explicit overrides for patched transitive packages whose upstream ranges still select vulnerable versions. The root project overrides `glob`, `minimatch`, and `tar`. The Functions project overrides `glob` and `minimatch`. Validate both audits and mobile packaging after future upstream upgrades before removing overrides.
