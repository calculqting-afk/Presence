const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const surveyModule = (name) => import('../../assets/js/controllers/surveys/' + name + '.js');

async function harness({ manager = false } = {}) {
  const queries = [],
    reads = [],
    events = [],
    documents = new Map();
  const context = vm.createContext({ Date, Object, Error, Map, Set, Promise, console });
  const snapshot = (id, data) => ({ id, exists: () => data !== undefined, data: () => data });
  const sdk = {
    collection: (_db, ...parts) => ({ path: parts.join('/') }),
    doc: (_db, ...parts) => ({ path: parts.join('/'), id: parts.at(-1) }),
    where: (field, op, value) => ({ kind: 'where', field, op, value }),
    orderBy: (field, direction) => ({ kind: 'order', field, direction }),
    limit: (count) => ({ kind: 'limit', count }),
    startAfter: (cursor) => ({ kind: 'cursor', cursor }),
    query: (reference, ...constraints) => ({ ...reference, constraints }),
    getDocsFromServer: async (query) => {
      queries.push(query);
      if (
        !manager &&
        !query.constraints.some(
          (c) => c.kind === 'where' && c.field === 'rosterPrivacy' && c.value === true
        )
      ) {
        throw Object.assign(new Error('Query could read private legacy events'), {
          code: 'permission-denied',
        });
      }
      let result = events.filter((event) =>
        query.constraints.filter((c) => c.kind === 'where').every((c) => event[c.field] === c.value)
      );
      const bound = query.constraints.find((c) => c.kind === 'limit');
      result = result.slice(0, bound?.count || result.length);
      return { docs: result.map((event) => snapshot(event.id, event)) };
    },
    getDocFromServer: async (reference) => {
      reads.push(reference.path);
      if (reference.path.startsWith('eventRosters/'))
        throw Error('A student must never read a full roster');
      return snapshot(reference.id, documents.get(reference.path));
    },
    runTransaction() {
      throw Error('No writes expected');
    },
    serverTimestamp: () => new Date(),
    writeBatch() {
      throw Error('No writes expected');
    },
  };
  const remote = new vm.SyntheticModule(
    Object.keys(sdk),
    function () {
      for (const [key, value] of Object.entries(sdk)) this.setExport(key, value);
    },
    { context }
  );
  const modules = new Map();
  function load(file) {
    if (!modules.has(file))
      modules.set(
        file,
        new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { context, identifier: file })
      );
    return modules.get(file);
  }
  const entry = load(path.join(root, 'assets/js/controllers/surveys/SurveyRepository.js'));
  await entry.link((specifier, from) =>
    specifier.startsWith('https:')
      ? remote
      : load(path.resolve(path.dirname(from.identifier), specifier.split('?')[0]))
  );
  await entry.evaluate();
  return {
    events,
    documents,
    queries,
    reads,
    create: (options = {}) =>
      new entry.namespace.SurveyRepository({
        db: {},
        uid: 'student',
        canManage: manager,
        ...options,
      }),
  };
}
const privateEvent = (id, extra = {}) => ({
  id,
  rosterId: id,
  rosterVersion: 1,
  rosterPrivacy: true,
  hasSurvey: true,
  audience: 'Section 2A',
  audienceSections: ['2A'],
  audienceGroups: { 'BS Info Tech': ['2A'] },
  rosterCapturedAt: new Date('2026-12-01'),
  ...extra,
});

