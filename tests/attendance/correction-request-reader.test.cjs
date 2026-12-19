const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
async function moduleWith(sdk = {}) {
  const context = vm.createContext({ console }),
    cache = new Map();
  const exports = {
    collection: (...args) => args,
    doc: (...args) => args,
    query: (...args) => args,
    where: (...args) => ({ where: args }),
    orderBy: (...args) => ({ orderBy: args }),
    limit: (size) => ({ limit: size }),
    startAfter: (cursor) => ({ cursor }),
    getDocsFromServer: async () => ({ docs: [] }),
    getDocFromServer: async () => ({ exists: () => false }),
    getCountFromServer: async () => ({ data: () => ({ count: 0 }) }),
    ...sdk,
  };
  const firebase = new vm.SyntheticModule(
    Object.keys(exports),
    function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    },
    { context }
  );
  const load = (file) => {
    if (!cache.has(file))
      cache.set(
        file,
        new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { context, identifier: file })
      );
    return cache.get(file);
  };
  const entry = load(
    path.join(root, 'assets/js/controllers/attendance/CorrectionRequestReader.js')
  );
  await entry.link((specifier, parent) =>
    specifier.startsWith('https:')
      ? firebase
      : load(path.resolve(path.dirname(parent.identifier), specifier))
  );
  await entry.evaluate();
  return entry.namespace;
}
function emitter() {
  const listeners = new Map();
  return {
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => listeners.get(type)?.delete(fn),
    emit: (type) => {
      for (const fn of listeners.get(type) || []) fn({});
    },
  };
}
async function fixture({ role = 'attendance_admin', visibility = 'visible' } = {}) {
  const { CorrectionRequestReader } = await moduleWith();
  let clock = 100000,
    view = 'dashboard',
    uid = 'admin';
  const nodes = new Map();
  const field = (selector) => {
    if (!nodes.has(selector))
      nodes.set(selector, { innerHTML: '', textContent: '', hidden: false, disabled: false });
    return nodes.get(selector);
  };
  const document = { ...emitter(), visibilityState: visibility };
  const window = {
    ...emitter(),
    setInterval() {
      throw Error('Background polling is forbidden');
    },
  };
  const calls = { pages: [], counts: 0, ids: [], decisions: [] };
  const repository = {
    page: async (query) => {
      calls.pages.push(query);
      return {
        rows: Array.from({ length: 25 }, (_, i) => ({ id: 'request-' + i, status: 'pending' })),
        cursor: 'page-1',
        more: true,
      };
    },
    count: async () => {
      calls.counts++;
      return 80;
    },
    resolveStudentId: async (id) => {
      calls.ids.push(id);
      return id === '2510004-1' ? 'student-uid' : '';
    },
    decision: async (id) => {
      calls.decisions.push(id);
      return { id, status: 'approved', reviewedByName: 'Verified Admin' };
    },
  };
  const controller = {
    initialized: true,
    user: { uid: 'admin' },
    getUser: () => ({ uid }),
    role,
    getView: () => view,
    root: { ownerDocument: document, querySelector: field },
    window,
    requests: [],
    declineDrafts: new Map(),
    render() {
      this.renders = (this.renders || 0) + 1;
    },
    updateBadge(count) {
      this.badgeCount = count;
    },
  };
  const reader = new CorrectionRequestReader({ controller, repository, now: () => clock });
  reader.initialize();
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  return {
    reader,
    repository,
    controller,
    calls,
    field,
    document,
    window,
    settle,
    open: async () => {
      view = 'correction-requests';
      reader.visibility();
      await settle();
    },
    leave: () => {
      view = 'dashboard';
      reader.visibility();
    },
    advance: (ms) => (clock += ms),
    changeUser: (value) => {
      uid = value;
      reader.visibility();
    },
  };
}
test('request queries use 25 newest records, exact UID/status constraints and document cursors', async () => {
  const queries = [];
  const docs = Array.from({ length: 25 }, (_, i) => ({
    id: String(i),
    data: () => ({ studentUid: 's' }),
  }));
  const { CorrectionRequestRepository } = await moduleWith({
    getDocsFromServer: async (query) => {
      queries.push(query);
      return { docs };
    },
  });
  const repo = new CorrectionRequestRepository('db');
  const first = await repo.page({ status: 'approved', studentUid: 's' });
  assert.equal(first.rows.length, 25);
  assert.equal(first.more, true);
  assert.equal(first.cursor, docs[24]);
  assert.deepEqual(JSON.parse(JSON.stringify(queries[0].slice(1))), [
    { where: ['status', '==', 'approved'] },
    { where: ['studentUid', '==', 's'] },
    { orderBy: ['submittedAt', 'desc'] },
    { limit: 25 },
  ]);
  await repo.page({ status: 'all', cursor: first.cursor });
  assert.equal(queries[1][2].cursor, docs[24]);
  assert.equal(queries[1].at(-1).limit, 25);
  await assert.rejects(repo.page({ status: 'forged' }));
  await repo.resolveStudentId('2510004-1');
  assert.deepEqual(JSON.parse(JSON.stringify(queries[2].slice(1))), [
    { where: ['accountId', '==', '2510004-1'] },
    { limit: 1 },
  ]);
  await assert.rejects(repo.resolveStudentId('../other'));
});
test('navigation count loads before visiting requests while queue pages stay lazy and cached', async () => {
  const f = await fixture();
  assert.equal(f.calls.pages.length, 0);
  assert.equal(f.calls.counts, 1);
  assert.equal(f.controller.badgeCount, 80);
  await f.open();
  assert.equal(f.calls.pages.length, 1);
  assert.equal(f.calls.counts, 1);
  assert.equal(f.controller.badgeCount, 80);
  assert.equal(f.controller.requests.length, 25);
  f.leave();
  f.advance(59000);
  await f.open();
  assert.equal(f.calls.pages.length, 1);
  assert.equal(f.calls.counts, 1);
  f.leave();
  f.advance(1001);
  await f.open();
  assert.equal(f.calls.pages.length, 2);
  assert.equal(f.calls.counts, 2);
  assert.equal(f.calls.pages[1].cursor, null);
  f.reader.dispose();
  assert.equal(f.controller.requests.length, 0);
  assert.equal(f.field('[data-request-list]').innerHTML, '');
});

