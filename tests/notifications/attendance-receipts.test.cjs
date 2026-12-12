const test = require('node:test');
const assert = require('node:assert/strict');
globalThis.crypto ||= require('node:crypto').webcrypto;

async function fixture() {
  const { AttendanceReceiptService } =
    await import('../../workers/notifications/src/attendance-receipts.js');
  let now = Date.parse('2026-12-10T08:00:00+08:00');
  const store = new Map([
    [
      'attendancePushOutbox/student_event_in',
      {
        attendanceId: 'student_event',
        studentUid: 'student',
        eventId: 'event',
        method: 'student_button',
        requestedAt: new Date(now),
        dueAt: 0,
      },
    ],
    [
      'attendance/student_event',
      {
        studentUid: 'student',
        eventId: 'event',
        eventName: 'Assembly',
        checkedInAt: new Date(now),
        arrivalStatus: 'present',
        status: 'checked-in',
      },
    ],
    ['students/student', { active: true }],
    ['accountSessions/student', { sessionId: 'session' }],
    [
      'pushDevices/device',
      {
        uid: 'student',
        token: 'test-token',
        active: true,
        expiresAt: now + 86400000,
        sessionId: 'session',
        authTime: now / 1000,
      },
    ],
  ]);
  const sent = [],
    queries = [];
  let serial = Promise.resolve(),
    failToken;
  const db = {
    get: async (path) => structuredClone(store.get(path) || null),
    write: (path, data, options = {}) => ({ path, data, options }),
    commit: async (writes) => {
      for (const { path, data, options } of writes)
        store.set(path, { ...(options.merge ? store.get(path) : {}), ...structuredClone(data) });
    },
    transaction(fn) {
      const result = serial.then(async () => db.commit(await fn(db.get)));
      serial = result.catch(() => {});
      return result;
    },
    batchGet: async (paths) =>
      new Map(await Promise.all(paths.map(async (path) => [path, await db.get(path)]))),
    query: async (collection, filters, { after, limit = 25 } = {}) => {
      queries.push({ collection, filters });
      return [...store]
        .filter(
          ([path, value]) =>
            path.startsWith(collection + '/') &&
            filters.every(([key, op, expected]) =>
              op === 'EQUAL' ? value[key] === expected : value[key] <= expected
            )
        )
        .map(([path, value]) => ({ ...structuredClone(value), id: path.split('/').at(-1) }))
        .filter((value) => !after || value.id > after)
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, limit);
    },
    send: async (...args) => {
      sent.push(args);
      if (args[0] === failToken) throw Error('FCM unavailable');
      return args[0] === 'invalid' ? 'unregistered' : 'sent';
    },
  };
  return {
    store,
    sent,
    queries,
    db,
    service: new AttendanceReceiptService(db, () => now),
    advance: (ms) => {
      now += ms;
    },
    fail: (token) => {
      failToken = token;
    },
  };
}

test('receipt delivery targets only the saved student, uses saved time and does not resend completed jobs', async () => {
  const f = await fixture();
  f.store.set('pushDevices/other', { uid: 'other', active: true, token: 'other' });
  await Promise.all([f.service.run('student_event_in'), f.service.run('student_event_in')]);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][0], 'test-token');
  assert.match(f.sent[0][1].body, /Assembly/);
  assert.match(f.sent[0][1].body, /8:00/);
  assert.equal(f.sent[0][2].recipientUid, 'student');
  assert.equal(f.sent[0][2].kind, 'checkin-confirmed');
  assert.deepEqual(f.queries[0].filters, [
    ['uid', 'EQUAL', 'student'],
    ['active', 'EQUAL', true],
    ['sessionId', 'EQUAL', 'session'],
  ]);
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').state, 'completed');
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 1);
});

test('failed delivery leaves attendance unchanged and retries only unfinished devices', async () => {
  const f = await fixture(),
    before = structuredClone(f.store.get('attendance/student_event'));
  f.store.set('pushDevices/device2', { ...f.store.get('pushDevices/device'), token: 'retry' });
  f.fail('retry');
  await f.service.run('student_event_in');
  assert.deepEqual(f.store.get('attendance/student_event'), before);
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').state, 'pending');
  f.advance(60000);
  f.fail(undefined);
  await f.service.run('student_event_in');
  assert.equal(f.sent.filter((args) => args[0] === 'test-token').length, 1);
  assert.equal(f.sent.filter((args) => args[0] === 'retry').length, 2);
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').state, 'completed');
});