test('student survey queries constrain private events and hydrate only active survey candidates', async () => {
  const h = await harness();
  h.events.push(
    privateEvent('allowed'),
    privateEvent('no-survey', { hasSurvey: false }),
    privateEvent('archived', { surveyArchived: true })
  );
  let candidates;
  const repo = h.create({
    hydrateEvents: async (events) => {
      candidates = events;
      return events.map((event) => ({
        ...event,
        attendanceRoster: { student: '2A' },
        rosterCourses: { student: 'BS Info Tech' },
      }));
    },
  });
  const events = await repo.events();
  assert.deepEqual(
    Array.from(candidates, (event) => event.id),
    ['allowed']
  );
  assert.equal(events[0].attendanceRoster.student, '2A');
  assert.ok(
    h.queries[0].constraints.some(
      (c) => c.kind === 'order' && c.field === 'openAt' && c.direction === 'desc'
    )
  );
  assert.ok(h.queries[0].constraints.some((c) => c.kind === 'limit' && c.count === 100));
  assert.equal(h.reads.length, 0);
});

test('organizer event and archive reads retain legacy and archived events without student hydration', async () => {
  const h = await harness({ manager: true });
  h.events.push(
    privateEvent('private'),
    privateEvent('legacy', { rosterPrivacy: false, surveyArchived: true })
  );
  let hydration = 0;
  const repo = h.create({
    hydrateEvents: async () => {
      hydration++;
      throw Error('Organizer must not use student eligibility');
    },
  });
  assert.equal((await repo.events()).length, 2);
  assert.equal(
    h.queries[0].constraints.some((c) => c.field === 'rosterPrivacy'),
    false
  );
  assert.equal((await repo.archivedEvents()).length, 1);
  h.documents.set('events/legacy', h.events[1]);
  assert.equal((await repo.event('legacy')).id, 'legacy');
  assert.equal(hydration, 0);
});

test('survey list, reopen and direct links reuse only cached own roster entries and captured assignments', async () => {
  const { EventRosterRepository } =
    await import('../../assets/js/controllers/events/EventRosterRepository.js');
  const { SurveyPolicy } = await surveyModule('SurveyPolicy');
  const h = await harness();
  h.events.push(privateEvent('allowed'), privateEvent('excluded'));
  const values = new Map(),
    storage = {
      getItem: (key) => values.get(key),
      setItem: (key, value) => values.set(key, value),
    };
  let requests = 0;
  const makeRoster = (uid) =>
    new EventRosterRepository({
      uid,
      storage,
      loadEligibility: async (ids) => {
        requests++;
        return {
          entries: ids.map((eventId) => ({
            eventId,
            rosterVersion: h.events.find((e) => e.id === eventId).rosterVersion,
            section: uid === 'student' && eventId === 'allowed' ? '2A' : null,
            course: uid === 'student' && eventId === 'allowed' ? 'BS Info Tech' : null,
          })),
        };
      },
    });
  const own = makeRoster('student'),
    repo = h.create({ hydrateEvents: (events) => own.hydrate(events) });
  const profile = {
    uid: 'student',
    active: true,
    course: 'BSA',
    section: '2B',
    createdAt: new Date('2020-01-01'),
  };
  const events = await repo.events(),
    policy = new SurveyPolicy();
  assert.equal(
    policy.eligible(profile, events[0]),
    true,
    'Captured membership survives changed profile fields'
  );
  assert.equal(
    policy.eligible({ ...profile, course: 'BS Info Tech', section: '2A' }, events[1]),
    false,
    'Matching a profile cannot bypass a captured roster'
  );
  assert.equal(
    policy.eligible(
      { ...profile, course: 'BS Info Tech', section: '2A', createdAt: new Date('2026-12-02') },
      events[1]
    ),
    true,
    'Students genuinely created after roster capture retain the existing eligibility fallback'
  );
  await repo.events();
  h.documents.set('events/allowed', h.events[0]);
  assert.equal(policy.eligible(profile, await repo.event('allowed')), true);
  const reopened = makeRoster('student');
  await h.create({ hydrateEvents: (events) => reopened.hydrate(events) }).events();
  assert.equal(requests, 1, 'List, direct link and reopening share cached own membership');
  const saved = JSON.parse(values.get('presence-event-eligibility-v1'));
  assert.equal(saved.uid, 'student');
  assert.ok(
    saved.entries.every((entry) => !('attendanceRoster' in entry) && !('rosterCourses' in entry))
  );
  h.events[0].rosterVersion = 2;
  await repo.events();
  assert.equal(requests, 2, 'Revision changes require fresh eligibility');
  await makeRoster('other').hydrate(h.events);
  assert.equal(requests, 3, 'Another account cannot reuse membership');
  assert.ok(h.reads.every((p) => !p.startsWith('eventRosters/')));
});

