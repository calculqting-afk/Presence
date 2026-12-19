const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');

async function fixture() {
  const badge = { hidden: true },
    button = {
      setAttribute(key, value) {
        this[key] = value;
      },
    };
  const list = { addEventListener() {}, innerHTML: '' },
    count = {};
  const nodes = {
    '#accountApprovalNavCount': badge,
    '[data-view="account-approvals"]': button,
    '#accountApprovalList': list,
    '#accountApprovalCount': count,
  };
  let next,
    error,
    reads = 0,
    stopped = 0,
    reference;
  const sdk = {
    getCountFromServer: async () => ({ data: () => ({ count: 0 }) }),
    collection: (db, name) => name,
    doc() {},
    query: (...args) => args,
    where: (...args) => args,
    serverTimestamp() {},
    updateDoc() {},
    writeBatch() {},
    onSnapshot(ref, success, failed) {
      reads++;
      reference = ref;
      next = success;
      error = failed;
      return () => stopped++;
    },
  };
  const context = vm.createContext({});
  const controller = new vm.SourceTextModule(
    fs.readFileSync(
      path.join(root, 'assets/js/controllers/admin/AccountApprovalController.js'),
      'utf8'
    ),
    { context }
  );
  await controller.link((specifier) => {
    if (specifier.endsWith('/ButtonProgress.js'))
      return new vm.SourceTextModule(
        fs.readFileSync(path.join(root, 'assets/js/controllers/ui/ButtonProgress.js'), 'utf8'),
        { context }
      );
    if (specifier.endsWith('/AdminNavigationBadges.js'))
      return new vm.SourceTextModule(
        fs.readFileSync(
          path.join(root, 'assets/js/controllers/dashboard/AdminNavigationBadges.js'),
          'utf8'
        ),
        { context }
      );
    if (specifier.endsWith('/PendingRequestsWatch.js'))
      return new vm.SourceTextModule(
        fs.readFileSync(
          path.join(root, 'assets/js/controllers/admin/PendingRequestsWatch.js'),
          'utf8'
        ),
        { context }
      );
    if (/\/(GenderPolicy|StudentPersonalInfo)\.js$/.test(specifier))
      return new vm.SourceTextModule(
        fs.readFileSync(
          path.join(root, 'assets/js/core/students', path.basename(specifier)),
          'utf8'
        ),
        { context }
      );
    const exports = specifier.startsWith('https:')
      ? sdk
      : { CoursePolicy: { profile: (value) => value } };
    return new vm.SyntheticModule(
      Object.keys(exports),
      function () {
        for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
      },
      { context }
    );
  });
  await controller.evaluate();
  const instance = new controller.namespace.AccountApprovalController({
    document: {
      querySelector: (key) => nodes[key] || null,
      createElement: () => ({
        textContent: '',
        get innerHTML() {
          return this.textContent
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;');
        },
      }),
    },
    canApprove: () => false,
  });
  return {
    instance,
    badge,
    button,
    list,
    count,
    get reads() {
      return reads;
    },
    get stopped() {
      return stopped;
    },
    get reference() {
      return reference;
    },
    snapshot: (requests) => next({ docs: requests.map((data, id) => ({ id, data: () => data })) }),
    fail: () => error(),
  };
}

test('one pending-only live listener updates navigation while approvals are open', async () => {
  const f = await fixture();
  f.instance.initialize();
  f.instance.initialize();
  assert.equal(f.reads, 1);
  assert.equal(
    JSON.stringify(f.reference),
    JSON.stringify(['registrationRequests', ['status', '==', 'pending']])
  );
  f.snapshot([]);
  assert.equal(f.badge.hidden, true);
  f.snapshot([{ status: 'pending', requestedAt: { seconds: 1 } }]);
  assert.equal(f.badge.hidden, false);
  assert.equal(f.badge.textContent, '1');
  assert.equal(f.button['aria-label'], 'Account Approvals, 1 pending registration');
  assert.equal(f.count.textContent, '1 pending');
  // A server update removes reviewed requests from this pending-only query.
  f.snapshot([]);
  assert.equal(f.badge.hidden, true);
  assert.equal(f.button['aria-label'], 'Account Approvals');
});

test('compact approval details preserve registration values and decision permissions without more reads', async () => {
  const f = await fixture();
  f.instance.initialize();
  f.snapshot([
    {
      status: 'pending',
      firstName: '<Sample>',
      lastName: 'Student',
      accountId: 'DEMO-001',
      course: 'BS Info Tech',
      section: '2A',
      birthday: '2007-06-12',
      gender: 'Male',
    },
  ]);
  assert.match(f.list.innerHTML, /&lt;Sample&gt;/);
  assert.match(f.list.innerHTML, /DEMO-001/);
  assert.match(f.list.innerHTML, /BS Info Tech/);
  assert.match(f.list.innerHTML, /2007-06-12/);
  assert.match(f.list.innerHTML, /View only/);
  assert.doesNotMatch(f.list.innerHTML, /data-registration-decision/);
  f.instance.canApprove = () => true;
  f.instance.render();
  assert.match(f.list.innerHTML, /data-registration-decision="approve"/);
  assert.match(f.list.innerHTML, /data-registration-decision="decline"/);
  assert.equal(f.reads, 1);
});