test('missing, revoked, expired and mismatched attendance never produces a success push', async () => {
  for (const mutation of [
    (f) => f.store.delete('attendance/student_event'),
    (f) => {
      f.store.get('attendance/student_event').status = 'absent';
    },
    (f) => {
      f.store.get('attendance/student_event').studentUid = 'other';
    },
    (f) => {
      f.store.get('students/student').active = false;
    },
    (f) => {
      f.store.get('accountSessions/student').sessionId = 'new-session';
    },
    (f) => {
      f.store.get('students/student').mustChangePassword = true;
    },
    (f) => f.advance(86400001),
  ]) {
    const f = await fixture();
    mutation(f);
    await f.service.run('student_event_in');
    assert.equal(f.sent.length, 0);
  }
});

test('invalid device is deactivated and forged wake cannot claim another student job', async () => {
  const f = await fixture();
  await f.service.run('student_event_in', 'other');
  assert.equal(f.sent.length, 0);
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').dueAt, 0);
  f.store.get('pushDevices/device').token = 'invalid';
  await f.service.run('student_event_in');
  assert.equal(f.store.get('pushDevices/device').active, false);
});

test('student writer commits check-in and receipt together without waiting for push delivery', async () => {
  const { AttendanceCheckInWriter } =
    await import('../../assets/js/controllers/attendance/AttendanceCheckInWriter.js');
  const committed = [],
    timestamp = {},
    db = {},
    ref = { id: 'student_event' };
  const writer = new AttendanceCheckInWriter({
    db,
    doc: (_, ...parts) => parts.join('/'),
    serverTimestamp: () => timestamp,
    writeBatch: () => {
      const writes = [];
      return { set: (...args) => writes.push(args), commit: async () => committed.push(writes) };
    },
    wake: () => new Promise(() => {}),
  });
  await writer.write(ref, { studentUid: 'student', eventId: 'event', status: 'checked-in' });
  assert.equal(committed.length, 1);
  assert.equal(committed[0].length, 2);
  assert.equal(committed[0][1][0], 'attendancePushOutbox/student_event_in');
  assert.deepEqual(committed[0][1][1], {
    attendanceId: 'student_event',
    studentUid: 'student',
    eventId: 'event',
    method: 'student_button',
    requestedAt: timestamp,
    dueAt: 0,
  });
});

test('an atomic save failure never wakes delivery or claims attendance success', async () => {
  const { AttendanceCheckInWriter } =
    await import('../../assets/js/controllers/attendance/AttendanceCheckInWriter.js');
  let wakes = 0;
  const writer = new AttendanceCheckInWriter({
    db: {},
    doc: () => ({}),
    serverTimestamp: () => ({}),
    writeBatch: () => ({
      set() {},
      commit: async () => {
        throw Error('permission-denied');
      },
    }),
    wake: () => wakes++,
  });
  await assert.rejects(
    writer.write({ id: 's_e' }, { studentUid: 's', eventId: 'e' }),
    /permission-denied/
  );
  assert.equal(wakes, 0);
});

test('device pagination reaches every registered device without resending earlier pages', async () => {
  const f = await fixture(),
    template = f.store.get('pushDevices/device');
  for (let i = 0; i < 17; i++)
    f.store.set(`pushDevices/test-${String(i).padStart(2, '0')}`, {
      ...template,
      token: 'token-' + i,
    });
  for (let i = 0; i < 3; i++) await f.service.run('student_event_in');
  assert.equal(f.sent.length, 18);
  assert.equal(new Set(f.sent.map((args) => args[0])).size, 18);
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').state, 'completed');
});

test('temporary FCM failures back off and stop retrying after eight failed attempts', async () => {
  const f = await fixture();
  f.fail('test-token');
  await f.service.run('student_event_in');
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 1);
  for (let i = 1; i < 8; i++) {
    f.advance(3600000);
    await f.service.run('student_event_in');
  }
  assert.equal(f.sent.length, 8);
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').state, 'failed');
  f.advance(3600000);
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 8);
});

test('authenticated wake derives recipient from verified identity and never accepts a supplied student UID', async () => {
  const f = await fixture();
  const { PushService } = await import('../../workers/notifications/src/service.js');
  const { endpoint } = await import('../../workers/notifications/src/http.js');
  const service = new PushService(f.db, () => Date.parse('2026-12-10T08:00:00+08:00'));
  const handle = endpoint({ verify: async () => ({ sub: 'other' }), service: () => service });
  const request = (authorization) =>
    new Request('https://push.test/v1/attendance/receipt', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authorization ? { Authorization: 'Bearer test' } : {}),
      },
      body: JSON.stringify({ eventId: 'event', studentUid: 'student', jobId: 'student_event_in' }),
    });
  const env = { PUSH_ENABLED: 'true' };
  assert.equal((await handle(request(false), env)).status, 401);
  assert.equal((await handle(request(true), env)).status, 200);
  assert.equal(f.sent.length, 0);
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').dueAt, 0);
});