test('student survey reads fail closed without eligibility hydration and skip inactive direct links', async () => {
  const h = await harness();
  h.events.push(privateEvent('private'));
  await assert.rejects(h.create().events(), /access|eligibility|verified/i);
  h.documents.set('events/archived', privateEvent('archived', { surveyArchived: true }));
  h.documents.set('events/no-survey', privateEvent('no-survey', { hasSurvey: false }));
  assert.equal(await h.create().event('archived'), null);
  assert.equal(await h.create().event('no-survey'), null);
  assert.equal(await h.create().event('missing'), null);
});

function controllerFixture(repository) {
  return surveyModule('SurveyController').then(({ SurveyController }) => {
    const list = { textContent: '', innerHTML: '' },
      toasts = [];
    const controller = new SurveyController({
      repository,
      profile: () => ({ uid: 'student', active: true }),
      canManage: false,
      escapeHtml: String,
      document: {},
      window: { location: { href: 'https://school.test/' } },
      showToast: (...args) => toasts.push(args),
    });
    controller.visible = true;
    controller.section = { querySelector: () => list };
    controller.renderList = () => {
      list.textContent = 'Loaded ' + controller.events.length + ' surveys';
    };
    return { controller, list, toasts };
  });
}

test('failed survey loading clears the spinner, gives accurate advice and permits retry', async () => {
  let fail = true;
  const denied = Object.assign(new Error('Missing permission'), { code: 'permission-denied' });
  const { controller, list, toasts } = await controllerFixture({
    events: async () => {
      if (fail) throw denied;
      return [];
    },
  });
  await assert.rejects(controller.refresh(), denied);
  assert.match(list.textContent, /could not|unable|couldn.t/i);
  assert.doesNotMatch(list.textContent, /Loading/);
  controller.error(denied);
  assert.doesNotMatch(toasts[0][1], /Publish.*Rules/);
  fail = false;
  await controller.refresh();
  assert.equal(list.textContent, 'Loaded 0 surveys');
});

test('late failed refresh cannot replace a newer successful survey list', async () => {
  let rejectOld,
    calls = 0;
  const { controller, list } = await controllerFixture({
    events: () =>
      ++calls === 1
        ? new Promise((_, reject) => {
            rejectOld = reject;
          })
        : Promise.resolve([]),
  });
  const old = controller.refresh();
  await controller.refresh();
  rejectOld(new Error('Old request failed'));
  await old;
  assert.equal(list.textContent, 'Loaded 0 surveys');
});
async function featureHarness() {
  const calls = [],
    auth = { currentUser: { uid: 'student' } },
    context = vm.createContext({ Date, Object, Map, Set, Promise, Error, console });
  const modules = new Map();
  const stubs = {
    'SurveyController.js': {
      SurveyController: class {
        constructor(options) {
          Object.assign(this, options);
        }
      },
    },
    'SurveyReadRepository.js': {
      SurveyReadRepository: class {
        constructor(options) {
          Object.assign(this, options);
        }
      },
    },
    'firebase-config.js': { auth },
    'SurveyDeletionService.js': { SurveyDeletionService: class {} },
    'SurveyLocationService.js': { SurveyLocationService: class {} },
    'QrCodeLoader.js': { QrCodeLoader: class {} },
    'PasswordResetApi.js': {
      PasswordResetApi: class {
        async call(...args) {
          calls.push(args);
          return {
            entries: args[2].eventIds.map((eventId) => ({
              eventId,
              rosterVersion: 1,
              section: '2A',
              course: 'BS Info Tech',
            })),
          };
        }
      },
    },
  };
  function load(filename) {
    if (!modules.has(filename)) {
      const mock = stubs[path.basename(filename)];
      modules.set(
        filename,
        mock
          ? new vm.SyntheticModule(
              Object.keys(mock),
              function () {
                for (const [k, v] of Object.entries(mock)) this.setExport(k, v);
              },
              { context, identifier: filename }
            )
          : new vm.SourceTextModule(fs.readFileSync(filename, 'utf8'), {
              context,
              identifier: filename,
            })
      );
    }
    return modules.get(filename);
  }
  const entry = load(path.join(root, 'assets/js/controllers/surveys/SurveyFeature.js'));
  await entry.link((spec, from) =>
    load(path.resolve(path.dirname(from.identifier), spec.split('?')[0]))
  );
  await entry.evaluate();
  return {
    auth,
    calls,
    create: (options) =>
      entry.namespace.createSurveyFeature({
        db: {},
        uid: 'student',
        profile: () => ({ active: true }),
        window: {},
        document: {},
        canManage: false,
        ...options,
      }),
  };
}

