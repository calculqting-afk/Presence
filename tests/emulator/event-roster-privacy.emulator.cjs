// Run ONLY against a local demo-project emulator; never uses Firebase credentials.
const assert = require('node:assert/strict');
const project = 'demo-presence-roster-privacy',
  host = process.env.FIRESTORE_EMULATOR_HOST;
if (!host || !/^127\.0\.0\.1:\d+$/.test(host))
  throw new Error('A local Firestore emulator is required.');
const base = `http://${host}/v1/projects/${project}/databases/(default)/documents`;
const SERVER = { server: true },
  now = Date.now(),
  date = (offset) => new Date(now + offset);
const token = (uid, extra = {}) =>
  [
    Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
    Buffer.from(
      JSON.stringify({
        sub: uid,
        user_id: uid,
        superAdmin: uid === '8uEjAk72BLWKjvnQJEatBdeVAi02',
        ...extra,
        email: `${uid}@example.test`,
        aud: project,
        iss: `https://securetoken.google.com/${project}`,
        iat: Math.floor(now / 1000),
        exp: Math.floor(now / 1000) + 3600,
        auth_time: Math.floor(now / 1000),
        firebase: { sign_in_provider: 'password' },
      })
    ).toString('base64url'),
    '',
  ].join('.');
function value(data, transforms, prefix = '') {
  if (data === SERVER) {
    transforms.push({ fieldPath: prefix, setToServerValue: 'REQUEST_TIME' });
    return undefined;
  }
  if (data instanceof Date) return { timestampValue: data.toISOString() };
  if (Array.isArray(data))
    return { arrayValue: { values: data.map((item) => value(item, transforms)) } };
  if (data && typeof data === 'object')
    return {
      mapValue: {
        fields: Object.fromEntries(
          Object.entries(data)
            .map(([key, child]) => [
              key,
              value(child, transforms, prefix ? `${prefix}.\`${key}\`` : `\`${key}\``),
            ])
            .filter(([, child]) => child)
        ),
      },
    };
  if (typeof data === 'boolean') return { booleanValue: data };
  if (typeof data === 'number')
    return Number.isInteger(data) ? { integerValue: String(data) } : { doubleValue: data };
  return { stringValue: data || '' };
}
async function write(path, data, auth = 'owner', success = true) {
  const transforms = [],
    fields = value(data, transforms).mapValue.fields;
  const result = await fetch(`${base}:commit`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      writes: [
        {
          update: { name: `projects/${project}/databases/(default)/documents/${path}`, fields },
          ...(transforms.length ? { updateTransforms: transforms } : {}),
        },
      ],
    }),
  });
  const body = await result.json();
  assert.equal(result.ok, success, `${path}: ${JSON.stringify(body)}`);
  return body;
}

