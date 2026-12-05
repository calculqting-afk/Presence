const test = require('node:test'),
  assert = require('node:assert/strict');
const now = Date.parse('2026-10-29T04:00:00Z');
async function fixture() {
  const { AttendanceSecurityService } =
    await import('../../workers/admin-api/src/attendance-security.js');
  const store = new Map([
      ['students/student', { active: true, role: 'student', section: '2A' }],
      [
        'events/event',
        {
          requiresGeofence: true,
          openAt: new Date(now - 60000),
          closeAt: new Date(now - 1000),
          checkOutClosesAt: new Date(now + 60000),
        },
      ],
      [
        'eventGeofences/event',
        {
          enabled: true,
          type: 'circle',
          latitude: 10,
          longitude: 124,
          radiusMeters: 50,
          _updateTime: 'version',
        },
      ],
    ]),
    writes = [];
  const db = {
    user: async () => ({ disabled: false, validSince: '0' }),
    write: (path, data, options) => ({ path, data, options }),
    transaction: async (fn) => {
      const changes = await fn(async (path) => store.get(path));
      for (const item of changes) {
        writes.push(item);
        store.set(item.path, item.data);
      }
    },
  };
  return {
    service: new AttendanceSecurityService(db, () => now),
    store,
    writes,
    claims: { sub: 'student', auth_time: now / 1000 - 100 },
    body: {
      eventId: 'event',
      action: 'in',
      sampledAt: now,
      location: { latitude: 10, longitude: 124, accuracy: 5, distanceMeters: 0 },
    },
  };
}

