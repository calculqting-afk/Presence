// Demo-only Rules verification. Never uses production credentials.
const assert = require('node:assert/strict');
const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!/^127\.0\.0\.1:\d+$/.test(host || '')) throw Error('Local emulator required');
const project = 'demo-presence-audience',
  base = `http://${host}/v1/projects/${project}/databases/(default)/documents`;
const token = (uid) =>
  [
    Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
    Buffer.from(
      JSON.stringify({
        sub: uid,
        user_id: uid,
        superAdmin: uid === '8uEjAk72BLWKjvnQJEatBdeVAi02',
        email: uid + '@example.test',
        aud: project,
        iss: `https://securetoken.google.com/${project}`,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
        auth_time: 201,
        firebase: { sign_in_provider: 'password' },
      })
    ).toString('base64url'),
    '',
  ].join('.');
const field = (value) =>
  value instanceof Date
    ? { timestampValue: value.toISOString() }
    : typeof value === 'number'
      ? { integerValue: String(value) }
      : typeof value === 'boolean'
        ? { booleanValue: value }
        : { stringValue: value };
const write = (path, data) => ({
  update: {
    name: `projects/${project}/databases/(default)/documents/${path}`,
    fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, field(v)])),
  },
});
async function commit(writes, actor = 'owner', allowed = true) {
  const r = await fetch(base + ':commit', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + (actor === 'owner' ? 'owner' : token(actor)),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes }),
  });
  assert.equal(r.ok, allowed, await r.text());
}
const outbox = (id, extra = {}) => ({
  ...write('eventPushOutbox/' + id, { eventId: id, pending: true, ...extra }),
  updateTransforms: [{ fieldPath: 'requestedAt', setToServerValue: 'REQUEST_TIME' }],
});
(async () => {
  await commit([
    write('students/push-head', { active: true, role: 'head_admin' }),
    write('students/push-attendance', { active: true, role: 'attendance_admin' }),
    write('students/push-manager', { active: true, role: 'student_manager' }),
    write('students/push-student', { active: true, role: 'student' }),
    write('events/push-event', { name: 'Test event' }),
  ]);
  for (const actor of ['push-head', 'push-attendance'])
    await commit([outbox('push-event')], actor, true);
  for (const actor of ['push-manager', 'push-student'])
    await commit([outbox('push-event')], actor, false);
  await commit([outbox('missing-event')], 'push-head', false);
  await commit([outbox('push-event', { token: 'not-allowed' })], 'push-head', false);
  const uid = 'push-receipt',
    eventId = 'receipt-event',
    id = uid + '_' + eventId,
    now = Date.now();
  const event = {
    name: 'Receipt test',
    type: 'Assembly',
    description: '',
    date: '2026-12-10',
    timeIn: '07:00',
    timeOut: '18:00',
    location: 'Hall',
    audience: 'All students',
    requiresGeofence: false,
    openAt: new Date(now - 60000),
    checkInClosesAt: new Date(now + 3600000),
    closeAt: new Date(now + 3600000),
    checkOutClosesAt: new Date(now + 7200000),
  };
  await commit([
    write('students/' + uid, { accountId: 'PUSH1', active: true, role: 'student', section: '2A' }),
    write('faceRegistrations/' + uid, { registered: true }),
    write('events/' + eventId, event),
  ]);
  const attendance = () => ({
    ...write('attendance/' + id, {
      studentUid: uid,
      studentId: 'PUSH1',
      eventId,
      eventName: event.name,
      eventType: event.type,
      eventDescription: '',
      eventDate: event.date,
      timeIn: event.timeIn,
      timeOut: event.timeOut,
      location: event.location,
      audience: event.audience,
      status: 'checked-in',
      arrivalStatus: 'present',
    }),
    updateTransforms: ['attendedAt', 'checkedInAt'].map((fieldPath) => ({
      fieldPath,
      setToServerValue: 'REQUEST_TIME',
    })),
  });
  const receipt = (extra = {}) => ({
    ...write('attendancePushOutbox/' + id + '_in', {
      attendanceId: id,
      studentUid: uid,
      eventId,
      method: 'student_button',
      dueAt: 0,
      ...extra,
    }),
    updateTransforms: [{ fieldPath: 'requestedAt', setToServerValue: 'REQUEST_TIME' }],
  });
  await commit([receipt()], uid, false);
  for (const extra of [
    { studentUid: 'push-student' },
    { method: 'admin_qr_scan' },
    { dueAt: 1 },
    { token: 'forged' },
  ]) {
    await commit([attendance(), receipt(extra)], uid, false);
    const absent = await fetch(base + '/attendance/' + id, {
      headers: { Authorization: 'Bearer owner' },
    });
    assert.equal(absent.status, 404, 'Failed job must roll back attendance');
  }
  await commit([attendance(), receipt()], uid);
  await commit([receipt()], uid, false);
  await commit([receipt()], 'push-student', false);
  // Administrator revocation removes the attendance; a fresh legitimate
  // check-in must not be blocked by its old completed notification job.
  await commit([{ delete: `projects/${project}/databases/(default)/documents/attendance/${id}` }]);
  await commit([attendance(), receipt()], uid);
  // Checkout receipt requires a new checkout in the same atomic save. It
  // cannot be manufactured from an existing check-in or replayed afterward.
  const checkoutReceipt = (extra = {}) => ({
    ...receipt({ action: 'out', ...extra }),
    update: {
      ...receipt({ action: 'out', ...extra }).update,
      name: `projects/${project}/databases/(default)/documents/attendancePushOutbox/${id}_out`,
    },
  });
  await commit([checkoutReceipt()], uid, false);
  await commit([
    write('events/' + eventId, {
      ...event,
      date: new Date(now + 8 * 3600000).toISOString().slice(0, 10),
      closeAt: new Date(now - 1000),
      checkOutClosesAt: new Date(now + 3600000),
    }),
  ]);
  // The saved attendance remains authoritative for the historical event date.
  await commit([
    {
      ...write('attendance/' + id, {
        eventDate: new Date(now + 8 * 3600000).toISOString().slice(0, 10),
      }),
      updateMask: { fieldPaths: ['eventDate'] },
    },
  ]);
  const checkout = () => ({
    ...write('attendance/' + id, { status: 'completed' }),
    updateMask: { fieldPaths: ['status'] },
    updateTransforms: [{ fieldPath: 'checkedOutAt', setToServerValue: 'REQUEST_TIME' }],
  });
  await commit([checkout(), checkoutReceipt({ method: 'admin_qr_scan' })], uid, false);
  await commit([checkout(), checkoutReceipt()], uid);
  await commit([checkoutReceipt()], uid, false);
  await commit([checkout(), checkoutReceipt()], uid, false);
  await commit([checkoutReceipt()], 'push-student', false);
  await commit([receipt({ action: 'during', checkpointId: 'forged' })], uid, false);
  const partialEventId = eventId + '-partial',
    partialId = uid + '_' + partialEventId;
  const currentDate = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  await commit([
    write('events/' + partialEventId, {
      ...event,
      date: currentDate,
      closeAt: new Date(now - 1000),
      checkOutClosesAt: new Date(now + 3600000),
    }),
  ]);
  const partial = attendance();
  partial.update.name = `projects/${project}/databases/(default)/documents/attendance/${partialId}`;
  Object.assign(partial.update.fields, {
    eventId: field(partialEventId),
    eventDate: field(currentDate),
    status: field('checkout-only'),
    arrivalStatus: field('absent'),
  });
  partial.updateTransforms = [{ fieldPath: 'checkedOutAt', setToServerValue: 'REQUEST_TIME' }];
  const partialJob = checkoutReceipt({ attendanceId: partialId, eventId: partialEventId });
  partialJob.update.name = `projects/${project}/databases/(default)/documents/attendancePushOutbox/${partialId}_out`;
  await commit([partial, partialJob], uid);
  await commit([partialJob], uid, false);
  for (const collection of [
    'pushDevices',
    'pushJobs',
    'pushSchedules',
    'pushDeliveries',
    'pushRegistrationLimits',
    'attendancePushOutbox',
  ]) {
    await commit([write(collection + '/private', { active: true })]);
    for (const actor of ['push-head', 'push-student']) {
      const response = await fetch(base + '/' + collection + '/private', {
        headers: { Authorization: 'Bearer ' + token(actor) },
      });
      assert.equal(response.status, 403);
      await commit([write(collection + '/private', { active: false })], actor, false);
    }
  }
  console.log('Push outbox permissions and private token/job Rules passed.');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