test('production survey wiring reuses the matching dashboard repository and rejects account changes', async () => {
  const h = await featureHarness();
  let hydrations = 0;
  const controller = h.create({
    getRosterRepository: () => ({
      uid: 'student',
      hydrate: async (events) => {
        hydrations++;
        return events;
      },
    }),
  });
  assert.equal(controller.repository.canManage, false);
  await controller.repository.hydrateEvents([privateEvent('event')]);
  assert.equal(hydrations, 1);
  assert.equal(h.calls.length, 0);
  h.auth.currentUser = { uid: 'other' };
  assert.throws(
    () => controller.repository.hydrateEvents([privateEvent('event')]),
    /sign-in changed/i
  );
  assert.equal(hydrations, 1);
  const manager = h.create({ canManage: true });
  assert.equal(manager.repository.canManage, true);
  assert.equal(manager.repository.hydrateEvents, undefined);
});

test('production fallback uses the own-eligibility API once when storage is disabled and never trusts another account cache', async () => {
  const h = await featureHarness();
  const ownerWindow = {};
  Object.defineProperty(ownerWindow, 'sessionStorage', {
    get() {
      throw Error('storage disabled');
    },
  });
  const controller = h.create({
    window: ownerWindow,
    getRosterRepository: () => ({
      uid: 'other',
      hydrate() {
        throw Error('Wrong account repository');
      },
    }),
  });
  const events = [privateEvent('event')];
  assert.equal(
    (await controller.repository.hydrateEvents(events))[0].attendanceRoster.student,
    '2A'
  );
  await controller.repository.hydrateEvents(events);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0][0], '/v1/student/event-eligibility');
  assert.equal(h.calls[0][1].uid, 'student');
});

test('survey refresh still reports a failed selected-survey load instead of swallowing it as stale', async () => {
  const failure = new Error('Survey definition could not load');
  const { controller } = await controllerFixture({ events: async () => [] });
  controller.selectedEvent = { id: 'event' };
  controller.select = async () => {
    controller.generation++;
    throw failure;
  };
  await assert.rejects(controller.refresh(), failure);
});

test('the bounded newest-first student survey query has its required private-event index', () => {
  const indexes = JSON.parse(fs.readFileSync(path.join(root, 'firestore.indexes.json'), 'utf8'));
  assert.ok(
    indexes.indexes.some(
      (index) =>
        index.collectionGroup === 'events' &&
        index.queryScope === 'COLLECTION' &&
        index.fields.length === 2 &&
        index.fields[0].fieldPath === 'rosterPrivacy' &&
        index.fields[0].order === 'ASCENDING' &&
        index.fields[1].fieldPath === 'openAt' &&
        index.fields[1].order === 'DESCENDING'
    )
  );
});
