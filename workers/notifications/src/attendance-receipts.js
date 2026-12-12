const NEVER = Number.MAX_SAFE_INTEGER;
const TTL = 24 * 60 * 60 * 1000;
const PAGE = 8;
const milliseconds = (value) => (value instanceof Date ? value.getTime() : NaN);
const safeId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

export class AttendanceReceiptService {
  constructor(db, now = () => Date.now()) {
    Object.assign(this, { db, now });
  }

  async run(id, ownerUid) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,396}$/.test(id)) return false;
    const db = this.db,
      path = 'attendancePushOutbox/' + id,
      now = this.now();
    let job, lease;
    await db.transaction(async (get) => {
      job = null;
      lease = null;
      const current = await get(path);
      if (!current || (ownerUid && current.studentUid !== ownerUid) || current.dueAt > now)
        return [];
      const createdAt = milliseconds(current.requestedAt);
      const action = current.action || 'in';
      const suffix = action === 'during' ? 'during_' + current.checkpointId : action;
      if (
        !safeId(current.studentUid) ||
        !safeId(current.eventId) ||
        current.attendanceId !== `${current.studentUid}_${current.eventId}` ||
        !['in', 'out', 'during'].includes(action) ||
        (action === 'during' && !safeId(current.checkpointId)) ||
        id !== current.attendanceId + '_' + suffix ||
        !['student_button', 'admin_qr_scan'].includes(current.method) ||
        !Number.isFinite(createdAt) ||
        // Firestore and the Worker have independent server clocks. A small
        // difference must not discard an otherwise committed check-in.
        createdAt > now + 60000 ||
        now >= createdAt + TTL
      ) {
        return [db.write(path, { state: 'expired', dueAt: NEVER }, { merge: true })];
      }
      job = current;
      lease = crypto.randomUUID();
      return [db.write(path, { lease, dueAt: now + 120000, state: 'sending' }, { merge: true })];
    });
    if (!job) return false;
    let cursor = job.cursor || '',
      sentTo = job.sentTo || [],
      done = false,
      failed = false,
      waitingForDevice = false,
      acceptedDevices = job.acceptedDevices || 0,
      lastOutcome = 'pending';
    const legacyDeliveryUnknown =
      job.legacyDeliveryUnknown === true ||
      (!Object.hasOwn(job, 'acceptedDevices') && Boolean(job.cursor || job.sentTo?.length));
    const invalid = [];
    try {
      const records = await db.batchGet([
        `students/${job.studentUid}`,
        `accountSessions/${job.studentUid}`,
        `attendance/${job.attendanceId}`,
      ]);
      const student = records.get(`students/${job.studentUid}`),
        session = records.get(`accountSessions/${job.studentUid}`),
        record = records.get(`attendance/${job.attendanceId}`);
      const action = job.action || 'in';
      const recordedAt =
        action === 'in'
          ? record?.checkedInAt
          : action === 'out'
            ? record?.checkedOutAt
            : record?.duringAttendance?.confirmedAt;
      const validAction =
        action === 'out'
          ? ['completed', 'checkout-only'].includes(record?.status) &&
            (record.status === 'checkout-only'
              ? record.arrivalStatus === 'absent'
              : ['present', 'late'].includes(record.arrivalStatus))
          : ['checked-in', 'completed'].includes(record?.status) &&
            ['present', 'late'].includes(record?.arrivalStatus) &&
            (action !== 'during' || record?.duringAttendance?.checkpointId === job.checkpointId);
      const valid =
        student?.active === true &&
        !student.passwordResetRequired &&
        !student.mustChangePassword &&
        record?.studentUid === job.studentUid &&
        record.eventId === job.eventId &&
        validAction &&
        milliseconds(recordedAt) === milliseconds(job.requestedAt);
      if (!valid) {
        done = true;
        lastOutcome = 'record-unavailable';
      } else {
        // Historical/disabled installations must not consume the first page
        // and postpone the current phone until a later cron invocation.
        const deviceFilters = [
          ['uid', 'EQUAL', job.studentUid],
          ['active', 'EQUAL', true],
        ];
        if (session?.sessionId) deviceFilters.push(['sessionId', 'EQUAL', session.sessionId]);
        const devices = await db.query('pushDevices', deviceFilters, {
          limit: PAGE,
          after: cursor || undefined,
        });
        const delivered = new Set(sentTo);
        const expiresAt = milliseconds(job.requestedAt) + TTL;
        const recordedTime = new Intl.DateTimeFormat('en-PH', {
          timeZone: 'Asia/Manila',
          hour: 'numeric',
          minute: '2-digit',
        }).format(recordedAt);
        const eventName = String(record.eventName || 'the event').slice(0, 160);
        const notification = {
          title:
            action === 'in'
              ? 'Attendance confirmed'
              : action === 'out'
                ? 'Check-out confirmed'
                : 'During attendance confirmed',
          body:
            action === 'in'
              ? `Your check-in for ${eventName} was recorded at ${recordedTime} (Philippine time). Status: ${record.arrivalStatus === 'late' ? 'Late' : 'Present'}.`
              : action === 'out'
                ? `Your check-out for ${eventName} was recorded at ${recordedTime} (Philippine time). ${record.status === 'checkout-only' ? 'Partial attendance: no check-in recorded.' : 'Check-in and check-out are recorded.'}`
                : `Your During attendance (${String(record.duringAttendance.label || 'Presence checkpoint').slice(0, 80)}) for ${eventName} was recorded at ${recordedTime} (Philippine time).`,
        };
        const results = await Promise.allSettled(
          devices.map(async (device) => {
            if (delivered.has(device.id)) return;
            if (
              !device.active ||
              device.expiresAt <= this.now() ||
              (session && (!device.sessionId || session.sessionId !== device.sessionId)) ||
              (student.passwordResetValidAfter &&
                device.authTime <= student.passwordResetValidAfter)
            )
              return;
            const status = await db.send(
              device.token,
              notification,
              {
                presenceAttendance: 'true',
                recipientUid: job.studentUid,
                eventId: job.eventId,
                kind:
                  action === 'in'
                    ? 'checkin-confirmed'
                    : action === 'out'
                      ? 'checkout-confirmed'
                      : 'during-confirmed',
                ...(action === 'during' ? { checkpointId: job.checkpointId } : {}),
                key: id,
                method: job.method,
                expiresAt: String(expiresAt),
              },
              'receipt-' + id,
              expiresAt
            );
            if (status === 'unregistered') invalid.push(device);
            if (status === 'sent') acceptedDevices++;
            delivered.add(device.id);
          })
        );
        failed = results.some((result) => result.status === 'rejected');
        lastOutcome = failed
          ? 'delivery-retry'
          : acceptedDevices > 0
            ? 'accepted-by-fcm'
            : 'scanning-devices';
        if (failed) sentTo = [...delivered];
        else {
          cursor = devices.at(-1)?.id || cursor;
          sentTo = [];
          done = devices.length < PAGE;
          if (done && acceptedDevices === 0 && legacyDeliveryUnknown) {
            // Older jobs did not record accepted counts. Never rewind their
            // acknowledged cursor: doing so could resend already handled phones.
            lastOutcome = 'legacy-delivery-state-unknown';
          } else if (done && acceptedDevices === 0) {
            // Registration is asynchronous and may finish after check-in. Keep
            // a bounded retry window instead of permanently losing the receipt.
            waitingForDevice = true;
            done = false;
            cursor = '';
            lastOutcome = 'awaiting-device';
          }
        }
      }
    } catch {
      failed = true;
      lastOutcome = 'delivery-retry';
    }
    await db.transaction(async (get) => {
      const current = await get(path);
      if (current?.lease !== lease) return [];
      const writes = [],
        attempts = (job.attempts || 0) + (failed ? 1 : 0),
        deviceWaits = (job.deviceWaits || 0) + (waitingForDevice ? 1 : 0),
        terminal = done || attempts >= 8 || (waitingForDevice && deviceWaits >= 3);
      for (const device of invalid) {
        const latest = await get('pushDevices/' + device.id);
        if (latest?.token === device.token && latest?.updatedAt === device.updatedAt)
          writes.push(db.write('pushDevices/' + device.id, { active: false }, { merge: true }));
      }
      writes.push(
        db.write(
          path,
          {
            state: done
              ? acceptedDevices > 0
                ? 'completed'
                : 'skipped'
              : terminal
                ? waitingForDevice
                  ? 'no-device'
                  : 'failed'
                : 'pending',
            dueAt: terminal
              ? NEVER
              : waitingForDevice
                ? this.now() + 30000
                : failed
                  ? this.now() + Math.min(3600000, 30000 * 2 ** Math.min(attempts - 1, 7))
                  : 0,
            attempts,
            deviceWaits,
            acceptedDevices,
            legacyDeliveryUnknown,
            lastOutcome,
            cursor,
            sentTo,
            lease: '',
            updatedAt: this.now(),
          },
          { merge: true }
        )
      );
      return writes;
    });
    return done && !failed;
  }
}