async function read(path, auth, allowed = true) {
  const result = await fetch(base + '/' + path, { headers: { Authorization: 'Bearer ' + auth } });
  assert.equal(result.ok, allowed, path + ': ' + (await result.text()));
}
async function privateEvent(id, event, auth, allowed = true) {
  const { attendanceRoster, ...schedule } = event;
  const items = [
    ['events/' + id, { ...schedule, rosterId: id, rosterPrivacy: true }],
    [
      'eventRosters/' + id,
      {
        eventId: id,
        attendanceRoster,
        rosterVersion: event.rosterVersion,
        rosterCapturedAt: event.rosterCapturedAt,
      },
    ],
  ];
  const writes = items.map(([path, data]) => {
    const transforms = [],
      fields = value(data, transforms).mapValue.fields;
    return {
      update: { name: base.split('/v1/')[1] + '/' + path, fields },
      ...(transforms.length ? { updateTransforms: transforms } : {}),
    };
  });
  const result = await fetch(base + ':commit', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ writes }),
  });
  assert.equal(result.ok, allowed, await result.text());
}
(async () => {
  const rules = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '../../firestore.rules'),
    'utf8'
  );
  const loaded = await fetch(
    'http://' + host + '/emulator/v1/projects/' + project + ':securityRules',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } }),
    }
  );
  assert.equal(loaded.ok, true, await loaded.text());
  const cleared = await fetch(
    'http://' + host + '/emulator/v1/projects/' + project + '/databases/(default)/documents',
    { method: 'DELETE' }
  );
  assert.equal(cleared.ok, true, 'Local test database reset failed');
  for (const [uid, section, role] of [
    ['a', '2A', 'student'],
    ['b', '1A', 'student'],
    ['head', '2A', 'head_admin'],
  ]) {
    await write('students/' + uid, {
      accountId: uid.toUpperCase(),
      section,
      active: true,
      role,
      createdAt: date(-864000000),
    });
    await write('faceRegistrations/' + uid, { registered: true });
  }
  const event = {
    name: 'Private roster test',
    type: 'Assembly',
    date: new Date(now + 8 * 3600000).toISOString().slice(0, 10),
    location: 'Hall',
    timeIn: '07:00',
    checkInCutoff: '09:00',
    timeOut: '11:00',
    checkOutCutoff: '12:10',
    audience: 'Section 2A',
    description: '',
    requiresGeofence: false,
    openAt: date(-3600000),
    checkInClosesAt: date(-1800000),
    closeAt: date(1800000),
    checkOutClosesAt: date(3600000),
    attendanceRoster: { a: '2A' },
    rosterCapturedAt: SERVER,
    audienceSections: ['2A'],
    sectionAssignedAt: { '2A': SERVER },
    rosterVersion: 1,
    createdAt: SERVER,
    updatedAt: SERVER,
  };
  await privateEvent('event', event, token('head'));
  await read('events/event', token('a'));
  await read('events/event', token('b'));
  await read('eventRosters/event', token('a'), false);
  await read('eventRosters/event', token('b'), false);
  await read('eventRosters/event', token('head'));
  const query = await fetch(base + ':runQuery', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token('b'), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'events' }],
        orderBy: [{ field: { fieldPath: 'openAt' }, direction: 'DESCENDING' }],
        limit: 100,
        where: {
          fieldFilter: {
            field: { fieldPath: 'rosterPrivacy' },
            op: 'EQUAL',
            value: { booleanValue: true },
          },
        },
      },
    }),
  });
  assert.equal(query.ok, true, await query.text());
  const unfilteredSurveyQuery = await fetch(base + ':runQuery', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token('a'), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'events' }],
        orderBy: [{ field: { fieldPath: 'openAt' }, direction: 'DESCENDING' }],
        limit: 100,
      },
    }),
  });
  assert.equal(
    unfilteredSurveyQuery.status,
    403,
    'Student survey queries must retain the privacy filter'
  );
  await unfilteredSurveyQuery.body?.cancel();
  await write('eventSurveys/event', {
    eventId: 'event',
    enabled: true,
    revision: 1,
    locationMode: 'start-only',
    opensAt: date(-1000),
    closesAt: date(3600000),
    questions: [{ id: 'q0', text: 'Agenda', type: 'choice', choices: ['Yes', 'No'] }],
  });
  await write('eventSurveys/event/responses/a', {
    studentUid: 'a',
    eventId: 'event',
    answers: {},
    answerCount: 0,
    status: 'in-progress',
  });
  await read('eventSurveys/event', token('a'));
  await read('eventSurveys/event/responses/a', token('a'));
  await read('eventSurveys/event', token('head'));
  await read('eventSurveys/event', token('b'), false);
  await read('eventSurveys/event/responses/a', token('b'), false);
  const attendance = (uid) => ({
    studentUid: uid,
    studentId: uid.toUpperCase(),
    eventId: 'event',
    eventName: event.name,
    eventType: event.type,
    eventDescription: event.description,
    eventDate: event.date,
    timeIn: event.timeIn,
    timeOut: event.timeOut,
    location: event.location,
    audience: event.audience,
    status: 'checked-in',
    arrivalStatus: 'late',
    checkedInAt: SERVER,
    attendedAt: SERVER,
  });
  await write('attendance/a_event', attendance('a'), token('a'));
  await write('attendance/b_event', attendance('b'), token('b'), false);
  await write(
    'eventRosters/event',
    { eventId: 'event', attendanceRoster: { b: '2A' }, rosterVersion: 2, rosterCapturedAt: SERVER },
    token('b'),
    false
  );
  await privateEvent('event', { ...event, attendanceRoster: { b: '1A' } }, token('head'), false);
  await write('events/legacy', { ...event, rosterCapturedAt: date(-1000) }, 'owner');
  await read('events/legacy', token('b'), false);
  console.log(
    'Private roster read isolation, public event queries, eligible attendance, denied cross-section attendance and atomic version checks passed.'
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
