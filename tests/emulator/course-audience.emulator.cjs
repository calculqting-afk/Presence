// Run ONLY against a local demo-project emulator; never uses Firebase credentials.
const assert = require('node:assert/strict');
const project = 'demo-presence-course-audience',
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
            .filter(([, child]) => child !== undefined)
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
async function privateEvent(id, event, auth, allowed = true, extraWrites = []) {
  const { attendanceRoster, rosterCourses, ...schedule } = event;
  const items = [
    ['events/' + id, { ...schedule, rosterId: id, rosterPrivacy: true }],
    [
      'eventRosters/' + id,
      {
        eventId: id,
        attendanceRoster,
        ...(rosterCourses ? { rosterCourses } : {}),
        rosterVersion: event.rosterVersion,
        rosterCapturedAt: event.rosterCapturedAt,
      },
    ],
  ];
  const writes = [...items, ...extraWrites].map(([path, data]) => {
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
  const fs = require('node:fs');
  let r = await fetch('http://' + host + '/emulator/v1/projects/' + project + ':securityRules', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      rules: {
        files: [{ name: 'firestore.rules', content: fs.readFileSync('firestore.rules', 'utf8') }],
      },
    }),
  });
  assert.equal(r.ok, true, await r.text());
  r = await fetch(
    'http://' + host + '/emulator/v1/projects/' + project + '/databases/(default)/documents',
    { method: 'DELETE' }
  );
  assert.equal(r.ok, true);
  for (const [uid, course, section, role] of [
    ['it', 'BS Info Tech', '2A', 'student'],
    ['bsa', 'BSA', '2A', 'student'],
    ['mb', 'BSMB', '2B', 'student'],
    ['newit', 'BS Info Tech', '2A', 'student'],
    ['newbsa', 'BSA', '2A', 'student'],
    ['head', 'BS Info Tech', '2A', 'head_admin'],
  ]) {
    await write('students/' + uid, {
      accountId: uid.toUpperCase(),
      course,
      section,
      active: true,
      role,
      createdAt: date(-864000000),
    });
    await write('faceRegistrations/' + uid, { registered: true });
  }
  const event = {
    name: 'Course audience',
    type: 'Assembly',
    date: new Date(now + 8 * 3600000).toISOString().slice(0, 10),
    location: 'Hall',
    timeIn: '07:00',
    checkInCutoff: '09:00',
    timeOut: '11:00',
    checkOutCutoff: '12:10',
    audience: 'Selected sections',
    description: '',
    requiresGeofence: false,
    openAt: date(-3600000),
    checkInClosesAt: date(-1800000),
    closeAt: date(1800000),
    checkOutClosesAt: date(3600000),
    rosterCapturedAt: SERVER,
    audienceSections: ['2A', '2B'],
    sectionAssignedAt: { '2A': SERVER, '2B': SERVER },
    audienceGroups: { 'BS Info Tech': ['2A'], BSMB: ['2B'] },
    audienceGroupAssignedAt: { 'BS Info Tech': { '2A': SERVER }, BSMB: { '2B': SERVER } },
    attendanceRoster: { it: '2A', mb: '2B', bsa: '2A' },
    rosterCourses: { it: 'BS Info Tech', mb: 'BSMB', bsa: 'BSA' },
    rosterVersion: 1,
    createdAt: SERVER,
    updatedAt: SERVER,
  };
  await privateEvent('course', event, token('head'));
  await read('events/course', token('bsa'));
  await read('eventRosters/course', token('bsa'), false);
  const attendance = (uid) => ({
    studentUid: uid,
    studentId: uid.toUpperCase(),
    eventId: 'course',
    eventName: event.name,
    eventType: event.type,
    eventDescription: '',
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
  await write('attendance/it_course', attendance('it'), token('it'));
  await write('attendance/mb_course', attendance('mb'), token('mb'));
  await write('attendance/bsa_course', attendance('bsa'), token('bsa'), false);
  await write('students/newit', {
    accountId: 'NEWIT',
    course: 'BS Info Tech',
    section: '2A',
    active: true,
    role: 'student',
    createdAt: SERVER,
  });
  await write('students/newbsa', {
    accountId: 'NEWBSA',
    course: 'BSA',
    section: '2A',
    active: true,
    role: 'student',
    createdAt: SERVER,
  });
  await write('attendance/newit_course', attendance('newit'), token('newit'));
  await write('attendance/newbsa_course', attendance('newbsa'), token('newbsa'), false);
  await privateEvent('invalid', { ...event, audienceGroups: { BSA: [] } }, token('head'), false);
  await privateEvent(
    'missing-course',
    { ...event, rosterCourses: undefined },
    token('head'),
    false
  );
  const all = {
    ...event,
    audience: 'All students',
    audienceSections: [],
    sectionAssignedAt: Object.fromEntries(
      ['1A', '1B', '2A', '2B', '3A', '3B', '4A', '4B'].map((section) => [section, SERVER])
    ),
    audienceGroups: {},
    audienceGroupAssignedAt: Object.fromEntries(
      ['BS Info Tech', 'BSA', 'BSMB', 'BSFI'].map((course) => [
        course,
        Object.fromEntries(
          ['1A', '1B', '2A', '2B', '3A', '3B', '4A', '4B'].map((section) => [section, SERVER])
        ),
      ])
    ),
  };
  await privateEvent('all', all, token('head'));
  const staggered = {
    ...event,
    createdAt: date(-864000000),
    rosterCapturedAt: date(-5000),
    sectionAssignedAt: { '2A': date(-20000), '2B': date(-10000) },
    audienceGroupAssignedAt: {
      'BS Info Tech': { '2A': date(-20000) },
      BSMB: { '2B': date(-10000) },
    },
  };
  await privateEvent('staggered', staggered, 'owner');
  await privateEvent(
    'staggered',
    {
      ...staggered,
      rosterVersion: 2,
      rosterCapturedAt: SERVER,
      updatedAt: SERVER,
    },
    token('head')
  );
  const nextStaggered = {
    ...staggered,
    rosterVersion: 3,
    rosterCapturedAt: SERVER,
    updatedAt: SERVER,
  };
  for (const patch of [
    { audienceGroups: { Unknown: ['2A', '2B'] } },
    { audienceGroups: { 'BS Info Tech': ['2A', '9Z'], BSMB: ['2B'] } },
    { audienceGroupAssignedAt: { 'BS Info Tech': { '2A': date(-20000) } } },
    { audienceGroupAssignedAt: { ...staggered.audienceGroupAssignedAt, BSA: {} } },
    {
      audienceGroupAssignedAt: {
        ...staggered.audienceGroupAssignedAt,
        BSMB: { '2B': date(86400000) },
      },
    },
    { rosterCourses: { it: 'BS Info Tech' } },
    { rosterVersion: 2 },
  ])
    await privateEvent('staggered', { ...nextStaggered, ...patch }, token('head'), false);
  await privateEvent('staggered', nextStaggered, token('it'), false);
  await write(
    'eventRosters/course',
    {
      eventId: 'course',
      rosterVersion: 1,
      rosterCapturedAt: SERVER,
      attendanceRoster: { bsa: '2A' },
      rosterCourses: { bsa: 'BS Info Tech' },
    },
    token('bsa'),
    false
  );
  await privateEvent(
    'course',
    {
      ...event,
      rosterVersion: 2,
      audienceGroups: { BSMB: ['2B'] },
      audienceGroupAssignedAt: { BSMB: { '2B': SERVER } },
      audience: 'Section 2B',
      audienceSections: ['2B'],
      sectionAssignedAt: { '2B': SERVER },
      attendanceRoster: { mb: '2B' },
      rosterCourses: { mb: 'BSMB' },
    },
    token('head')
  );
  // A student removed from the audience still completes their existing check-in.
  const checkout = {
    ...attendance('it'),
    status: 'completed',
    checkedInAt: date(-1000),
    attendedAt: date(-1000),
    checkedOutAt: SERVER,
  };
  // Restore the exact saved check-in timestamps through local fixture authority only.
  await write(
    'attendance/it_course',
    { ...attendance('it'), checkedInAt: date(-1000), attendedAt: date(-1000) },
    'owner'
  );
  await write(
    'events/course',
    {
      ...event,
      attendanceRoster: undefined,
      rosterCourses: undefined,
      rosterId: 'course',
      rosterPrivacy: true,
      rosterVersion: 2,
      audienceGroups: { BSMB: ['2B'] },
      closeAt: date(-100),
      checkOutClosesAt: date(3600000),
    },
    'owner'
  );
  await write('attendance/it_course', checkout, token('it'));
  const legacy = {
    ...event,
    createdAt: date(-7200000),
    audienceGroups: undefined,
    audienceGroupAssignedAt: undefined,
    rosterCourses: undefined,
    rosterCapturedAt: date(-7200000),
    sectionAssignedAt: { '2A': date(-7200000), '2B': date(-7200000) },
    closeAt: date(-2000),
    checkOutClosesAt: date(-1000),
  };
  await privateEvent('closed-legacy', legacy, 'owner');
  const confirmed = {
    ...legacy,
    audienceGroups: { 'BS Info Tech': ['2A', '2B'] },
    audienceGroupAssignedAt: { 'BS Info Tech': { '2A': date(-7200000), '2B': date(-7200000) } },
    rosterCourses: { it: 'BS Info Tech' },
    attendanceRoster: { it: '2A' },
    rosterCapturedAt: SERVER,
    rosterVersion: 2,
    updatedAt: SERVER,
  };
  await privateEvent('closed-legacy', confirmed, token('head'));
  const { activityRecord, activitySnapshot } =
    await import('../../assets/js/controllers/admin/ActivityRecordPolicy.js');
  const historical = {
    ...legacy,
    name: 'Pasko sa SLSU-BC 2026 — Afternoon',
    sessionPeriod: 'afternoon',
    sessionGroupId: 'historical-afternoon',
    sessionBaseName: 'Pasko sa SLSU-BC 2026',
    date: '2026-12-01',
    timeIn: '15:00',
    checkInCutoff: '16:50',
    timeOut: '19:15',
    checkOutCutoff: '20:00',
    openAt: new Date('2026-12-01T07:00:00Z'),
    checkInClosesAt: new Date('2026-12-01T08:50:00Z'),
    closeAt: new Date('2026-12-01T11:15:00Z'),
    checkOutClosesAt: new Date('2026-12-01T12:00:00Z'),
    requiresGeofence: true,
  };
  const narrowed = {
    ...historical,
    ...Object.fromEntries(
      [
        'audienceGroups',
        'audienceGroupAssignedAt',
        'rosterCourses',
        'attendanceRoster',
        'rosterCapturedAt',
        'rosterVersion',
        'updatedAt',
      ].map((key) => [key, confirmed[key]])
    ),
  };
  await privateEvent('historical-afternoon', historical, 'owner');
  const boundary = {
    enabled: true,
    type: 'polygon',
    address: 'Campus',
    vertices: [
      { latitude: 10, longitude: 124 },
      { latitude: 10.001, longitude: 124 },
      { latitude: 10.002, longitude: 124.001 },
      { latitude: 10.001, longitude: 124.002 },
      { latitude: 10, longitude: 124.001 },
    ],
  };
  await write('eventGeofences/historical-afternoon', boundary, 'owner');
  await write(
    'attendance/it_historical-afternoon',
    {
      ...attendance('it'),
      eventId: 'historical-afternoon',
      checkedInAt: historical.openAt,
      attendedAt: historical.openAt,
    },
    'owner'
  );
  const savedAttendance = await (
    await fetch(base + '/attendance/it_historical-afternoon', {
      headers: { Authorization: 'Bearer owner' },
    })
  ).json();
  await privateEvent('historical-afternoon', narrowed, token('head'), true, [
    ['eventGeofences/historical-afternoon', boundary],
    [
      'eventPushOutbox/historical-afternoon',
      { eventId: 'historical-afternoon', pending: true, requestedAt: SERVER },
    ],
    [
      'activityLogs/course-confirmation',
      activityRecord({
        action: 'event-updated',
        actorUid: 'head',
        eventId: 'historical-afternoon',
        eventName: narrowed.name,
        reason: 'Confirm assigned courses',
        before: activitySnapshot('event', historical),
        after: activitySnapshot('event', narrowed),
        createdAt: SERVER,
      }),
    ],
  ]);
  const preservedAttendance = await (
    await fetch(base + '/attendance/it_historical-afternoon', {
      headers: { Authorization: 'Bearer owner' },
    })
  ).json();
  assert.deepEqual(
    preservedAttendance,
    savedAttendance,
    'Course confirmation must not rewrite attendance.'
  );
  for (const [id, actor, groups] of [
    ['historical-super', '8uEjAk72BLWKjvnQJEatBdeVAi02', { 'BS Info Tech': ['2A', '2B'] }],
    [
      'historical-all-courses',
      'head',
      Object.fromEntries(
        ['BS Info Tech', 'BSA', 'BSMB', 'BSFI'].map((course) => [course, ['2A', '2B']])
      ),
    ],
  ]) {
    const before = { ...historical, sessionGroupId: id };
    const after = {
      ...narrowed,
      sessionGroupId: id,
      audienceGroups: groups,
      audienceGroupAssignedAt: Object.fromEntries(
        Object.keys(groups).map((course) => [
          course,
          confirmed.audienceGroupAssignedAt['BS Info Tech'],
        ])
      ),
    };
    await privateEvent(id, before, 'owner');
    await write('eventGeofences/' + id, boundary, 'owner');
    await privateEvent(id, after, token(actor), true, [
      ['eventGeofences/' + id, boundary],
      ['eventPushOutbox/' + id, { eventId: id, pending: true, requestedAt: SERVER }],
      [
        'activityLogs/' + id,
        activityRecord({
          action: 'event-updated',
          actorUid: actor,
          eventId: id,
          eventName: after.name,
          reason: 'Confirm assigned courses',
          before: activitySnapshot('event', before),
          after: activitySnapshot('event', after),
          createdAt: SERVER,
        }),
      ],
    ]);
  }
  await privateEvent('closed-legacy', { ...confirmed, rosterVersion: 3 }, token('head'), false);
  await privateEvent('closed-legacy-bad', legacy, 'owner');
  await privateEvent(
    'closed-legacy-bad',
    {
      ...confirmed,
      audienceSections: ['2A'],
      audience: 'Section 2A',
      sectionAssignedAt: { '2A': date(-7200000) },
      audienceGroups: { 'BS Info Tech': ['2A'] },
      audienceGroupAssignedAt: { 'BS Info Tech': { '2A': date(-7200000) } },
    },
    token('head'),
    false
  );
  console.log(
    'Course audience Rules passed: course/section pairs, same-section outsiders denied, captured courses, new-student restrictions, all-course shortcut, invalid assignments, private roster tampering and removed-participant checkout.'
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
