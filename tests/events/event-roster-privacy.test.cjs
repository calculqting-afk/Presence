const test = require('node:test');
const assert = require('node:assert/strict');
const { migrationWrites } = require('../../tools/migrate-event-rosters.cjs');

test('student eligibility survives refresh only for the same account and revision until expiry', async () => {
  const { EventRosterRepository } =
    await import('../../assets/js/controllers/events/EventRosterRepository.js');
  const values = new Map(),
    storage = {
      getItem: (key) => values.get(key),
      setItem: (key, value) => values.set(key, value),
    };
  let calls = 0,
    now = 1000;
  const loadEligibility = async (ids) => {
    calls++;
    return { entries: ids.map((eventId) => ({ eventId, rosterVersion: 1, section: '2A' })) };
  };
  const events = [{ id: 'event', rosterId: 'event', rosterVersion: 1 }];
  const create = (uid) =>
    new EventRosterRepository({ uid, storage, now: () => now, loadEligibility });
  await create('a').hydrate(events);
  assert.equal(calls, 1);
  const reopened = create('a');
  assert.deepEqual((await reopened.hydrate(events))[0].attendanceRoster, { a: '2A' });
  assert.equal(calls, 1, 'refresh must reuse the unexpired own membership');
  assert.equal(create('b').cache.size, 0, 'another account cannot reuse membership');
  const changed = { ...events[0], rosterVersion: 2 };
  await assert.rejects(reopened.hydrate([changed]), /changed/);
  assert.equal(calls, 2, 'a new roster revision requires a server lookup');
  now += 1800001;
  await reopened.hydrate(events);
  assert.equal(calls, 3, 'expired membership must be refreshed');
  const saved = JSON.parse(values.get('presence-event-eligibility-v1'));
  assert.deepEqual(Object.keys(saved.entries[0]).sort(), ['expiresAt', 'key', 'section']);
});

test('disabled browser storage falls back to normal reads and admins never persist full rosters', async () => {
  const { EventRosterRepository } =
    await import('../../assets/js/controllers/events/EventRosterRepository.js');
  let writes = 0;
  const storage = {
    getItem() {
      throw Error('disabled');
    },
    setItem() {
      writes++;
      throw Error('disabled');
    },
  };
  const events = [{ id: 'event', rosterId: 'event', rosterVersion: 1 }];
  const student = new EventRosterRepository({
    uid: 'a',
    storage,
    loadEligibility: async () => ({
      entries: [{ eventId: 'event', rosterVersion: 1, section: null }],
    }),
  });
  assert.deepEqual((await student.hydrate(events))[0].attendanceRoster, {});
  const admin = new EventRosterRepository({
    uid: 'admin',
    storage,
    loadRoster: async () => ({ rosterVersion: 1, attendanceRoster: { a: '2A', b: '2B' } }),
  });
  await admin.hydrate(events);
  assert.equal(writes, 1, 'only the student projection attempts persistence');
});

test('student roster projections contain only the requesting UID and reuse unchanged revisions', async () => {
  const { EventRosterRepository } =
    await import('../../assets/js/controllers/events/EventRosterRepository.js');
  let calls = 0;
  const repository = new EventRosterRepository({
    uid: 'a',
    loadEligibility: async (ids) => {
      calls++;
      return { entries: ids.map((eventId) => ({ eventId, rosterVersion: calls, section: '2A' })) };
    },
  });
  const event = { id: 'event', rosterId: 'event', rosterVersion: 1, rosterPending: true };
  assert.deepEqual((await repository.hydrate([event]))[0].attendanceRoster, { a: '2A' });
  await repository.hydrate([event]);
  assert.equal(calls, 1);
  await repository.hydrate([{ ...event, rosterVersion: 2 }]);
  assert.equal(calls, 2);
});