test('badge caps display, sorts pending requests, clears stale counts on errors and ignores disposed callbacks', async () => {
  const f = await fixture();
  f.instance.initialize();
  f.snapshot(
    Array.from({ length: 105 }, (_, index) => ({
      status: 'pending',
      requestedAt: { seconds: index },
    }))
  );
  assert.equal(f.badge.textContent, '99+');
  assert.equal(f.badge.title, '105 pending registrations');
  assert.equal(f.instance.requests[0].requestedAt.seconds, 104);
  f.fail();
  assert.equal(f.badge.hidden, true);
  assert.equal(f.count.textContent, 'Unavailable');
  f.instance.dispose();
  assert.equal(f.stopped, 1);
  f.snapshot([{ status: 'pending' }]);
  assert.equal(f.badge.hidden, true);
});

test('badge is present in navigation and its controller starts behind the existing permission guard', () => {
  const html = fs.readFileSync(path.join(root, 'pages/admin-dashboard.html'), 'utf8');
  const source = fs.readFileSync(path.join(root, 'assets/js/admin/AdminDashboard.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'assets/css/dashboard.css'), 'utf8');
  assert.match(html, /data-view="account-approvals"[^\n]+id="accountApprovalNavCount"[^\n]+hidden/);
  assert.match(
    source,
    /this.startSubscriptions\(\);\s*\/\/[^\n]+\n\s*void this.loadAccountApprovals\(\)/
  );
  assert.match(
    source,
    /if \(!dashboard.can\('viewAccountApprovals'\) \|\| dashboard.accountApprovalController\) return;/
  );
  assert.match(css, /\.account-approval-nav-count\[hidden\] \{ display: none; \}/);
});

test('closed request pages use aggregate counts, visibility stops detail reads, and returning opens one listener', async () => {
  let now = 0,
    counts = 0,
    opened = 0,
    closed = 0,
    timer;
  const events = new Map(),
    labels = [],
    context = vm.createContext({});
  const sdk = new vm.SyntheticModule(
    ['getCountFromServer'],
    function () {
      this.setExport('getCountFromServer', async () => {
        counts++;
        return { data: () => ({ count: 3 }) };
      });
    },
    { context }
  );
  const module = new vm.SourceTextModule(
    fs.readFileSync(path.join(root, 'assets/js/controllers/admin/PendingRequestsWatch.js'), 'utf8'),
    { context }
  );
  await module.link(() => sdk);
  await module.evaluate();
  const window = {
    addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener: (name) => events.delete(name),
    setInterval: (fn) => {
      timer = fn;
      return 1;
    },
    clearInterval() {},
  };
  const document = {
    visibilityState: 'visible',
    addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener: (name) => events.delete(name),
  };
  const watch = new module.namespace.PendingRequestsWatch({
    window,
    document,
    view: 'account-approvals',
    currentView: () => 'dashboard',
    reference: {},
    count: (value) => labels.push(value),
    open: () => opened++,
    close: () => closed++,
    now: () => now,
  });
  watch.initialize();
  await new Promise((done) => setImmediate(done));
  assert.equal(counts, 1);
  assert.equal(opened, 0);
  assert.deepEqual(labels, [3]);
  timer();
  await Promise.resolve();
  assert.equal(counts, 1);
  now = 300000;
  timer();
  await new Promise((done) => setImmediate(done));
  assert.equal(counts, 2);
  events.get('presence:viewchange')({ detail: { viewName: 'account-approvals' } });
  assert.equal(opened, 1);
  document.visibilityState = 'hidden';
  events.get('visibilitychange')();
  assert.equal(closed, 2);
  timer();
  await Promise.resolve();
  assert.equal(counts, 2);
  document.visibilityState = 'visible';
  events.get('visibilitychange')();
  assert.equal(opened, 2);
  watch.dispose();
  assert.equal(events.size, 0);
  assert.equal(closed, 3);
});

test('approval identifiers and applicant text cannot break out into HTML', async () => {
  const f = await fixture();
  f.instance.initialize();
  f.instance.canApprove = () => true;
  f.instance.requests = [
    {
      id: 'x"><img src=x onerror=alert(1)>',
      firstName: '<script>bad</script>',
      lastName: '" onclick=bad',
      accountId: 'test',
      course: 'BSA',
      section: '1A',
      birthday: '2005-01-01',
    },
  ];
  f.instance.render();
  assert.ok(!f.list.innerHTML.includes('<img'));
  assert.ok(!f.list.innerHTML.includes('<script>'));
  assert.ok(f.list.innerHTML.includes('data-request-id="x&quot;&gt;&lt;img'));
});