test('closed request pages reuse the aggregate count for five minutes with no detail reads', async () => {
  const f = await fixture();
  await f.settle();
  assert.equal(f.controller.badgeCount, 80);
  for (let i = 0; i < 10; i++) f.reader.visibility();
  f.advance(299999);
  f.reader.visibility();
  await f.settle();
  assert.equal(f.calls.counts, 1);
  assert.equal(f.calls.pages.length, 0);
  assert.equal(f.calls.ids.length, 0);
  assert.equal(f.reader.metadata.size, 0);
  f.advance(1);
  f.reader.visibility();
  await f.settle();
  assert.equal(f.calls.counts, 2);
  assert.equal(f.calls.pages.length, 0);
  f.reader.dispose();
});

test('navigation cannot cancel or duplicate an in-flight pending count', async () => {
  const f = await fixture();
  let resolve;
  f.repository.count = () => {
    f.calls.counts++;
    return new Promise((done) => {
      resolve = done;
    });
  };
  const pending = f.reader.refreshCount(true);
  await f.open();
  f.leave();
  await f.open();
  assert.equal(f.calls.counts, 2, 'startup count plus one forced refresh');
  f.leave();
  resolve(4);
  await pending;
  assert.equal(f.controller.badgeCount, 4, 'the warning updates on Dashboard');
  f.reader.dispose();
});