test('roster projection rejects missing and stale revisions instead of falling back to section', async () => {
  const { EventRosterRepository } =
    await import('../../assets/js/controllers/events/EventRosterRepository.js');
  const repository = new EventRosterRepository({
    uid: 'a',
    loadEligibility: async () => ({ entries: [{ eventId: 'event', rosterVersion: 1 }] }),
  });
  await assert.rejects(
    repository.hydrate([{ id: 'event', rosterId: 'event', rosterVersion: 2 }]),
    /changed/
  );
  const { EventAudiencePolicy } =
    await import('../../assets/js/controllers/events/EventAudiencePolicy.js');
  assert.equal(
    EventAudiencePolicy.canAttend(
      { uid: 'a', section: '2A' },
      { audience: 'Section 2A', rosterPending: true }
    ),
    false
  );
});

test('overlapping event listeners share in-flight eligibility requests and failures can retry', async () => {
  const { EventRosterRepository } =
    await import('../../assets/js/controllers/events/EventRosterRepository.js');
  let calls = 0,
    finish;
  const repository = new EventRosterRepository({
    uid: 'a',
    loadEligibility: async () => {
      calls++;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  const events = [{ id: 'event', rosterId: 'event', rosterVersion: 1 }];
  const first = repository.hydrate(events),
    second = repository.hydrate(events);
  assert.equal(calls, 1);
  finish({ entries: [{ eventId: 'event', rosterVersion: 1, section: null }] });
  await Promise.all([first, second]);
  assert.equal(repository.pending.size, 0);
  const failed = new EventRosterRepository({
    loadRoster: async () => {
      throw Error('offline');
    },
  });
  await assert.rejects(failed.hydrate(events), /offline/);
  assert.equal(failed.pending.size, 0);
  failed.loadRoster = async () => ({ rosterVersion: 1, attendanceRoster: {} });
  await failed.hydrate(events);
});

test('backend event reads join private rosters in the same transaction and reject mismatched versions', async () => {
  const { FirebaseGateway, encode } = await import('../../workers/admin-api/src/firebase.js');
  const db = Object.create(FirebaseGateway.prototype),
    requests = [];
  db.base = 'https://example.test/documents';
  let version = 2;
  db.call = async (url) => {
    requests.push(url);
    const data = url.includes('/events/')
      ? { rosterId: 'event', rosterVersion: 2 }
      : { rosterVersion: version, attendanceRoster: { a: '2A' } };
    return {
      fields: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, encode(value)])),
    };
  };
  assert.deepEqual((await db.get('events/event', 'transaction')).attendanceRoster, { a: '2A' });
  assert.equal(requests.length, 2);
  assert.equal(
    requests.every((url) => url.includes('transaction=transaction')),
    true
  );
  version = 1;
  await assert.rejects(db.get('events/event'), /participants/);
});

test('event saves atomically separate private membership from public schedule fields', async () => {
  const { stagePrivateEventRoster } =
    await import('../../assets/js/controllers/events/EventRosterRepository.js');
  const writes = [],
    record = {
      name: 'Assembly',
      attendanceRoster: { a: '2A', b: '2B' },
      rosterVersion: 2,
      rosterCapturedAt: 'timestamp',
    };
  stagePrivateEventRoster({ set: (...args) => writes.push(args) }, { id: 'event' }, record, {
    rosterReference: (id) => ({ id, private: true }),
    deleteField: () => 'DELETE',
    options: { merge: true },
  });
  assert.deepEqual(writes[0][1].attendanceRoster, { a: '2A', b: '2B' });
  assert.equal(writes[1][1].attendanceRoster, 'DELETE');
  assert.equal(writes[1][1].rosterId, 'event');
  assert.equal(writes[1][1].rosterPrivacy, true);
  assert.deepEqual(record.attendanceRoster, { a: '2A', b: '2B' });
});

