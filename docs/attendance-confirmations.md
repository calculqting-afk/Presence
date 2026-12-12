# Attendance confirmations

Attendance remains in Firestore. New student check-ins atomically save attendance
and `attendancePushOutbox/{attendanceId}_in`. Admin QR confirmations save the same
job in their existing server transaction. The job records `student_button` or
`admin_qr_scan`; it contains no device token or client-supplied notification text.
Check-out saves `attendancePushOutbox/{attendanceId}_out` with `action: out`.
During saves `{attendanceId}_during_{checkpointId}` with `action: during` and
the checkpoint ID. Student checkout batches its patch and job; student During and
admin QR create jobs in their existing server transaction. Retries of already
saved actions do not create another job. These action kinds are introduced in
v1.9.4 and require coordinated Rules, Workers and website/APK deployment before phone testing.

Existing eligibility, schedule, registration, location-proof and duplicate checks
are unchanged. The success screen waits for Firestore acknowledgement, never FCM.
A failed atomic save creates neither attendance nor a notification job. After an
administrator revokes attendance, a fresh valid check-in can replace its old job.
Older clients can still check in without creating a job; there is no historical
backfill or migration.

## Delivery and reads

A best-effort authenticated wake starts delivery after student acknowledgement.
Admin QR uses a private Worker service binding with `waitUntil`. Lost wakes and
temporary failures are recovered by the existing once-per-minute notification
cron. Its fallback is bounded to 12 pages of 24 jobs per invocation; a larger
backlog can take multiple ticks. Push timing is not guaranteed.

The receipt handler queries active devices by student UID and, when present, the
current login session, not by whole-school shard. Historical inactive or signed-out
registrations cannot consume the first page and postpone the current phone.
It verifies the current profile, device session and saved attendance, uses the
matching saved action time (and checkpoint ID for During), and processes eight devices per page. A normal one-device
receipt uses six Worker document reads: two job reads, three validation records
and one device result. Cron discovery, Rules-dependent reads, failures, extra
devices and transaction retries add to this. Each newly confirmed action adds one initial job write
and two delivery-state writes. Normal student check-in still performs no explicit
server attendance read before or after its write.

Jobs lease for two minutes and retry temporary failures up to eight times with
backoff, within a 24-hour delivery lifetime. Completed device progress prevents
resending known successful deliveries. Stable Android tags replace retries;
delivery is at least once, not exactly once across an FCM-acceptance/crash window.
FCM acceptance does not establish phone delivery or that the student read it.
Unregistered tokens are deactivated only if their registration has not changed.
Receipts omit the reminder collapse key so queued confirmations are not collapsed
into event reminders. Existing notification permission and tap handling are reused.

In v1.9.3, a foreground `checkin-confirmed` message shows the existing in-app popup
and calls the Android AttendanceConfirmation bridge after recipient/expiry/dedupe
checks. The bridge posts on the existing high-importance attendance-updates channel,
using the same receipt tag/id as background FCM and an immutable app-only tap intent.
It adds no database reads, network requests or push sends. Other reminder kinds keep
their current foreground behavior. Blocked permission/channel settings do not affect
saved attendance or the in-app popup. Android controls whether a heads-up banner or
sound is allowed. Background notification display still uses normal FCM handling.

The v1.9.4 extension applies the same display path to `checkout-confirmed` and
`during-confirmed`, using distinct canonical keys so they cannot suppress each
other or check-in. Checkout-only receipts explicitly describe partial attendance;
they never claim Present. During confirmations do not mark checkout or completion.
The existing three-document delivery batch now also selects `duringAttendance`;
this changes response fields, not the document read count. No new listeners,
client reads, collection scans or indexes are added. Display remains best-effort;
stable tags and per-device progress prevent duplicates normally, but FCM cannot
promise exactly-once delivery across an acceptance/crash window.

If no eligible device is registered yet, the job waits for registration instead
of claiming completion. Device availability is checked at most three times, with
30-second minimum delays and cron recovery, then stops as `no-device`. These extra
reads are limited to accounts without an eligible registered phone. Private job
diagnostics distinguish waiting, unavailable attendance and FCM-accepted delivery;
FCM acceptance is still not proof of a visible notification.

## Deployment order

1. Deploy Firestore Rules. Jobs remain unreadable to clients. A client may only
   create or replace its own check-in/checkout job alongside a newly validated
   action; students cannot create During jobs directly.
2. Deploy the notification Worker with its existing FCM service credential and
   SELF binding. Ensure its service account can read/write the private outbox.
3. Deploy the admin API Worker with its new NOTIFICATIONS service binding.
4. Publish the updated website/APK only after backend checks pass. No package,
   signing identity, updater, account or attendance migration is required.
5. Verify foreground/background phone delivery, permission denial, reconnect,
   student-button and admin-QR paths on a test account before broad rollout.

The new queries use default single-field indexes on `dueAt` and device `uid`; no
new composite index is required. Terminal jobs are retained for diagnosis. No TTL
policy or historical-data deletion is enabled by this change.

## Local verification

Run `npm test`, `npm run check`, and the loopback-only emulator suites using
`FIRESTORE_EMULATOR_HOST` and `npm run test:emulator`. Receipt tests cover targeting,
leases, retry limits, device pagination, session invalidation, orphan/forged jobs,
atomic failures, revocation/re-check-in and unchanged attendance on FCM failure.

The isolated 500/1,000-student harness and report are in
`.android-tools/receipt-load.cjs` and `.android-tools/receipt-load-results.json`.
It uses demo-only local Firestore, current Rules, real submission/writer/Worker
code and a recording FCM stub. Its REST transaction-read adapter works around the
emulator's bytes-valued GET parameter limitation using equivalent POST batchGet.
Results do not measure production Firebase, Cloudflare limits or actual phones.