test('background counts ignore late results and retry on resume without loading the queue', async () => {
  const f = await fixture();
  let resolve;
  f.repository.count = () =>
    new Promise((done) => {
      resolve = done;
    });
  const pending = f.reader.refreshCount(true);
  f.document.visibilityState = 'hidden';
  f.document.emit('visibilitychange');
  resolve(999);
  await pending;
  assert.equal(f.controller.badgeCount, 80);
  f.repository.count = async () => {
    f.calls.counts++;
    return 3;
  };
  f.advance(300001);
  f.document.visibilityState = 'visible';
  f.document.emit('visibilitychange');
  await f.settle();
  assert.equal(f.controller.badgeCount, 3);
  assert.equal(f.calls.pages.length, 0);
  f.reader.dispose();
});

test('failed badge refresh keeps its last count and throttles automatic retries', async () => {
  const f = await fixture();
  f.repository.count = async () => {
    f.calls.counts++;
    throw Error('offline');
  };
  await f.reader.refreshCount(true);
  assert.equal(f.controller.badgeCount, 80);
  for (let i = 0; i < 10; i++) f.reader.visibility();
  await f.settle();
  assert.equal(f.calls.counts, 2);
  assert.equal(f.calls.pages.length, 0);
  f.reader.dispose();
});

test('startup badge reads require correction permission and a visible document', async () => {
  for (const role of ['student_manager', 'student', 'unknown']) {
    const f = await fixture({ role });
    assert.equal(f.calls.counts, 0);
    assert.equal(f.calls.pages.length, 0);
    f.reader.dispose();
  }
  const f = await fixture({ visibility: 'hidden' });
  assert.equal(f.calls.counts, 0);
  f.document.visibilityState = 'visible';
  f.document.emit('visibilitychange');
  await f.settle();
  assert.equal(f.calls.counts, 1);
  assert.equal(f.controller.badgeCount, 80);
  assert.equal(f.calls.pages.length, 0);
  f.reader.dispose();
});
test('Load more preserves failed-page cursor, deduplicates results and does not refresh the badge', async () => {
  const f = await fixture();
  await f.open();
  f.repository.page = async (query) => {
    f.calls.pages.push(query);
    throw Error('offline');
  };
  await f.reader.load();
  assert.equal(f.controller.requests.length, 25);
  assert.equal(f.reader.cursor, 'page-1');
  assert.match(f.field('[data-request-sync]').textContent, /Could not load/);
  f.repository.page = async (query) => {
    f.calls.pages.push(query);
    return { rows: [{ id: 'request-24' }, { id: 'older' }], cursor: 'page-2', more: false };
  };
  await f.reader.load();
  assert.equal(f.calls.pages.at(-1).cursor, 'page-1');
  assert.equal(f.controller.requests.length, 26);
  assert.equal(f.calls.counts, 1);
  assert.equal(f.field('[data-request-more]').hidden, true);
});
test('Student ID server search resets pagination, keeps status and never falls back to all requests for unknown IDs', async () => {
  const f = await fixture();
  await f.open();
  await f.reader.search('2510004-1', 'approved');
  assert.equal(f.calls.ids.length, 1);
  assert.equal(f.calls.pages.at(-1).studentUid, 'student-uid');
  assert.equal(f.calls.pages.at(-1).status, 'approved');
  assert.equal(f.calls.pages.at(-1).cursor, null);
  await f.reader.search('2510004-1', 'all');
  assert.equal(f.calls.ids.length, 1);
  assert.equal(f.calls.pages.at(-1).status, 'all');
  const before = f.calls.pages.length;
  await f.reader.search('unknown', 'all');
  assert.equal(f.calls.pages.length, before);
  assert.equal(f.controller.requests.length, 0);
  assert.match(f.field('[data-request-sync]').textContent, /No student found/);
  await f.reader.search('', 'pending');
  assert.equal(f.calls.pages.at(-1).studentUid, '');
  assert.equal(f.reader.more, true);
});
test('late page and ID responses cannot repaint or change identity after navigation', async () => {
  const f = await fixture();
  await f.open();
  let resolve;
  f.repository.page = () => new Promise((done) => (resolve = done));
  const pending = f.reader.load();
  f.leave();
  resolve({ rows: [{ id: 'stale' }], more: false });
  await pending;
  assert.ok(!f.controller.requests.some((row) => row.id === 'stale'));
  f.repository.page = async () => ({ rows: [], more: false });
  await f.open();
  f.repository.resolveStudentId = () => new Promise((done) => (resolve = done));
  const search = f.reader.search('2510004-1', 'all');
  f.leave();
  resolve('stale-uid');
  await search;
  assert.equal(f.reader.studentUid, '');
});
test('saved decisions reconcile one record, update the global badge and preserve successful saves on read failure', async () => {
  const f = await fixture();
  await f.open();
  await f.reader.decisionSaved('request-0', 'approved', 'Verified');
  assert.equal(f.controller.requests[0].reviewedByName, 'Verified Admin');
  assert.equal(f.calls.decisions.length, 1);
  assert.equal(f.calls.pages.length, 1);
  assert.equal(f.calls.counts, 2);
  f.repository.decision = async () => {
    throw Error('offline');
  };
  f.repository.count = async () => {
    throw Error('offline');
  };
  await f.reader.decisionSaved('request-1', 'declined', 'Not verified');
  assert.equal(f.controller.requests[1].status, 'declined');
  assert.equal(f.controller.badgeCount, 80);
  assert.match(f.field('[data-request-sync]').textContent, /Decision saved/);
});
test('backgrounding, logout, account substitution and forbidden roles stop reads and clear private results', async () => {
  const f = await fixture();
  await f.open();
  const count = f.calls.pages.length;
  f.document.visibilityState = 'hidden';
  f.document.emit('visibilitychange');
  await f.reader.load(true);
  assert.equal(f.calls.pages.length, count);
  f.document.visibilityState = 'visible';
  f.document.emit('visibilitychange');
  await f.settle();
  assert.equal(f.calls.pages.length, count);
  f.window.emit('presence:device-signing-out');
  assert.equal(f.controller.requests.length, 0);
  await f.reader.load(true);
  assert.equal(f.calls.pages.length, count);
  f.window.emit('presence:device-signout-failed');
  await f.settle();
  assert.equal(f.calls.pages.length, count + 1);
  f.changeUser('different');
  assert.equal(f.controller.requests.length, 0);
  await f.reader.load(true);
  assert.equal(f.calls.pages.length, count + 1);
  const denied = await fixture();
  denied.controller.role = 'student_manager';
  await denied.open();
  assert.equal(denied.calls.pages.length, 0);
});