test('eligibility endpoint projects membership and rejects caller-selected student identities', async () => {
  const { EventRosterService } = await import('../../workers/admin-api/src/event-rosters.js');
  const db = {
    user: async () => ({ validSince: '0' }),
    get: async (path) =>
      path.startsWith('students/')
        ? { active: true }
        : { eventId: 'event', rosterVersion: 3, attendanceRoster: { a: '2A', b: '2B' } },
  };
  const service = new EventRosterService(db),
    claims = { sub: 'a', auth_time: 10 };
  assert.deepEqual(await service.eligibility(claims, { eventIds: ['event'] }), {
    entries: [{ eventId: 'event', rosterVersion: 3, section: '2A' }],
  });
  await assert.rejects(
    service.eligibility(claims, { eventIds: ['event'], studentUid: 'b' }),
    /thirty/
  );
  db.get = async () => ({ active: false });
  await assert.rejects(service.eligibility(claims, { eventIds: ['event'] }), /active/);
});

test('migration preserves roster and schedule exactly with concurrency preconditions and safe reruns', () => {
  const event = {
    name: 'projects/presence-a873f/databases/(default)/documents/events/event',
    updateTime: 'version',
    fields: {
      name: { stringValue: 'Assembly' },
      attendanceRoster: { mapValue: { fields: { a: { stringValue: '2A' } } } },
      rosterCapturedAt: { timestampValue: '2026-12-01T00:00:00Z' },
    },
  };
  const writes = migrationWrites(event, null);
  assert.deepEqual(writes[0].update.fields.attendanceRoster, event.fields.attendanceRoster);
  assert.deepEqual(writes[0].currentDocument, { exists: false });
  assert.deepEqual(writes[1].currentDocument, { updateTime: 'version' });
  assert.equal(writes[1].update.fields.attendanceRoster, undefined);
  assert.deepEqual(writes[1].update.fields.name, event.fields.name);
  assert.deepEqual(
    migrationWrites({ ...event, fields: writes[1].update.fields }, writes[0].update),
    []
  );
  assert.throws(
    () => migrationWrites({ ...event, fields: writes[1].update.fields }, null),
    /mismatched/
  );
  assert.throws(() => migrationWrites(event, {}), /already exists/);
});

test('course snapshots remain private and student eligibility caching stores only the own course', async () => {
  const { EventRosterRepository, stagePrivateEventRoster } =
    await import('../../assets/js/controllers/events/EventRosterRepository.js');
  const writes = [];
  const record = {
    rosterVersion: 1,
    rosterCapturedAt: 'stamp',
    audienceGroups: { 'BS Info Tech': ['2A'] },
    attendanceRoster: { a: '2A', b: '2A' },
    rosterCourses: { a: 'BS Info Tech', b: 'BSA' },
  };
  stagePrivateEventRoster(
    { set: (ref, data) => writes.push({ ref, data }) },
    { id: 'event' },
    record,
    { rosterReference: (id) => ({ id }) }
  );
  assert.equal(writes[1].data.rosterCourses, undefined);
  assert.deepEqual(writes[0].data.rosterCourses, record.rosterCourses);
  let calls = 0;
  const values = new Map();
  const storage = { getItem: (k) => values.get(k), setItem: (k, v) => values.set(k, v) };
  const event = {
    id: 'event',
    rosterId: 'event',
    rosterVersion: 1,
    audienceGroups: record.audienceGroups,
    audienceSections: ['2A'],
  };
  const options = {
    uid: 'a',
    storage,
    loadEligibility: async () => {
      calls++;
      return {
        entries: [{ eventId: 'event', rosterVersion: 1, section: '2A', course: 'BS Info Tech' }],
      };
    },
  };
  const hydrated = (await new EventRosterRepository(options).hydrate([event]))[0];
  assert.deepEqual(hydrated.rosterCourses, { a: 'BS Info Tech' });
  assert.equal(JSON.stringify([...values.values()]).includes('BSA'), false);
  await new EventRosterRepository(options).hydrate([event]);
  assert.equal(calls, 1);
});