test('GPS rejects stale, future, missing and coarse samples before Firebase reads; boundary allowance remains capped', async () => {
  for (const sampledAt of [undefined, null, '123', now - 30001, now + 5001]) {
    const f = await fixture();
    f.service.db.user = async () => {
      throw Error('unexpected Firebase read');
    };
    await assert.rejects(f.service.location(f.claims, { ...f.body, sampledAt }), /GPS reading/);
    assert.equal(f.writes.length, 0);
  }
  for (const accuracy of [undefined, null, '5', NaN, -1, 50.01, 100000]) {
    const f = await fixture();
    f.service.db.user = async () => {
      throw Error('unexpected Firebase read');
    };
    await assert.rejects(
      f.service.location(f.claims, { ...f.body, location: { ...f.body.location, accuracy } }),
      /GPS/
    );
    assert.equal(f.writes.length, 0);
  }
  const f = await fixture();
  await f.service.location(f.claims, {
    ...f.body,
    sampledAt: now - 30000,
    location: { ...f.body.location, accuracy: 50 },
  });
  assert.equal(f.store.get('attendanceLocationProofs/student_event_in').expiresAt.getTime(), now);
  await assert.rejects(
    f.service.location(f.claims, {
      ...f.body,
      location: { ...f.body.location, latitude: 10.001, accuracy: 50 },
    }),
    /outside/
  );
  const g = await fixture();
  g.service.db.transaction = async (fn) => {
    g.service.now = () => now + 30001;
    return fn(async (path) => g.store.get(path));
  };
  await assert.rejects(g.service.location(g.claims, g.body), /GPS reading/);
});
test('GPS proof uses server geometry, current boundary, exact location and a 30-second deadline', async () => {
  const f = await fixture();
  await f.service.location(f.claims, f.body);
  const proof = f.store.get('attendanceLocationProofs/student_event_in');
  assert.equal(proof.studentUid, 'student');
  assert.equal(proof.expiresAt.getTime(), now + 30000);
  assert.deepEqual(proof.location, f.body.location);
  assert.equal(proof.geofence._updateTime, undefined);
  assert.equal(f.writes.length, 2);
});
test('GPS proof never extends the sample freshness deadline or future clock allowance', async () => {
  for (const offset of [-29000, 5000]) {
    const f = await fixture();
    await f.service.location(f.claims, { ...f.body, sampledAt: now + offset });
    assert.equal(
      f.store.get('attendanceLocationProofs/student_event_in').expiresAt.getTime(),
      now + Math.min(offset, 0) + 30000
    );
  }
});
test('GPS rejects forged outside positions, large accuracy allowance, invalid coordinates, stale sessions and closed windows', async () => {
  for (const location of [
    { latitude: 11, longitude: 124, accuracy: 100000, distanceMeters: 0 },
    { latitude: NaN, longitude: 124, accuracy: 0 },
    { latitude: 10, longitude: 124, accuracy: -1 },
  ]) {
    const f = await fixture();
    await assert.rejects(f.service.location(f.claims, { ...f.body, location }));
    assert.equal(f.writes.length, 0);
  }
  for (const patch of [
    { active: false },
    { mustChangePassword: true },
    { passwordResetRequired: true },
    { passwordResetValidAfter: now / 1000 },
  ]) {
    const f = await fixture();
    Object.assign(f.store.get('students/student'), patch);
    await assert.rejects(f.service.location(f.claims, f.body), /unrestricted/);
  }
  const f = await fixture();
  f.store.get('events/event').checkOutClosesAt = new Date(now - 1);
  await assert.rejects(f.service.location(f.claims, f.body), /closed/);
});
test('GPS validates polygon topology and membership on the server and enforces actor rate limits', async () => {
  const f = await fixture();
  f.store.set('eventGeofences/event', {
    enabled: true,
    type: 'polygon',
    vertices: [
      { latitude: 10, longitude: 124 },
      { latitude: 10, longitude: 124.001 },
      { latitude: 10.001, longitude: 124.001 },
      { latitude: 10.001, longitude: 124 },
    ],
  });
  await f.service.location(f.claims, f.body);
  await assert.rejects(
    f.service.location(f.claims, {
      ...f.body,
      location: { latitude: 10.005, longitude: 124.005, accuracy: 1 },
    }),
    /outside/
  );
  f.store.set('attendanceLocationLimits/student', { windowStart: now, count: 20 });
  await assert.rejects(f.service.location(f.claims, f.body), /Too many/);
  f.store.get('eventGeofences/event').vertices = [{ latitude: 10, longitude: 124 }];
  await assert.rejects(f.service.location(f.claims, f.body), /review/);
});
test('face acknowledgement requires the server secret, an active owner and a saved-file reference; replacements denied', async () => {
  const f = await fixture(),
    secret = 'x'.repeat(48),
    body = { fileId: 'saved-file-123456', fileName: 'Face.jpg' };
  await assert.rejects(f.service.face(f.claims, body, 'wrong', secret), /Server upload/);
  await assert.rejects(f.service.face(f.claims, body, secret, undefined), /setup/);
  await assert.rejects(f.service.face(f.claims, { fileId: 'bad' }, secret, secret), /saved photo/);
  assert.equal(f.writes.length, 0);
  await f.service.face(f.claims, body, secret, secret);
  assert.equal(f.store.get('faceRegistrations/student').confirmationSource, 'server-upload');
  assert.ok(!JSON.stringify(f.writes).includes(secret));
  await assert.rejects(f.service.face(f.claims, body, secret, secret), /already registered/);
});
test('location proof rejects unassigned students but preserves checkout for a removed participant with an existing check-in', async () => {
  const f = await fixture();
  f.store.get('events/event').attendanceRoster = { other: '2A' };
  await assert.rejects(f.service.location(f.claims, f.body), /not assigned/);
  await assert.rejects(f.service.location(f.claims, { ...f.body, action: 'out' }), /not assigned/);
  f.store.set('attendance/student_event', {
    studentUid: 'student',
    eventId: 'event',
    status: 'checked-in',
    checkedInAt: new Date(now - 10000),
  });
  await f.service.location(f.claims, { ...f.body, action: 'out' });
  assert.ok(f.store.has('attendanceLocationProofs/student_event_out'));
});
test('cache configuration uses memory and attempts legacy IndexedDB cleanup without removing academic self edits', () => {
  const fs = require('node:fs'),
    config = fs.readFileSync('config/firebase-config.js', 'utf8');
  assert.match(config, /export const db = \(runtime.db \|\|= getFirestore\(app\)\)/);
  assert.match(config, /clearIndexedDbPersistence\(db\)/);
  assert.doesNotMatch(config, /initializeFirestore\(/);
  assert.ok(!config.includes('persistentLocalCache'));
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  assert.match(rules, /"course", "section", "email", "phone"/);
});

test('concurrent Firebase config aliases share initialization and memory-cache cleanup', async () => {
  const vm = require('node:vm'),
    fs = require('node:fs');
  let initialized = 0,
    cleared = 0,
    listeners = 0,
    finishCleanup;
  const cleanup = new Promise((resolve) => {
    finishCleanup = resolve;
  });
  const database = {},
    apps = new Map(),
    databases = new Map();
  const context = vm.createContext({
    console,
    window: {
      addEventListener() {
        listeners++;
      },
    },
  });
  const api = {
    initializeApp: (_config, name = 'default') => {
      if (!apps.has(name)) apps.set(name, { name });
      return apps.get(name);
    },
    getAuth: (app) => ({ app }),
    getFirestore: (app) => {
      if (!databases.has(app.name)) {
        initialized++;
        databases.set(app.name, app.name === 'default' ? database : { app });
      }
      return databases.get(app.name);
    },
    clearIndexedDbPersistence: async () => {
      cleared++;
      await cleanup;
    },
  };
  const sdk = new vm.SyntheticModule(
    Object.keys(api),
    function () {
      for (const [key, value] of Object.entries(api)) this.setExport(key, value);
    },
    { context }
  );
  const source = fs.readFileSync('config/firebase-config.js', 'utf8');
  const modules = ['config/firebase-config.js', 'config/firebase-config.js?v=old'].map(
    (identifier) => new vm.SourceTextModule(source, { context, identifier })
  );
  await Promise.all(modules.map((module) => module.link(() => sdk)));
  await Promise.all(modules.map((module) => module.evaluate()));
  assert.equal(initialized, 1);
  assert.equal(apps.size, 1);
  assert.equal(modules[0].namespace.studentProvisioningAuth, undefined);
  const first = modules[0].namespace.getStudentProvisioningServices();
  const second = modules[1].namespace.getStudentProvisioningServices();
  assert.equal(first.auth, second.auth);
  assert.equal(first.db, second.db);
  assert.notEqual(first.auth, modules[0].namespace.auth);
  assert.equal(initialized, 2);
  assert.equal(apps.size, 2);
  assert.equal(cleared, 1);
  assert.equal(listeners, 1);
  assert.equal(modules[0].namespace.db, modules[1].namespace.db);
  assert.equal(modules[0].namespace.auth, modules[1].namespace.auth);
  assert.equal(
    modules[0].namespace.studentProvisioningDb,
    modules[1].namespace.studentProvisioningDb
  );
  finishCleanup();
  assert.equal(await modules[0].namespace.legacyCacheCleared, true);
});

test('Firebase config reuses an existing SDK instance even without its runtime guard', async () => {
  const vm = require('node:vm'),
    fs = require('node:fs');
  const existing = { cache: 'memory' },
    app = {},
    context = vm.createContext({ console, window: { addEventListener() {} } });
  let clears = 0;
  const api = {
    initializeApp: () => app,
    getAuth: () => ({}),
    getFirestore: () => existing,
    clearIndexedDbPersistence: async (db) => {
      assert.equal(db, existing);
      clears++;
    },
    initializeFirestore: () => {
      throw Error('initializeFirestore() has already been called with different options.');
    },
  };
  const sdk = new vm.SyntheticModule(
    Object.keys(api),
    function () {
      for (const [key, value] of Object.entries(api)) this.setExport(key, value);
    },
    { context }
  );
  const module = new vm.SourceTextModule(fs.readFileSync('config/firebase-config.js', 'utf8'), {
    context,
  });
  await module.link(() => sdk);
  await module.evaluate();
  assert.equal(module.namespace.db, existing);
  assert.equal(clears, 1);
});

test('GPS proof rejects course outsiders even when the section and saved UID match', async () => {
  const f = await fixture();
  const event = f.store.get('events/event');
  event.audienceGroups = { 'BS Info Tech': ['2A'] };
  event.rosterCourses = { student: 'BSA' };
  await assert.rejects(f.service.location(f.claims, f.body), /assigned|eligible|section/i);
  assert.equal(f.writes.length, 0);
});