test('query filter changes and local renders do not repeatedly reread the pending badge', async () => {
  const f = await fixture();
  await f.open();
  await f.reader.search('', 'all');
  await f.reader.search('2510004-1', 'approved');
  f.controller.render();
  f.reader.draw();
  assert.equal(f.calls.counts, 1);
  await f.reader.search('2510004-1', 'approved', true);
  assert.equal(f.calls.counts, 2);
  assert.equal(f.calls.ids.length, 2);
});
test('returning after an interrupted ID lookup resolves the selected ID before reading requests', async () => {
  const f = await fixture();
  await f.open();
  const resolvers = [];
  f.repository.resolveStudentId = () => new Promise((resolve) => resolvers.push(resolve));
  const before = f.calls.pages.length;
  const first = f.reader.search('2510004-1', 'all');
  f.leave();
  await f.open();
  assert.equal(resolvers.length, 2);
  assert.equal(f.calls.pages.length, before);
  resolvers[0]('stale-account');
  await first;
  assert.equal(f.reader.studentUid, '');
  resolvers[1]('correct-account');
  await f.settle();
  assert.equal(f.calls.pages.at(-1).studentUid, 'correct-account');
});
test('late pending counts after logout cannot restore another account badge', async () => {
  const f = await fixture();
  await f.open();
  let resolve;
  f.repository.count = () => new Promise((done) => (resolve = done));
  const pending = f.reader.refreshCount(true);
  f.window.emit('presence:device-signing-out');
  assert.equal(f.controller.badgeCount, 0);
  resolve(999);
  await pending;
  assert.equal(f.controller.badgeCount, 0);
  assert.equal(f.controller.requests.length, 0);
});

