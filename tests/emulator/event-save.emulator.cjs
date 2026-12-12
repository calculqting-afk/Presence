// Isolated demo fixtures only. Never uses deployment credentials or real event data.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!/^127\.0\.0\.1:\d+$/.test(host || '')) throw Error('Local emulator required');
const project = 'demo-presence-event-edit';
const base = `http://${host}/v1/projects/${project}/databases/(default)/documents`;
const SERVER = Symbol('server timestamp'),
  DELETE = Symbol('delete field');
const token = (uid, extra = {}) =>
  [
    Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
    Buffer.from(
      JSON.stringify({
        sub: uid,
        user_id: uid,
        superAdmin: uid === 'super',
        presenceSession: 'active-session',
        aud: project,
        iss: `https://securetoken.google.com/${project}`,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
        auth_time: Math.floor(Date.now() / 1000),
        firebase: { sign_in_provider: 'password' },
        ...extra,
      })
    ).toString('base64url'),
    '',
  ].join('.');
function encode(value, transforms, path = '') {
  if (value === SERVER) {
    transforms.push({ fieldPath: path, setToServerValue: 'REQUEST_TIME' });
    return undefined;
  }
  if (value === DELETE) return undefined;
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (value === null) return { nullValue: null };
  if (Array.isArray(value))
    return { arrayValue: { values: value.map((child) => encode(child, transforms)) } };
  if (typeof value === 'object')
    return {
      mapValue: {
        fields: Object.fromEntries(
          Object.entries(value)
            .map(([key, child]) => [
              key,
              encode(child, transforms, path ? `${path}.\`${key}\`` : `\`${key}\``),
            ])
            .filter(([, child]) => child !== undefined)
        ),
      },
    };
  if (typeof value === 'number')
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  return typeof value === 'boolean' ? { booleanValue: value } : { stringValue: value };
}
function write(path, data, options) {
  const transforms = [],
    fields = encode(data, transforms).mapValue.fields;
  return {
    update: { name: base.split('/v1/')[1] + '/' + path, fields },
    ...(options ? { updateMask: { fieldPaths: options.mergeFields || Object.keys(data) } } : {}),
    ...(transforms.length ? { updateTransforms: transforms } : {}),
  };
}
async function commit(writes, actor = 'owner', extra = {}) {
  const response = await fetch(base + ':commit', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + (actor === 'owner' ? 'owner' : token(actor, extra)),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes }),
  });
  return { ok: response.ok, status: response.status, text: await response.text() };
}
async function read(path) {
  const response = await fetch(base + '/' + path, { headers: { Authorization: 'Bearer owner' } });
  assert.equal(response.status, 200, path);
  return response.json();
}
async function main() {
  const response = await fetch(`http://${host}/emulator/v1/projects/${project}:securityRules`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      rules: {
        files: [{ name: 'firestore.rules', content: fs.readFileSync('firestore.rules', 'utf8') }],
      },
    }),
  });
  assert.ok(response.ok, await response.text());
  const clean = await fetch(
    `http://${host}/emulator/v1/projects/${project}/databases/(default)/documents`,
    { method: 'DELETE' }
  );
  assert.ok(clean.ok);
  const { EventAudiencePolicy: Audience } =
    await import('../../assets/js/controllers/events/EventAudiencePolicy.js');
  const { EventSessionPolicy: Sessions } =
    await import('../../assets/js/controllers/events/EventSessionPolicy.js');
  const { stagePrivateEventRoster } =
    await import('../../assets/js/controllers/events/EventRosterRepository.js');
  const { activityRecord, activitySnapshot } =
    await import('../../assets/js/controllers/admin/ActivityRecordPolicy.js');
  const id = 'session',
    now = Date.now(),
    stamp = (offset) => new Date(now + offset);
  const before = {
    name: 'TEST — Afternoon',
    sessionBaseName: 'TEST',
    sessionPeriod: 'afternoon',
    sessionGroupId: id,
    type: 'Assembly',
    date: new Date(now + 8 * 3600000).toISOString().slice(0, 10),
    timeIn: '12:28',
    checkInCutoff: '12:30',
    timeOut: '12:32',
    checkOutCutoff: '12:40',
    openAt: stamp(-120000),
    checkInClosesAt: stamp(0),
    closeAt: stamp(120000),
    checkOutClosesAt: stamp(600000),
    description: 'Test',
    location: 'Hall',
    requiresGeofence: true,
    audience: 'Section 2A',
    audienceSections: ['2A'],
    sectionAssignedAt: { '2A': stamp(-110000) },
    audienceGroups: { 'BS Info Tech': ['2A'] },
    audienceGroupAssignedAt: { 'BS Info Tech': { '2A': stamp(-110000) } },
    rosterId: id,
    rosterPrivacy: true,
    rosterVersion: 1,
    rosterCapturedAt: stamp(-110000),
    createdAt: stamp(-110000),
    updatedAt: stamp(-110000),
    attendanceRoster: { original: '2A' },
    rosterCourses: { original: 'BS Info Tech' },
  };
  const area = {
    enabled: true,
    type: 'circle',
    latitude: 10.2,
    longitude: 124.7,
    radiusMeters: 500,
    address: 'Demo only',
  };
  const students = [{ uid: 'new', section: '2A', course: 'BS Info Tech', active: true }];
  async function seed() {
    const { attendanceRoster, rosterCourses, ...event } = before;
    const result = await commit([
      ...['head', 'attendance', 'super', 'student'].flatMap((uid) => [
        write('students/' + uid, {
          active: true,
          role:
            uid === 'head' ? 'head_admin' : uid === 'attendance' ? 'attendance_admin' : 'student',
        }),
        write('accountSessions/' + uid, { sessionId: 'active-session' }),
      ]),
      write('events/' + id, event),
      write('eventRosters/' + id, {
        eventId: id,
        attendanceRoster,
        rosterCourses,
        rosterVersion: 1,
        rosterCapturedAt: before.rosterCapturedAt,
      }),
      write('eventGeofences/' + id, area),
    ]);
    assert.ok(result.ok, result.text);
  }
  function build(actor, legacy = false) {
    let record = {
      ...before,
      name: 'TEST',
      checkInCutoff: '12:35',
      timeOut: '12:40',
      checkOutCutoff: '12:45',
      checkInClosesAt: stamp(300000),
      closeAt: stamp(600000),
      checkOutClosesAt: stamp(900000),
      updatedAt: SERVER,
    };
    Object.assign(
      record,
      Audience[legacy ? 'assignment' : 'assignmentForSave'](students, ['2A'], before, {
        timestamp: () => SERVER,
        groups: { 'BS Info Tech': ['2A'] },
      })
    );
    record = Sessions.prepare({
      id,
      record,
      previous: before,
      enabled: false,
      mode: 'afternoon',
      students,
      sections: ['2A'],
      groups: { 'BS Info Tech': ['2A'] },
      timestamp: () => SERVER,
      fromDate: (value) => value,
    }).primary;
    const writes = [];
    stagePrivateEventRoster(
      { set: (path, data, options) => writes.push(write(path, data, options)) },
      { id, toString: () => 'events/' + id },
      record,
      {
        previous: before,
        rosterReference: (key) => 'eventRosters/' + key,
        deleteField: () => DELETE,
        options: { merge: true },
      }
    );
    writes.push(write('eventGeofences/' + id, area));
    writes.push(
      write(
        'activityLogs/edit-' + actor,
        activityRecord({
          action: 'event-updated',
          actorUid: actor,
          eventId: id,
          eventName: record.name,
          reason: 'time adjustment',
          before: activitySnapshot('event', before),
          after: activitySnapshot('event', { ...before, ...record }),
          createdAt: SERVER,
        })
      )
    );
    writes.push(
      write('eventPushOutbox/' + id, { eventId: id, pending: true, requestedAt: SERVER })
    );
    return writes;
  }
  await seed();
  const legacy = await commit(build('head', true), 'head');
  assert.equal(legacy.ok, false, 'unnecessary roster rebuilding reproduces the original rejection');
  assert.match(legacy.text, /1000 expressions/);
  for (const actor of ['super', 'head', 'attendance']) {
    await seed();
    const snapshot = await read('eventRosters/' + id),
      writes = build(actor);
    assert.equal(writes.length, 4, 'event, location, audit and push request only');
    const result = await commit(writes, actor);
    assert.ok(result.ok, result.text);
    assert.deepEqual(
      await read('eventRosters/' + id),
      snapshot,
      'private captured membership and updateTime stay untouched'
    );
    const event = await read('events/' + id);
    assert.equal(event.fields.rosterVersion.integerValue, '1');
    assert.equal(event.fields.timeOut.stringValue, '12:40');
    assert.equal(event.fields.attendanceRoster, undefined);
    assert.equal(event.fields.rosterCourses, undefined);
  }
  for (const scenario of [
    'student',
    'stale-session',
    'invalid-time',
    'invalid-area',
    'altered-roster',
    'forged-audit',
  ]) {
    await seed();
    const actor = scenario === 'student' ? 'student' : 'head',
      writes = build(actor);
    if (scenario === 'invalid-time')
      writes[0].update.fields.checkInClosesAt = { timestampValue: stamp(800000).toISOString() };
    if (scenario === 'invalid-area') writes[1].update.fields.radiusMeters = { integerValue: '0' };
    if (scenario === 'altered-roster')
      writes.push(
        write('eventRosters/' + id, {
          eventId: id,
          attendanceRoster: { intruder: '2A' },
          rosterCourses: { intruder: 'BS Info Tech' },
          rosterVersion: 1,
          rosterCapturedAt: before.rosterCapturedAt,
        })
      );
    if (scenario === 'forged-audit')
      writes[2].update.fields.eventName = { stringValue: 'Wrong event' };
    const result = await commit(
      writes,
      actor,
      scenario === 'stale-session' ? { presenceSession: 'stale' } : {}
    );
    assert.equal(result.ok, false, scenario + ': ' + result.text);
    if (!result.ok)
      assert.equal(
        (await read('events/' + id)).fields.timeOut.stringValue,
        '12:32',
        'denied saves are atomic'
      );
  }
  console.log(
    'Event save Rules passed: active-session roles, unchanged private roster/revision, budget regression, stale/student denial, invalid time/area and roster tampering.'
  );
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