test('push batch reads retain the device-session field needed for valid phone delivery', async () => {
  const { PushGateway } = await import('../../workers/notifications/src/firebase.js');
  const gateway = new PushGateway(
    JSON.stringify({
      project_id: 'presence-a873f',
      client_email: 'presence-notifications@presence-a873f.iam.gserviceaccount.com',
    })
  );
  gateway.call = async (_url, body) => [
    {
      found: {
        name: body.documents[0],
        fields: Object.fromEntries(
          Object.entries({ sessionId: { stringValue: 'current-session' } }).filter(([key]) =>
            body.mask.fieldPaths.includes(key)
          )
        ),
      },
    },
  ];
  assert.equal(
    (await gateway.batchGet(['accountSessions/student'])).get('accountSessions/student').sessionId,
    'current-session'
  );
});

test('a small Firestore and Worker clock difference does not discard an acknowledged receipt', async () => {
  const f = await fixture();
  f.advance(-1000);
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 1);
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').state, 'completed');
});

test('inactive registration history cannot delay confirmation for the current phone', async () => {
  const f = await fixture();
  for (let i = 0; i < 16; i++)
    f.store.set(`pushDevices/aaa-inactive-${i}`, {
      ...f.store.get('pushDevices/device'),
      active: false,
      token: 'old-' + i,
    });
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][0], 'test-token');
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').state, 'completed');
});

test('old signed-in sessions cannot crowd the current phone out of the first device page', async () => {
  const f = await fixture();
  for (let i = 0; i < 16; i++)
    f.store.set(`pushDevices/aaa-old-session-${i}`, {
      ...f.store.get('pushDevices/device'),
      sessionId: 'old-session',
      token: 'old-' + i,
    });
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0][0], 'test-token');
});

test('a phone registering shortly after check-in can still receive its saved confirmation', async () => {
  const f = await fixture(),
    phone = f.store.get('pushDevices/device');
  f.store.delete('pushDevices/device');
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 0);
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').state, 'pending');
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').lastOutcome, 'awaiting-device');
  f.advance(60000);
  f.store.set('pushDevices/device', phone);
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 1);
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').acceptedDevices, 1);
});

test('missing registration retries are bounded and never alter saved attendance', async () => {
  const f = await fixture(),
    before = structuredClone(f.store.get('attendance/student_event'));
  f.store.delete('pushDevices/device');
  for (let i = 0; i < 3; i++) {
    await f.service.run('student_event_in');
    f.advance(60000);
  }
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').state, 'no-device');
  assert.deepEqual(f.store.get('attendance/student_event'), before);
  assert.equal(f.sent.length, 0);
});

test('record removal cancels confirmation with an explicit outcome instead of claiming delivery', async () => {
  const f = await fixture();
  f.store.delete('attendance/student_event');
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 0);
  assert.equal(
    f.store.get('attendancePushOutbox/student_event_in').lastOutcome,
    'record-unavailable'
  );
  assert.equal(f.store.get('attendancePushOutbox/student_event_in').acceptedDevices, 0);
});

test('legacy pagination progress never rewinds and resends already acknowledged phones', async () => {
  const f = await fixture(),
    phone = f.store.get('pushDevices/device');
  for (let i = 0; i < 7; i++)
    f.store.set('pushDevices/phone-' + i, { ...phone, token: 'legacy-' + i });
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 8);
  const job = f.store.get('attendancePushOutbox/student_event_in');
  delete job.acceptedDevices;
  delete job.lastOutcome;
  await f.service.run('student_event_in');
  f.advance(60000);
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 8, 'Pre-update pagination progress must not trigger a replay');
});

test('legacy unknown delivery state survives additional pages without replaying acknowledged phones', async () => {
  const f = await fixture(),
    phone = f.store.get('pushDevices/device');
  for (let i = 0; i < 7; i++)
    f.store.set('pushDevices/phone-' + i, { ...phone, token: 'legacy-' + i });
  for (let i = 0; i < 8; i++)
    f.store.set('pushDevices/zz-expired-' + i, { ...phone, token: 'expired-' + i, expiresAt: 0 });
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 8);
  const job = f.store.get('attendancePushOutbox/student_event_in');
  delete job.acceptedDevices;
  await f.service.run('student_event_in');
  await f.service.run('student_event_in');
  f.advance(60000);
  await f.service.run('student_event_in');
  assert.equal(f.sent.length, 8);
});