test('request details read only distinct loaded students/events, reuse cache and omit private/large profile fields', async () => {
  const f = await fixture(),
    details = [];
  f.reader.supportsMetadata = true;
  f.repository.page = async () => ({
    rows: Array.from({ length: 25 }, (_, i) => ({
      id: 'r' + i,
      studentUid: 's' + (i % 2),
      eventId: 'e',
    })),
    cursor: 'cursor',
    more: true,
  });
  f.repository.detail = async (kind, id) => {
    details.push([kind, id]);
    return kind === 'students'
      ? {
          uid: id,
          firstName: 'Name',
          accountId: id,
          photoDataUrl: 'large',
          birthday: 'private',
          active: true,
        }
      : { id, name: 'Event', attendanceRoster: { s0: '2A' } };
  };
  await f.open();
  assert.equal(details.length, 3);
  assert.equal(f.reader.detailValues('students').length, 2);
  assert.equal('photoDataUrl' in f.reader.detailValues('students')[0], false);
  assert.equal('birthday' in f.reader.detailValues('students')[0], false);
  await f.reader.load();
  assert.equal(details.length, 3);
  f.leave();
  await f.open();
  assert.equal(details.length, 3);
  const fresh = await f.reader.reviewDetails(f.controller.requests[0]);
  assert.equal(details.length, 5);
  assert.equal(fresh.student.active, true);
  assert.deepEqual(fresh.event.attendanceRoster, { s0: '2A' });
  f.window.emit('presence:device-signing-out');
  assert.equal(f.reader.metadata.size, 0);
});
test('request metadata stops starting new batches after navigation and discards late data', async () => {
  const f = await fixture(),
    pending = [];
  f.reader.supportsMetadata = true;
  f.repository.page = async () => ({
    rows: Array.from({ length: 25 }, (_, i) => ({
      id: 'r' + i,
      studentUid: 's' + i,
      eventId: 'e' + i,
    })),
    more: false,
  });
  f.repository.detail = (kind, id) =>
    new Promise((resolve) => pending.push(() => resolve({ uid: id, id, firstName: 'Old' })));
  await f.open();
  assert.equal(pending.length, 10);
  f.leave();
  pending.forEach((resolve) => resolve());
  await f.settle();
  assert.equal(pending.length, 10);
  assert.equal(f.reader.metadata.size, 0);
  assert.equal(f.controller.requests.length, 0);
});
test('fresh correction review rejects removed profiles and preserves full event context', async () => {
  const f = await fixture();
  f.reader.supportsMetadata = true;
  f.repository.page = async () => ({ rows: [], more: false });
  f.repository.detail = async (kind, id) =>
    kind === 'students' ? { uid: id, active: false } : { id, attendanceRoster: { s: '2A' } };
  await f.open();
  await assert.rejects(f.reader.reviewDetails({ studentUid: 's', eventId: 'e' }), /unavailable/);
});

test('fresh already-loaded request details avoid new reads but explicit Refresh revalidates them', async () => {
  const f = await fixture(),
    reads = [];
  f.reader.supportsMetadata = true;
  f.repository.page = async () => ({
    rows: [{ id: 'r', studentUid: 's', eventId: 'e' }],
    more: false,
  });
  f.controller.getCachedDetail = (kind, id) => ({
    at: 100000,
    value: kind === 'students' ? { uid: id, firstName: 'Cached' } : { id, name: 'Cached event' },
  });
  f.repository.detail = async (kind, id) => {
    reads.push([kind, id]);
    return kind === 'students'
      ? { uid: id, firstName: 'Fresh', active: true }
      : { id, name: 'Fresh event' };
  };
  await f.open();
  assert.equal(reads.length, 0);
  assert.equal(f.reader.detailValues('students')[0].firstName, 'Cached');
  await f.reader.search('', 'pending', true);
  assert.equal(reads.length, 2);
  assert.equal(f.reader.detailValues('students')[0].firstName, 'Fresh');
});
