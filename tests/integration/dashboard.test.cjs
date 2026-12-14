const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
test('admin recency uses signed authentication time, rejects future/missing values and leaves a write margin', async () => {
  const { hasRecentAdminLogin, AdminRecentLogin } = await isolatedModule(
    'assets/js/controllers/admin/AdminRecentLogin.js'
  );
  const now = 1000000;
  for (const claims of [
    {},
    { auth_time: '999' },
    { auth_time: 1001 },
    { auth_time: 760 },
    { auth_time: 0 },
  ])
    assert.equal(hasRecentAdminLogin(claims, now), false);
  assert.equal(hasRecentAdminLogin({ auth_time: 761 }, now), true);
  let prompts = 0,
    refreshes = 0;
  const user = {
    uid: 'admin',
    email: 'admin@example.test',
    getIdTokenResult: async (force) => {
      assert.equal(force, true);
      refreshes++;
      return { claims: { auth_time: 999 } };
    },
  };
  const gate = new AdminRecentLogin({ getUser: () => user, document: {}, now: () => now });
  gate.confirm = async () => {
    prompts++;
  };
  await gate.require();
  assert.equal(prompts, 0);
  assert.equal(refreshes, 1);
  user.getIdTokenResult = async () => ({ claims: { auth_time: 700, iat: 1000 } });
  gate.confirm = async () => {
    prompts++;
    throw Error('cancelled');
  };
  await assert.rejects(gate.require(), /cancelled/);
  assert.equal(prompts, 1);
  assert.equal(gate.pending, false);
});

test('revocation cannot write when recent-login confirmation fails or is missing', async () => {
  const { AttendanceRevocationController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceRevocationController.js'
  );
  let writes = 0;
  const options = {
    role: 'attendance_admin',
    transaction: async () => {
      writes++;
    },
  };
  const record = { id: 's_e', studentUid: 's', eventId: 'e' };
  await assert.rejects(
    new AttendanceRevocationController(options).revoke(record, 'Verified wrong record', 'REVOKE'),
    /Sign in again/
  );
  await assert.rejects(
    new AttendanceRevocationController({
      ...options,
      requireRecentLogin: async () => {
        throw Error('cancelled');
      },
    }).revoke(record, 'Verified wrong record', 'REVOKE'),
    /cancelled/
  );
  assert.equal(writes, 0);
});

test('admin password confirmation pauses listeners and validates the renewed user rather than the old password token', async () => {
  const browser = fakeBrowser(),
    events = [];
  browser.window.Event = class {
    constructor(type) {
      this.type = type;
    }
  };
  browser.window.dispatchEvent = (e) => events.push(e.type);
  browser.document.body.hasAttribute = (name) => name === 'data-device-session-enabled';
  const { ScopedSubscriptions } =
    await import('../../assets/js/core/shared/ScopedSubscriptions.js');
  let staleError,
    errors = 0,
    oldReads = 0,
    newReads = 0;
  const subscriptions = new ScopedSubscriptions({ onError: () => errors++ });
  subscriptions.register('test', ['*'], (guard, error) => {
    staleError = error;
    return () => {};
  });
  subscriptions.setView('modify-students');
  const priorError = staleError;
  const old = {
    uid: 'admin',
    email: 'admin@example.test',
    getIdTokenResult: async () => {
      oldReads++;
      return { claims: { auth_time: 700 } };
    },
  };
  const renewed = {
    uid: 'admin',
    email: old.email,
    getIdTokenResult: async () => {
      newReads++;
      return {
        claims: {
          firebase: { sign_in_provider: 'custom' },
          presenceAuthTime: 999,
          presenceSession: 'renewed',
        },
      };
    },
  };
  let user = old;
  const { AdminRecentLogin } = await isolatedModule(
    'assets/js/controllers/admin/AdminRecentLogin.js',
    {},
    browser
  );
  const gate = new AdminRecentLogin({
    ...browser,
    getUser: () => user,
    getSubscriptions: () => subscriptions,
    now: () => 1000000,
    reauthenticate: async () => {
      assert.equal(subscriptions.paused, true);
      priorError(Error('temporary missing session'));
    },
    rebind: async () => {
      assert.equal(subscriptions.paused, true);
      user = renewed;
      return renewed;
    },
  });
  const waiting = gate.require();
  await new Promise((done) => setImmediate(done));
  browser.document.querySelector('input').value = 'password';
  await browser.document.querySelector('form').emit('submit', { preventDefault() {} });
  await waiting;
  assert.equal(oldReads, 1);
  assert.equal(newReads, 1);
  assert.equal(errors, 0);
  assert.equal(subscriptions.paused, false);
  assert.deepEqual(events, ['presence:password-session-start', 'presence:password-session-ready']);
  staleError(Error('real denial'));
  assert.equal(errors, 1, 'genuine errors remain visible after restoration');
  subscriptions.stop();
});

test('admin recency restores listeners after a wrong password but leaves an uncertain rebind paused', async () => {
  for (const stage of ['password', 'rebind']) {
    const browser = fakeBrowser();
    browser.window.Event = class {
      constructor(type) {
        this.type = type;
      }
    };
    browser.window.dispatchEvent = () => {};
    browser.document.body.hasAttribute = () => true;
    const subscriptions = {
      paused: false,
      pause() {
        this.paused = true;
      },
      resume() {
        this.paused = false;
      },
    };
    const user = {
      uid: 'admin',
      email: 'admin@example.test',
      getIdTokenResult: async () => ({ claims: { auth_time: 999 } }),
    };
    const { AdminRecentLogin } = await isolatedModule(
      'assets/js/controllers/admin/AdminRecentLogin.js',
      {},
      browser
    );
    const gate = new AdminRecentLogin({
      ...browser,
      getUser: () => user,
      getSubscriptions: () => subscriptions,
      now: () => 1000000,
      reauthenticate: async () => {
        if (stage === 'password') throw Error('wrong password');
      },
      rebind: async () => {
        throw Error('renewal failed');
      },
    });
    const waiting = gate.confirm(user);
    browser.document.querySelector('input').value = 'password';
    await browser.document.querySelector('form').emit('submit', { preventDefault() {} });
    assert.equal(subscriptions.paused, stage === 'rebind');
    assert.equal(browser.document.querySelector('input').value, '');
    const cancelled = assert.rejects(waiting, /cancelled/);
    await browser.document.querySelector('[data-cancel]').emit('click');
    await cancelled;
  }
});
test('student action presentation omits forbidden controls for every role and profile layout', async () => {
  const { StudentActionsPresenter } = await isolatedModule(
    'assets/js/controllers/students/StudentActionsPresenter.js'
  );
  const { hasPermission } = await isolatedModule('assets/js/core/security/permissions.js');
  for (const role of [
    'super_admin',
    'head_admin',
    'attendance_admin',
    'student_manager',
    'unknown',
  ]) {
    const presenter = new StudentActionsPresenter({
      can: (action) => hasPermission(role, action),
      escapeHtml: (value) => String(value).replaceAll('"', '&quot;'),
    });
    for (const profile of [false, true]) {
      const html = presenter.render({ uid: 'student"1', hasFaceRegistration: true, profile });
      assert.equal(
        html.includes('data-password-student'),
        hasPermission(role, 'changePasswords'),
        role
      );
      assert.equal(
        html.includes('data-correct-student-id'),
        hasPermission(role, 'correctStudentId'),
        role
      );
      assert.equal(
        html.includes('data-delete-student'),
        hasPermission(role, 'deleteStudents'),
        role
      );
      assert.equal(html.includes('data-reset-face'), hasPermission(role, 'resetFace'), role);
      assert.equal(
        html.includes(profile ? 'data-edit-student' : 'data-view-student'),
        hasPermission(role, profile ? 'editStudents' : 'viewStudents'),
        role
      );
      if (html) assert.ok(html.includes('student&quot;1'));
      assert.equal(
        html.includes('admin-student-account-actions'),
        !profile && hasPermission(role, 'resetFace'),
        'Secondary actions stay grouped only for permitted directory actions'
      );
      assert.equal(
        presenter
          .render({ uid: 'student', hasFaceRegistration: false, profile })
          .includes('data-reset-face'),
        profile && hasPermission(role, 'resetFace')
      );
    }
  }
  const admin = fs.readFileSync(path.join(root, 'assets/js/admin/AdminDashboard.js'), 'utf8');
  assert.equal((admin.match(/studentActions.render\(/g) || []).length, 2);
  assert.match(
    fs.readFileSync(
      path.join(root, 'assets/js/controllers/dashboard/DashboardNavigationController.js'),
      'utf8'
    ),
    /Manage student details and face registration/
  );
});

test('mobile profile role control uses the permitted role list and existing confirmation flow', async () => {
  const browser = fakeBrowser(),
    roles = {
      student: 'Student',
      head_admin: 'Head admin',
      attendance_admin: 'Attendance admin',
      student_manager: 'Student manager',
    };
  const shared = birthdayOnboardingShared({ ASSIGNABLE_ROLE_LABELS: roles, escapeHtml: String });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  const student = { uid: 'student', accountId: '123', role: 'student' },
    opened = [];
  const state = {
    can: () => true,
    students: [student],
    pendingRoleWrites: new Map(),
    adminStudentDetail: browser.document.querySelector('#detail'),
    openRoleChangeModal: (...args) => opened.push(args),
  };
  state.handleStudentTableBodyChange = (event) =>
    AdminDashboard.prototype.handleStudentTableBodyChange.call(state, event);
  const html = AdminDashboard.prototype.profileRoleControl.call(state, student);
  assert.match(html, /for="profileStudentRole"/);
  assert.match(html, /type="button" data-change-profile-role>Change role/);
  assert.match(html, /<option value="student" selected>/);
  for (const role of Object.keys(roles)) assert.ok(html.includes(`value="${role}"`));
  assert.doesNotMatch(html, /super_admin/);
  const selector = state.adminStudentDetail.querySelector('#profileStudentRole');
  Object.assign(selector, {
    dataset: { roleSelect: 'student' },
    value: 'attendance_admin',
    closest: () => selector,
  });
  AdminDashboard.prototype.handleAdminStudentDetailClick.call(state, {
    target: { closest: (name) => (name === '[data-change-profile-role]' ? {} : null) },
  });
  assert.equal(opened.length, 1);
  assert.equal(opened[0][0], student);
  assert.equal(opened[0][1], 'attendance_admin');
  assert.equal(opened[0][2], selector);
  selector.value = 'student';
  await state.handleStudentTableBodyChange({ target: selector });
  assert.equal(opened.length, 1);
  state.can = () => false;
  assert.equal(AdminDashboard.prototype.profileRoleControl.call(state, student), '');
  selector.value = 'head_admin';
  await state.handleStudentTableBodyChange({ target: selector });
  assert.equal(opened.length, 1);
});

test('activity history normalizes legacy reset entries and searches actor, student IDs, event and action', async () => {
  const { normalizeActivity, filterActivity } = await isolatedModule(
    'assets/js/controllers/admin/ActivityHistoryController.js'
  );
  const reset = normalizeActivity(
    {
      action: 'student-password-reset',
      actorUid: 'head',
      studentUid: 'a',
      studentId: '2510004-1',
      studentName: 'Alex Student',
      createdAt: { toMillis: () => 123 },
    },
    'reset',
    'auditLogs'
  );
  const corrected = normalizeActivity(
    {
      action: 'student-id-corrected',
      actorUid: 'head',
      studentUid: 'a',
      studentId: 'old-id',
      before: { accountId: 'old-id' },
      after: { accountId: 'new-id' },
      createdAt: { toMillis: () => 124 },
    },
    'id',
    'auditLogs'
  );
  const event = normalizeActivity(
    {
      action: 'event-updated',
      actorUid: 'head',
      eventName: 'Intramurals',
      createdAt: { toMillis: () => 125 },
    },
    'event',
    'activityLogs'
  );
  const rows = [reset, corrected, event],
    names = new Map([['head', 'Test Reviewer']]);
  assert.equal(reset.subjectUid, 'a');
  assert.equal(reset.createdAt, 123);
  assert.equal(filterActivity(rows, { admin: 'reviewer' }, names).length, 3);
  assert.equal(filterActivity(rows, { subject: '2510004-1' }).length, 1);
  assert.equal(filterActivity(rows, { subject: 'new-id' }).length, 1);
  assert.equal(filterActivity(rows, { subject: 'intramurals', action: 'event-updated' }).length, 1);
  assert.equal(filterActivity(rows, { action: 'role-changed' }).length, 0);
});

test('activity changes use readable labels, explicit removal and no unchanged empty fields', async () => {
  const { activityChanges } = await isolatedModule(
    'assets/js/controllers/admin/ActivityHistoryController.js'
  );
  const rows = activityChanges({
    action: 'attendance-revoked',
    before: {
      checkedInAt: { toMillis: () => Date.parse('2026-11-09T11:01:45Z') },
      checkedOutAt: null,
      arrivalStatus: 'present',
      status: 'checked-in',
    },
    after: null,
  });
  assert.deepEqual(
    Array.from(rows, (row) => row.label),
    ['Check-in time', 'Arrival', 'Attendance status']
  );
  assert.ok(rows.every((row) => row.after === 'Removed'));
  assert.match(rows[0].before, /7:01:45 PM/);
  assert.equal(rows[1].before, 'On time');
  assert.equal(rows[2].before, 'Checked in');
});

test('activity changes format school roles and schedule times while omitting private and unchanged fields', async () => {
  const { activityChanges } = await isolatedModule(
    'assets/js/controllers/admin/ActivityHistoryController.js'
  );
  const role = activityChanges({
    action: 'role-changed',
    before: { role: 'student', password: 'old-secret' },
    after: { role: 'attendance_admin', password: 'new-secret' },
  });
  assert.equal(role.length, 1);
  assert.equal(role[0].after, 'Attendance Admin');
  const event = activityChanges({
    action: 'event-updated',
    before: { name: 'Same', timeIn: '07:00', timeOut: '13:00' },
    after: { name: 'Same', timeIn: '07:30', timeOut: '13:00', passwordHash: 'secret' },
  });
  assert.equal(event.length, 1);
  assert.equal(event[0].label, 'Check-in opens');
  assert.equal(event[0].before, '7:00 AM');
  assert.equal(event[0].after, '7:30 AM');
  assert.doesNotMatch(JSON.stringify([role, event]), /secret|password/);
});

test('activity snapshots whitelist changed fields and never retain arbitrary password data', async () => {
  const { activitySnapshot } = await isolatedModule(
    'assets/js/controllers/admin/ActivityRecordPolicy.js'
  );
  assert.equal(activitySnapshot('event', null), null);
  for (const kind of ['event', 'role', 'attendance']) {
    const snapshot = activitySnapshot(kind, {
      password: 'secret',
      temporaryPassword: 'secret',
      passwordHash: 'secret',
      role: 'student',
      name: 'Event',
    });
    assert.ok(!JSON.stringify(snapshot).includes('secret'));
  }
  const { hasPermission } = await isolatedModule('assets/js/core/security/permissions.js');
  assert.equal(hasPermission('head_admin', 'correctStudentId'), true);
  assert.equal(hasPermission('super_admin', 'viewActivityHistory'), true);
  for (const role of ['head_admin', 'attendance_admin', 'student_manager', 'student'])
    assert.equal(hasPermission(role, 'viewActivityHistory'), false);
});

test('arrival recalculation uses the inclusive cutoff and protects manual, absent and missing check-ins', async () => {
  const { recalculatedArrival } = await isolatedModule(
    'assets/js/controllers/attendance/ArrivalRecalculationController.js'
  );
  const cutoff = new Date('2026-10-28T15:10:00+08:00'),
    record = { checkedInAt: new Date('2026-10-28T15:05:00+08:00'), arrivalStatus: 'late' };
  assert.equal(recalculatedArrival(record, cutoff), 'present');
  assert.equal(recalculatedArrival({ ...record, checkedInAt: cutoff }, cutoff), 'present');
  assert.equal(
    recalculatedArrival({ ...record, checkedInAt: new Date(+cutoff + 1) }, cutoff),
    'late'
  );
  for (const patch of [
    { recordSource: 'admin-corrected' },
    { correctionId: 'audit' },
    { correctedBy: 'head' },
    { checkedInAt: null },
    { arrivalStatus: 'absent' },
  ])
    assert.equal(recalculatedArrival({ ...record, ...patch }, cutoff), null);
});

test('recalculation preview writes nothing, isolates sessions and cancel returns no plan', async () => {
  const { ArrivalRecalculationController } = await isolatedModule(
    'assets/js/controllers/attendance/ArrivalRecalculationController.js'
  );
  const cutoff = new Date('2026-10-28T15:10:00+08:00'),
    time = new Date('2026-10-28T15:05:00+08:00');
  let dialog,
    accept = false,
    loads = 0;
  const controller = new ArrivalRecalculationController({
    db: {},
    getRole: () => 'head_admin',
    getStudents: () => [{ uid: 'a', accountId: '123', firstName: 'Alex', lastName: 'Test' }],
    confirmation: {
      open: async (_enabled, options) => {
        dialog = options;
        return accept;
      },
    },
    load: async () => {
      loads++;
      return {
        docs: [
          {
            id: 'a_event',
            data: () => ({
              studentUid: 'a',
              studentId: '123',
              checkedInAt: time,
              arrivalStatus: 'late',
            }),
          },
          {
            id: 'b_event',
            data: () => ({
              studentUid: 'b',
              checkedInAt: time,
              arrivalStatus: 'late',
              recordSource: 'admin-corrected',
            }),
          },
        ],
      };
    },
  });
  const sessions = [{ id: 'event', event: { name: 'Afternoon', checkInClosesAt: cutoff } }];
  assert.equal(await controller.preview(sessions), null);
  assert.match(dialog.message, /1 Late → Present/);
  assert.match(dialog.message, /1 manually corrected/);
  assert.match(dialog.items[0], /Alex Test/);
  accept = true;
  const plans = await controller.preview(sessions);
  assert.equal(plans.length, 1);
  assert.equal(plans[0].id, 'event');
  assert.equal(plans[0].changes.length, 1);
  assert.equal(loads, 2);
});

test('arrival transactions preserve current checkout and location, skip intervening corrections, retry safely and audit atomically', async () => {
  let sequence = 0;
  const writes = [];
  const shared = {
    doc: (...args) => {
      if (args.length === 1) return { id: 'op' + ++sequence };
      return { id: args.at(-1), path: args.slice(1).join('/') };
    },
    collection: () => ({}),
    serverTimestamp: () => 'server-time',
  };
  const { ArrivalRecalculationController } = await isolatedModule(
    'assets/js/controllers/attendance/ArrivalRecalculationController.js',
    shared
  );
  const time = new Date('2026-10-28T15:05:00+08:00'),
    cutoff = new Date('2026-10-28T15:10:00+08:00'),
    checkout = new Date('2026-10-28T16:05:00+08:00');
  let current = {
    studentUid: 'a',
    studentId: '123',
    eventId: 'event',
    checkedInAt: time,
    checkedOutAt: checkout,
    status: 'completed',
    arrivalStatus: 'late',
    checkInLocation: { latitude: 1 },
    checkOutLocation: { latitude: 2 },
  };
  const controller = new ArrivalRecalculationController({
    db: {},
    getRole: () => 'head_admin',
    getUser: () => ({ uid: 'head' }),
    getStudents: () => [],
    transaction: async (_db, fn) => {
      const pending = [];
      const saved = await fn({
        get: async (ref) => ({
          exists: () => true,
          data: () =>
            ref.path.endsWith('events/event')
              ? { name: 'Event', checkInClosesAt: cutoff }
              : current,
        }),
        update: (ref, data) => pending.push({ ref, data, patch: true }),
        set: (ref, data) => pending.push({ ref, data }),
      });
      for (const w of pending) {
        writes.push(w);
        if (w.patch) current = { ...current, ...w.data };
      }
      return saved;
    },
  });
  const plans = [
    {
      id: 'event',
      cutoff: +cutoff,
      changes: [
        {
          id: 'a_event',
          studentUid: 'a',
          studentId: '123',
          before: 'late',
          after: 'present',
          checkedInAt: +time,
        },
      ],
    },
  ];
  const first = await controller.apply(plans, 'Extended the check-in cutoff');
  assert.equal(first.updated, 1);
  assert.equal(writes.length, 2);
  assert.equal(current.checkedInAt, time);
  assert.equal(current.checkedOutAt, checkout);
  assert.equal(current.status, 'completed');
  assert.equal(current.checkOutLocation.latitude, 2);
  assert.equal('checkedInAt' in writes[0].data, false);
  assert.equal(writes[1].data.action, 'arrival-recalculated');
  assert.equal(writes[1].data.before.arrivalStatus, 'late');
  assert.equal(writes[1].data.after.arrivalStatus, 'present');
  assert.equal((await controller.apply(plans, 'Extended the check-in cutoff')).skipped, 1);
  assert.equal(writes.length, 2);
  current = { ...current, arrivalStatus: 'late', recordSource: 'admin-corrected' };
  assert.equal((await controller.apply(plans, 'Extended the check-in cutoff')).skipped, 1);
  assert.equal(writes.length, 2);
  controller.transaction = async () => {
    throw Error('Connection lost');
  };
  assert.equal((await controller.apply(plans, 'Extended the check-in cutoff')).failed, 1);
  controller.getRole = () => 'student_manager';
  await assert.rejects(controller.apply(plans, 'Extended the check-in cutoff'), /cannot perform/);
});

test('authentication progress blocks duplicates, restores failures and remains locked for redirect', async () => {
  const { AuthActionController } = await isolatedModule(
    'assets/js/controllers/accounts/AuthActionController.js',
    {},
    { document: undefined }
  );
  const controller = new AuthActionController();
  const button = { innerHTML: 'Continue', disabled: false };
  const sidebar = { innerHTML: 'Logout', disabled: false };
  let resolveAction;
  let calls = 0;
  const pending = controller.run({
    buttons: [button, sidebar],
    label: 'Logging out…',
    successLabel: 'Logged out',
    action: () => {
      calls++;
      return new Promise((resolve) => {
        resolveAction = resolve;
      });
    },
  });
  assert.match(button.innerHTML, /attendance-button-spinner/);
  assert.match(sidebar.innerHTML, /Logging out/);
  assert.equal(button.disabled, true);
  assert.equal(
    await controller.run({
      buttons: [button],
      action: () => {
        calls++;
      },
    }),
    false
  );
  assert.equal(calls, 1);
  resolveAction(false);
  assert.equal(await pending, false);
  assert.equal(controller.busy, false);
  assert.equal(button.innerHTML, 'Continue');
  assert.equal(sidebar.innerHTML, 'Logout');
  assert.equal(sidebar.disabled, false);
  await assert.rejects(
    controller.run({
      buttons: [button],
      label: 'Signing in…',
      action: async () => {
        throw new Error('offline');
      },
    }),
    /offline/
  );
  assert.equal(button.disabled, false);
  assert.equal(controller.busy, false);
  assert.equal(
    await controller.run({
      buttons: [button],
      label: 'Signing in…',
      successLabel: 'Signed in',
      action: async () => {},
    }),
    true
  );
  assert.match(button.innerHTML, /Signed in/);
  assert.equal(button.disabled, true);
  assert.equal(controller.busy, true);
  controller.dispose();
  controller.dispose();
});

test('login and both dashboard pages load shared authentication progress styles', () => {
  for (const filename of [
    'index.html',
    'pages/admin-dashboard.html',
    'pages/student-dashboard.html',
  ]) {
    assert.match(
      fs.readFileSync(path.join(root, filename), 'utf8'),
      /button-loading.css\?v=20261010-auth-progress/
    );
  }
  const css = fs.readFileSync(path.join(root, 'assets/css/button-loading.css'), 'utf8');
  assert.match(css, /prefers-reduced-motion/);
  assert.match(
    fs.readFileSync(path.join(root, 'assets/js/controllers/accounts/LoginController.js'), 'utf8'),
    /loginAction.run/
  );
  assert.match(
    fs.readFileSync(
      path.join(root, 'assets/js/controllers/dashboard/DashboardNavigationController.js'),
      'utf8'
    ),
    /logoutAction.run/
  );
});

test('button loading state restores labels and accessibility and survives replacement buttons', async () => {
  const browser = fakeBrowser();
  const { ButtonLoadingController } = await isolatedModule(
    'assets/js/controllers/ui/ButtonLoadingController.js',
    {},
    browser
  );
  const controller = new ButtonLoadingController();
  const button = browser.document.querySelector('#loadingTest');
  const attributes = new Map();
  button.setAttribute = (key, value) => attributes.set(key, value);
  button.getAttribute = (key) => attributes.get(key) ?? null;
  button.removeAttribute = (key) => attributes.delete(key);
  button.innerHTML = 'Check in';
  button.disabled = false;
  assert.equal(controller.start('in:event', button, 'Checking in…'), true);
  assert.equal(controller.start('in:event', button, 'Duplicate'), false);
  assert.equal(button.disabled, true);
  assert.equal(attributes.get('aria-busy'), 'true');
  controller.update('in:event', 'Verifying location…');
  assert.match(button.innerHTML, /Verifying location/);
  const replacement = browser.document.querySelector('#replacement');
  replacement.innerHTML = 'Check in';
  replacement.disabled = false;
  controller.attach('in:event', replacement);
  assert.match(replacement.innerHTML, /Verifying location/);
  assert.equal(replacement.disabled, true);
  controller.reset('in:event');
  assert.equal(button.innerHTML, 'Check in');
  assert.equal(replacement.innerHTML, 'Check in');
  assert.equal(button.disabled, false);
  assert.equal(replacement.disabled, false);
  assert.equal(attributes.has('aria-busy'), false);
  controller.start('out:event', button, 'Checking out…');
  controller.finish('out:event', 'Checked out');
  controller.reset('out:event');
  assert.match(button.innerHTML, /Checked out/);
  assert.ok(!button.innerHTML.includes('attendance-button-spinner'));
  assert.equal(attributes.get('aria-busy'), 'false');
  assert.equal(button.disabled, true);
  controller.dispose();
  controller.dispose();
});

test('check-in displays real pending progress and restores the button after face verification fails', async () => {
  let rejectRead;
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({
      getDocFromServer: () =>
        new Promise((_, reject) => {
          rejectRead = reject;
        }),
    }),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({
    getState: () => ({ events: [{ id: 'event' }], attendance: [] }),
    showError() {},
  });
  const button = { dataset: { attendEvent: 'event' }, innerHTML: 'Check in', disabled: false };
  const pending = controller.handleEventClick({
    target: { closest: (selector) => (selector === '[data-attend-event]' ? button : null) },
  });
  assert.equal(button.disabled, true);
  assert.match(button.innerHTML, /Checking in/);
  rejectRead(new Error('Offline'));
  await pending;
  assert.equal(button.disabled, false);
  assert.equal(button.innerHTML, 'Check in');
  assert.equal(controller.loading.operations.size, 0);
  controller.dispose();
});
test('event schedules label the check-in and checkout openings and cutoffs', async () => {
  const { EventSchedulePresenter } = await isolatedModule(
    'assets/js/controllers/events/EventSchedulePresenter.js'
  );
  const escapeHtml = (value) => String(value).replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const presenter = new EventSchedulePresenter({
    formatTime: (value) => value,
    escapeHtml,
    addMinutes: () => '16:30',
  });
  const event = {
    timeIn: '16:00',
    checkInCutoff: '16:10',
    timeOut: '16:15',
    checkOutCutoff: '16:25',
    location: '<script>',
  };
  const html = presenter.render(event);
  assert.match(html, /Check-in/);
  assert.match(html, /Check-out/);
  assert.match(html, /Check-in[\s\S]*Late after<\/dt><dd>16:10/);
  assert.match(html, /Closes<\/dt><dd>16:25/);
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!html.includes('<script>'));
  assert.match(presenter.render({ timeIn: '16:00', timeOut: '16:15' }), /Closes<\/dt><dd>16:30/);
  assert.match(presenter.render({}), /Not set/);
  for (const role of ['admin', 'student'])
    assert.match(
      fs.readFileSync(
        path.join(root, `assets/js/${role}/${role === 'admin' ? 'Admin' : 'Student'}Dashboard.js`),
        'utf8'
      ),
      /schedulePresenter.render\(event, dashboard.events\)/
    );
});
test('event form pairs each attendance opening with its cutoff', () => {
  const html = fs.readFileSync(path.join(root, 'pages/admin-dashboard.html'), 'utf8');
  const form = html.match(/<form id="eventForm">([\s\S]*?)<\/form>/)[1];
  assert.match(form, /class="field full"><label for="eventLocation"/);
  const times = [
    ...form.matchAll(
      /<label for="(eventTimeIn|eventCheckInCutoff|eventTimeOut|eventCheckOutCutoff)"/g
    ),
  ].map((match) => match[1]);
  assert.deepEqual(times, [
    'eventTimeIn',
    'eventCheckInCutoff',
    'eventTimeOut',
    'eventCheckOutCutoff',
  ]);
});

test('compact dashboard keeps summary counts and separates nonzero review and unverified notices without reads', async () => {
  let requests = 0;
  const shared = birthdayOnboardingShared({
    currentUser: { uid: 'student' },
    getDocsFromServer: async () => {
      requests++;
      throw Error('Unexpected dashboard read');
    },
    getDocFromServer: async () => {
      requests++;
      throw Error('Unexpected dashboard read');
    },
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    fakeBrowser()
  );
  const nodes = new Map();
  const result = {
    attendedIds: new Set(),
    attendedCount: 5,
    absences: Array(6).fill({}),
    presentDays: 4,
    review: [{}, {}],
    unverified: [],
  };
  const dashboard = {
    view: 'dashboard',
    studentProfile: {},
    events: [],
    attendance: [],
    attendanceConfirmed: true,
    document: {
      querySelector(selector) {
        if (!nodes.has(selector))
          nodes.set(selector, { hidden: true, textContent: '', setAttribute() {} });
        return nodes.get(selector);
      },
    },
    summaryService: { summarize: () => result },
    currentEventsForStudent: () => [{}, {}],
  };
  StudentDashboard.prototype.renderAttendanceSummary.call(dashboard);
  assert.equal(nodes.get('#eventsAttendedCount').textContent, 5);
  assert.equal(nodes.get('#currentEventsCount').textContent, 2);
  assert.equal(nodes.get('#absenceCount').textContent, 6);
  assert.equal(nodes.get('#daysPresentCount').textContent, 4);
  assert.equal(nodes.get('#absenceMeta').textContent, '6 confirmed absences');
  assert.equal(nodes.get('#attendanceAttention').hidden, false);
  assert.equal(nodes.get('#attendanceAttentionMeta').textContent, '2 checkouts need review');
  result.review = [{}];
  result.unverified = [{}];
  StudentDashboard.prototype.renderAttendanceSummary.call(dashboard);
  assert.equal(
    nodes.get('#attendanceAttentionMeta').textContent,
    '1 checkout needs review · 1 historical event unverified'
  );
  result.review = [];
  result.unverified = [{}, {}];
  StudentDashboard.prototype.renderAttendanceSummary.call(dashboard);
  assert.equal(nodes.get('#attendanceAttentionMeta').textContent, '2 historical events unverified');
  result.unverified = [];
  result.attendedCount = 0;
  result.absences = [];
  result.presentDays = 0;
  dashboard.currentEventsForStudent = () => [];
  StudentDashboard.prototype.renderAttendanceSummary.call(dashboard);
  assert.equal(nodes.get('#attendanceAttention').hidden, true);
  assert.equal(nodes.get('#attendanceAttentionMeta').textContent, '');
  for (const id of [
    'eventsAttendedCount',
    'currentEventsCount',
    'absenceCount',
    'daysPresentCount',
  ])
    assert.equal(nodes.get('#' + id).textContent, 0);
  assert.equal(requests, 0);
});

test('student dashboard exposes a current-events card that opens the events view', () => {
  const html = fs.readFileSync(path.join(root, 'pages/student-dashboard.html'), 'utf8');
  const source = fs.readFileSync(path.join(root, 'assets/js/student/StudentDashboard.js'), 'utf8');
  assert.match(html, /id="currentEventsCount"/);
  assert.match(html, /data-go-view="events" aria-label="View current events"/);
  assert.match(source, /currentEventsForStudent\(\)/);
  assert.match(source, /#currentEventsMeta/);
});

test('student timeline shows Absent corrections as absent while other attendance labels stay unchanged', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  Object.assign(shared, {
    escapeHtml: String,
    getEventStatus: () => 'open',
    eventStatusBadge: () => '<span>Open</span>',
  });
  const browser = fakeBrowser(),
    { StudentDashboard } = await isolatedModule(
      'assets/js/student/StudentDashboard.js',
      shared,
      browser
    );
  const events = ['absent', 'present', 'late', 'completed', 'pending'].map((id) => ({
    id,
    name: id,
    date: '2020-10-01',
  }));
  const attendance = [
    { eventId: 'absent', status: 'absent', recordSource: 'admin-corrected' },
    { eventId: 'present', status: 'checked-in', arrivalStatus: 'present' },
    { eventId: 'late', status: 'checked-in', arrivalStatus: 'late' },
    { eventId: 'completed', status: 'completed' },
  ];
  const original = JSON.stringify(attendance);
  const state = {
    view: 'dashboard',
    events,
    attendance,
    document: browser.document,
    currentEventsForStudent: () => events,
    updateMarkup: (node, html) => {
      node.innerHTML = html;
    },
    renderAttendanceSummary() {},
  };
  StudentDashboard.prototype.renderEvents.call(state);
  const timeline = browser.document.querySelector('#studentEventTimeline').innerHTML;
  assert.match(timeline, /<span class="badge orange">Absent<\/span>/);
  assert.equal((timeline.match(/>Attended<\/span>/g) || []).length, 3);
  assert.equal(JSON.stringify(attendance), original);
  state.currentEventsForStudent = () => [events[4]];
  StudentDashboard.prototype.renderEvents.call(state);
  assert.match(browser.document.querySelector('#studentEventTimeline').innerHTML, />Open<\/span>/);
  assert.doesNotMatch(
    browser.document.querySelector('#studentEventTimeline').innerHTML,
    />Attended<\/span>/
  );
});

test('all students see events, only selected sections can act, and removed check-ins can finish checkout', async () => {
  const { EventSchedulePresenter } =
    await import('../../assets/js/controllers/events/EventSchedulePresenter.js');
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const user = { uid: 'c' },
    shared = Object.fromEntries(names.map((name) => [name, () => '']));
  Object.assign(shared, {
    currentUser: user,
    escapeHtml: String,
    isEventFinished: () => false,
    isCheckoutAvailable: () => true,
    getEventStatus: () => 'open',
  });
  const browser = fakeBrowser(),
    { StudentDashboard } = await isolatedModule(
      'assets/js/student/StudentDashboard.js',
      shared,
      browser
    );
  const event = {
    id: 'event',
    name: 'Multi-section assembly',
    audience: 'Selected sections',
    audienceSections: ['2A', '2B'],
    attendanceRoster: { a: '2A', b: '2B' },
  };
  const state = {
    view: 'events',
    studentProfile: { section: '1A', active: true },
    events: [event],
    attendance: [],
    document: browser.document,
    currentEventsForStudent() {
      return StudentDashboard.prototype.currentEventsForStudent.call(this);
    },
    attendanceCheckInController: {
      policy: { evaluateCheckIn: () => ({ available: true, arrivalStatus: 'present' }) },
    },
    attendanceController: { syncLoadingButtons() {} },
    schedulePresenter: new EventSchedulePresenter({
      formatTime: String,
      escapeHtml: String,
      addMinutes: () => '',
      inlineParticipants: true,
    }),
    updateMarkup: (node, html) => {
      node.innerHTML = html;
    },
    renderAttendanceSummary() {},
  };
  StudentDashboard.prototype.renderEvents.call(state);
  let html = browser.document.querySelector('#studentEventGrid').innerHTML;
  assert.ok(html.includes('Multi-section assembly'));
  assert.equal((html.match(/class="event-participant-chip"/g) || []).length, 1);
  assert.ok(html.includes('View only'));
  assert.match(html, /class="event-card-notice event-eligibility-warning"/);
  assert.doesNotMatch(html, /Participants:/);
  assert.ok(!html.includes('data-attend-event='));
  assert.ok(!html.includes('data-check-out-event='));
  user.uid = 'b';
  state.studentProfile.section = '2B';
  StudentDashboard.prototype.renderEvents.call(state);
  html = browser.document.querySelector('#studentEventGrid').innerHTML;
  assert.ok(html.includes('data-attend-event='));
  assert.doesNotMatch(html, /event-eligibility-warning|Participants:/);
  event.rosterPending = true;
  StudentDashboard.prototype.renderEvents.call(state);
  html = browser.document.querySelector('#studentEventGrid').innerHTML;
  assert.doesNotMatch(html, /event-eligibility-warning|data-attend-event=|data-check-out-event=/);
  delete event.rosterPending;
  event.audienceSections = ['2A'];
  event.attendanceRoster = { a: '2A' };
  state.attendance = [{ eventId: 'event', checkedInAt: true }];
  StudentDashboard.prototype.renderEvents.call(state);
  html = browser.document.querySelector('#studentEventGrid').innerHTML;
  assert.ok(html.includes('data-check-out-event='));
  assert.ok(!html.includes('data-attend-event='));
  assert.match(html, /event-eligibility-warning/);
  assert.match(html, /saved check-in can still finish checkout/i);
  user.uid = 'a';
  state.studentProfile.section = '2A';
  event.checkoutOnlyReopened = true;
  state.attendance = [];
  state.attendanceCheckInController.policy.evaluateCheckIn = () => ({ available: false });
  StudentDashboard.prototype.renderEvents.call(state);
  html = browser.document.querySelector('#studentEventGrid').innerHTML;
  assert.match(html, /Reopened checkout requires a saved check-in/);
  assert.doesNotMatch(html, /data-check-out-event=|data-attend-event=/);
  state.attendance = [{ eventId: 'event', checkedInAt: true, status: 'checked-in' }];
  StudentDashboard.prototype.renderEvents.call(state);
  html = browser.document.querySelector('#studentEventGrid').innerHTML;
  assert.match(html, /data-check-out-event="event"/);
  assert.doesNotMatch(html, /data-attend-event=/);
  state.attendance[0].status = 'completed';
  state.attendance[0].checkedOutAt = true;
  StudentDashboard.prototype.renderEvents.call(state);
  html = browser.document.querySelector('#studentEventGrid').innerHTML;
  assert.doesNotMatch(html, /data-check-out-event=|data-attend-event=/);
});

test('area manager saves boundaries without redundant event writes and updates only changed location flags', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => ''])),
    writes = [],
    messages = [];
  let enabled = true,
    commits = 0;
  Object.assign(shared, {
    doc: (_db, collection, id) => ({ collection, id }),
    serverTimestamp: () => 'server',
    writeBatch: () => ({
      set: (ref, data) => writes.push({ ref, data, method: 'set' }),
      update: (ref, data) => writes.push({ ref, data, method: 'update' }),
      commit: async () => {
        commits++;
      },
    }),
    showDashboardToast: (...args) => messages.push(args),
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    fakeBrowser()
  );
  const state = {
    can: () => true,
    geofenceEventSelect: { value: 'morning' },
    managerGeofenceEditor: { validate: () => ({ enabled }) },
    events: [
      { id: 'morning', sessionGroupId: 'group', requiresGeofence: true },
      { id: 'afternoon', sessionGroupId: 'group', requiresGeofence: true },
      { id: 'other', requiresGeofence: false },
    ],
  };
  await AdminDashboard.prototype.handleSaveManagerGeofenceClick.call(state);
  assert.equal(commits, 1);
  assert.equal(writes.length, 2);
  assert.ok(writes.every((write) => write.ref.collection === 'eventGeofences'));
  writes.length = 0;
  enabled = false;
  await AdminDashboard.prototype.handleSaveManagerGeofenceClick.call(state);
  assert.equal(commits, 2);
  assert.equal(writes.length, 4);
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(writes.filter((write) => write.method === 'update').map((write) => write.data))
    ),
    [
      { requiresGeofence: false, updatedAt: 'server' },
      { requiresGeofence: false, updatedAt: 'server' },
    ]
  );
  assert.ok(writes.every((write) => write.ref.id !== 'other'));
  assert.equal(messages.at(-1)[0], 'Attendance area saved');
});

test('saving an ongoing event refreshes section assignment, targets matching notifications, and rejects a stale editor', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => ''])),
    browser = fakeBrowser(),
    writes = [],
    recipients = [],
    messages = [];
  let allowScheduleChange = false,
    confirmationCalls = 0;
  const previous = {
    id: 'event',
    date: '2026-10-20',
    audience: 'All students',
    attendanceRoster: { a: '2A' },
    rosterCapturedAt: { toDate: () => new Date(Date.now() - 86400000) },
    openAt: { toDate: () => new Date(Date.now() - 3600000) },
    checkOutClosesAt: { toDate: () => new Date(Date.now() + 3600000) },
  };
  Object.assign(shared, {
    currentUser: { uid: 'head' },
    Timestamp: { fromDate: (date) => ({ toDate: () => date }) },
    serverTimestamp: () => ({ server: true }),
    isEventFinished: () => false,
    getDocFromServer: async () => ({ exists: () => true, data: () => previous }),
    doc: (_db, collection, id) => ({ collection, id }),
    writeBatch: () => ({
      set: (reference, data, options) => writes.push({ reference, data, options }),
      commit: async () => {},
    }),
    createNotification: async (data) => recipients.push(data.recipientUid),
    showDashboardToast: (...args) => messages.push(args),
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  for (const [id, value] of Object.entries({
    editingEventId: 'event',
    eventName: 'Assembly',
    eventDate: '2026-10-20',
    eventTimeIn: '07:00',
    eventCheckInCutoff: '09:00',
    eventTimeOut: '11:00',
    eventCheckOutCutoff: '12:10',
    eventType: 'Assembly',
    eventLocation: 'Hall',
    eventAudience: 'Selected sections',
    eventNotes: '',
    eventChangeReason: 'Correct schedule and participant list',
  }))
    browser.document.querySelector('#' + id).value = value;
  const state = {
    loadPrivateEventRosters: AdminDashboard.prototype.loadPrivateEventRosters,
    document: browser.document,
    can: () => true,
    studentsLoaded: true,
    students: [
      { uid: 'a', active: true, section: '2A' },
      { uid: 'b', active: true, section: '2B' },
      { uid: 'c', active: true, section: '1A' },
    ],
    events: [previous],
    eventForm: { dataset: { rosterVersion: '0' } },
    eventAudienceEditor: { read: () => ['2A', '2B'] },
    eventGeofenceEditor: { validate: () => ({ enabled: false }) },
    scheduleConfirmation: { open: async () => true },
    duplicateEventSignature: AdminDashboard.prototype.duplicateEventSignature,
    syncEventRecordsAfterSave: async () => ({ synced: true }),
    notifyRoles: async () => {},
    resetEventForm() {},
  };
  state.scheduleConfirmation = {
    open: async () => {
      confirmationCalls++;
      return allowScheduleChange;
    },
  };
  await AdminDashboard.prototype.handleEventFormSubmit.call(state, { preventDefault() {} });
  assert.equal(
    writes.length,
    0,
    'canceling the ongoing schedule dialog must not save any event or attendance'
  );
  assert.equal(recipients.length, 0);
  allowScheduleChange = true;
  browser.document.querySelector('#eventRecalculateArrivals').checked = true;
  state.arrivalRecalculation = { preview: async () => null };
  await AdminDashboard.prototype.handleEventFormSubmit.call(state, { preventDefault() {} });
  assert.equal(
    writes.length,
    0,
    'canceling the arrival preview saves neither event changes nor attendance'
  );
  browser.document.querySelector('#eventRecalculateArrivals').checked = false;
  await AdminDashboard.prototype.handleEventFormSubmit.call(state, { preventDefault() {} });
  assert.equal(confirmationCalls, 3);
  const saved = writes.find((write) => write.reference.collection === 'events').data;
  assert.equal(
    JSON.stringify(
      writes.find((write) => write.reference.collection === 'events').options.mergeFields
    ),
    JSON.stringify(Object.keys(saved))
  );
  assert.equal(saved.rosterId, 'event');
  assert.equal(saved.rosterPrivacy, true);
  assert.deepEqual(
    Object.keys(
      writes.find((write) => write.reference.collection === 'eventRosters').data.attendanceRoster
    ),
    ['a', 'b']
  );
  assert.equal(saved.rosterVersion, 1);
  assert.equal(saved.audience, 'Selected sections');
  assert.equal(recipients.join(','), 'a,b');
  assert.equal(previous.attendanceRoster.b, undefined);
  writes.length = 0;
  previous.rosterVersion = 1;
  await AdminDashboard.prototype.handleEventFormSubmit.call(state, { preventDefault() {} });
  assert.equal(writes.length, 0);
  assert.match(messages.at(-1)[1], /Participants changed/);
});

test('admin session form permits ongoing time edits while retaining date/mode and closed-session locks', async () => {
  const browser = fakeBrowser(),
    mounts = [];
  const scope = {
    mount: (_target, _where, html) => mounts.push(html),
    listen: (target, name, callback) => target.addEventListener(name, callback),
  };
  const { EventSessionController } = await isolatedModule(
    'assets/js/controllers/events/EventSessionController.js',
    {},
    browser
  );
  const editor = new EventSessionController({ document: browser.document, scope });
  assert.equal(browser.document.querySelector('#eventAfternoonFields').hidden, true);
  browser.document.querySelector('#eventAttendanceMode').value = 'both';
  await browser.document.querySelector('#eventAttendanceMode').emit('change');
  assert.equal(browser.document.querySelector('#eventAfternoonFields').hidden, false);
  assert.equal(browser.document.querySelector('#eventAfternoonTimeIn').required, true);
  const afternoon = {
    timeIn: '13:00',
    checkInCutoff: '14:00',
    timeOut: '16:00',
    checkOutCutoff: '17:00',
    rosterVersion: 2,
    openAt: { toDate: () => new Date(Date.now() - 1000) },
  };
  editor.set({ openAt: afternoon.openAt }, afternoon);
  assert.equal(browser.document.querySelector('#eventTimeIn').disabled, false);
  assert.equal(browser.document.querySelector('#eventAfternoonTimeIn').disabled, false);
  assert.equal(browser.document.querySelector('#eventDate').disabled, true);
  assert.equal(browser.document.querySelector('#eventAttendanceMode').disabled, true);
  assert.equal(editor.read().times.join(','), '13:00,14:00,16:00,17:00');
  editor.set(
    { ...afternoon, checkOutClosesAt: afternoon.openAt },
    { ...afternoon, checkOutClosesAt: afternoon.openAt }
  );
  assert.equal(browser.document.querySelector('#eventTimeIn').disabled, true);
  assert.equal(browser.document.querySelector('#eventAfternoonTimeIn').disabled, true);
  assert.equal(browser.document.querySelector('#eventCheckOutCutoff').disabled, false);
  assert.equal(browser.document.querySelector('#eventAfternoonCheckOutCutoff').disabled, false);
  editor.set();
  assert.equal(editor.read().enabled, false);
  assert.equal(browser.document.querySelector('#eventTimeIn').disabled, false);
  browser.document.querySelector('#eventAttendanceMode').value = 'afternoon';
  await browser.document.querySelector('#eventAttendanceMode').emit('change');
  assert.equal(editor.read().mode, 'afternoon');
  assert.equal(
    browser.document.querySelector('#eventPrimarySessionTitle').textContent,
    'Afternoon attendance'
  );
  assert.equal(browser.document.querySelector('#eventAfternoonFields').hidden, true);
  assert.equal(browser.document.querySelector('#eventAfternoonTimeIn').required, false);
  assert.equal(
    mounts.some((html) => html.includes('event-card')),
    false
  );
});

test('real admin save atomically publishes session events, geofences and push outbox; afternoon off creates only morning', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => ''])),
    browser = fakeBrowser(),
    writes = [],
    notifications = [];
  let commits = 0,
    enabled = true,
    mode;
  Object.assign(shared, {
    currentUser: { uid: 'head' },
    Timestamp: { fromDate: (date) => ({ toDate: () => date }) },
    serverTimestamp: () => ({ server: true }),
    isEventFinished: () => false,
    doc: (db, collection, id) => (id ? { collection, id } : { collection: db, id: 'group' }),
    collection: (_db, name) => name,
    writeBatch: () => ({
      set: (reference, data, options) => writes.push({ reference, data, options }),
      commit: async () => {
        commits++;
      },
    }),
    createNotification: async (data) => notifications.push(data),
    showDashboardToast: () => {},
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  for (const [id, value] of Object.entries({
    editingEventId: '',
    eventName: 'Intramurals',
    eventDate: '2099-10-20',
    eventTimeIn: '07:00',
    eventCheckInCutoff: '09:00',
    eventTimeOut: '11:00',
    eventCheckOutCutoff: '12:10',
    eventType: 'Assembly',
    eventLocation: 'Hall',
    eventAudience: 'Selected sections',
    eventNotes: '',
    eventChangeReason: 'Correct schedule and participant list',
  }))
    browser.document.querySelector('#' + id).value = value;
  const state = {
    document: browser.document,
    can: () => true,
    studentsLoaded: true,
    students: [
      { uid: 'a', active: true, section: '2A', course: 'BS Info Tech' },
      { uid: 'outside', active: true, section: '2A', course: 'BSA' },
    ],
    events: [],
    eventForm: { dataset: {} },
    eventAudienceEditor: {
      read: () => ['2A'],
      readGroups: () => ({ 'BS Info Tech': ['2A'] }),
    },
    eventSessionEditor: {
      read: () => ({ enabled, mode, times: ['13:00', '14:00', '16:00', '17:00'] }),
    },
    eventGeofenceEditor: { validate: () => ({ enabled: false }) },
    duplicateEventSignature: AdminDashboard.prototype.duplicateEventSignature,
    stageAfternoonSession: AdminDashboard.prototype.stageAfternoonSession,
    stagePushOutbox: AdminDashboard.prototype.stagePushOutbox,
    notifyAfternoonSession: AdminDashboard.prototype.notifyAfternoonSession,
    notifyRoles: async () => {},
    resetEventForm() {},
  };
  await AdminDashboard.prototype.handleEventFormSubmit.call(state, { preventDefault() {} });
  assert.equal(commits, 1);
  assert.equal(writes.length, 8);
  const queued = writes.filter((item) => item.reference.collection === 'eventPushOutbox');
  assert.equal(queued.length, 2);
  assert.equal(
    queued.every((item) => item.data.pending === true && item.data.requestedAt.server === true),
    true
  );
  assert.equal(
    writes.find((item) => item.reference.id === 'group' && item.reference.collection === 'events')
      .data.sessionPeriod,
    'morning'
  );
  const afternoon = writes.find(
    (item) => item.reference.id === 'group_afternoon' && item.reference.collection === 'events'
  ).data;
  assert.equal(afternoon.sessionPeriod, 'afternoon');
  assert.equal(afternoon.timeIn, '13:00');
  assert.equal(afternoon.attendanceRoster, undefined);
  for (const write of writes.filter((item) => item.reference.collection === 'events')) {
    assert.equal(
      JSON.stringify(write.data.audienceGroups),
      JSON.stringify({ 'BS Info Tech': ['2A'] })
    );
    assert.equal(write.data.rosterCourses, undefined);
    assert.equal(write.data.attendanceRoster, undefined);
  }
  for (const write of writes.filter((item) => item.reference.collection === 'eventRosters')) {
    assert.equal(JSON.stringify(write.data.attendanceRoster), JSON.stringify({ a: '2A' }));
    assert.equal(JSON.stringify(write.data.rosterCourses), JSON.stringify({ a: 'BS Info Tech' }));
  }
  assert.equal(
    writes.find(
      (item) =>
        item.reference.id === 'group_afternoon' && item.reference.collection === 'eventRosters'
    ).data.attendanceRoster.a,
    '2A'
  );
  assert.ok(notifications.some((item) => item.eventId === 'group_afternoon'));
  writes.length = 0;
  enabled = false;
  await AdminDashboard.prototype.handleEventFormSubmit.call(state, { preventDefault() {} });
  assert.equal(writes.length, 4);
  assert.equal(
    writes.some((item) => item.reference.id === 'group_afternoon'),
    false
  );
  writes.length = 0;
  mode = 'afternoon';
  for (const [id, value] of Object.entries({
    eventTimeIn: '13:00',
    eventCheckInCutoff: '14:00',
    eventTimeOut: '16:00',
    eventCheckOutCutoff: '17:00',
  }))
    browser.document.querySelector('#' + id).value = value;
  await AdminDashboard.prototype.handleEventFormSubmit.call(state, { preventDefault() {} });
  assert.equal(writes.length, 4);
  assert.equal(
    writes.find((item) => item.reference.collection === 'events').data.sessionPeriod,
    'afternoon'
  );
  assert.equal(
    writes.some((item) => item.reference.id === 'group_afternoon'),
    false,
    'afternoon-only must not create a second attendance requirement'
  );
});

test('compact admin profile follows the same snapshot and preserves editable fields and unchanged-save baseline', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  shared.formatBirthday = (value) => `Birthday ${value}`;
  const { AdminDashboard } = await isolatedModule('assets/js/admin/AdminDashboard.js', shared);
  const fields = Object.fromEntries(
    ['adminDisplayName', 'adminProfileBirthday', 'adminProfilePhone', 'adminProfileEmail'].map(
      (id) => [id, { value: '' }]
    )
  );
  fields.adminProfileEmail.value = 'authenticated@example.test';
  const facts = ['email', 'birthday', 'phone'].map((key) => ({
    dataset: { adminProfileValue: key },
    textContent: '',
  }));
  const dashboard = {
    document: {
      querySelector: (key) => fields[key.slice(1)],
      querySelectorAll: (key) => (key === '[data-admin-profile-value]' ? facts : []),
    },
    updateAdminPhotoPreview: (value) => {
      dashboard.previewPhoto = value;
    },
  };
  const profile = {
    displayName: 'Sample Admin',
    birthday: '2000-01-02',
    phone: '09000000000',
    photoDataUrl: 'saved-photo',
  };
  AdminDashboard.prototype.renderAdminProfile.call(dashboard, profile);
  assert.deepEqual(
    facts.map((node) => node.textContent),
    ['authenticated@example.test', 'Birthday 2000-01-02', '09000000000']
  );
  assert.equal(fields.adminDisplayName.value, 'Sample Admin');
  assert.equal(fields.adminProfileEmail.value, 'authenticated@example.test');
  assert.equal(dashboard.adminProfileBaseline.photo, 'saved-photo');
  assert.equal(dashboard.adminProfileBaseline.adminProfileBirthday, '2000-01-02');
  AdminDashboard.prototype.renderAdminProfile.call(dashboard, { displayName: 'Updated Admin' });
  assert.deepEqual(
    facts.map((node) => node.textContent),
    ['authenticated@example.test', 'Not provided', 'Not provided']
  );
  assert.equal(fields.adminProfilePhone.value, '');
  assert.equal(dashboard.previewPhoto, '');
});

test('attendance line retains exact timestamps and duration while adding only recorded IN/OUT relative labels', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  Object.assign(shared, {
    escapeHtml: String,
    formatAttendanceTimestamp: (value) => value?.toDate?.().toISOString() || 'Not recorded',
    attendanceDuration: () => '25 min',
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    fakeBrowser()
  );
  const now = Date.now(),
    checkedInAt = { toDate: () => new Date(now - 1800000) },
    checkedOutAt = { toDate: () => new Date(now - 300000) };
  const record = Object.freeze({
    id: 'a_event',
    studentUid: 'a',
    eventId: 'event',
    eventName: 'Morning',
    checkedInAt,
    checkedOutAt,
    arrivalStatus: 'late',
    status: 'completed',
  });
  const state = {
    students: [{ uid: 'a', firstName: 'Student', accountId: '123', section: '2A' }],
    events: [{ id: 'event' }],
    summaryService: { needsReview: () => false },
    can: () => false,
  };
  const html = AdminDashboard.prototype.attendanceLineMarkup.call(state, [record]);
  assert.match(html, /Checked in 30 min ago/);
  assert.match(html, /Checked out 5 min ago/);
  assert.match(html, /25 min/);
  assert.ok(html.includes(checkedInAt.toDate().toISOString()));
  assert.ok(html.includes(checkedOutAt.toDate().toISOString()));
  const confirmedAt = { toDate: () => new Date(now - 600000) };
  const compactRecord = { ...record, duringAttendance: { confirmedAt } };
  state.events[0].duringAttendance = { enabled: true };
  const compact = AdminDashboard.prototype.attendanceLineMarkup.call(state, [compactRecord], {
    compact: true,
  });
  assert.match(compact, /attendance-line-compact/);
  assert.match(compact, /<span>DURING<\/span>/);
  assert.ok(compact.includes(confirmedAt.toDate().toISOString()));
  assert.match(compact, /Completed/);
  assert.match(compact, /Checked in 30 min ago/);
  assert.match(compact, /25 min/);
  assert.doesNotMatch(compact, /data-correct-attendance|data-revoke-attendance/);
  state.can = () => true;
  assert.match(
    AdminDashboard.prototype.attendanceLineMarkup.call(state, [compactRecord], { compact: true }),
    /data-correct-attendance="a_event"/
  );
  state.can = () => false;
  state.events[0].duringAttendance.enabled = false;
  assert.doesNotMatch(
    AdminDashboard.prototype.attendanceLineMarkup.call(state, [compactRecord], { compact: true }),
    /<span>DURING<\/span>|attendance-line-during/
  );
  assert.equal(
    AdminDashboard.prototype.attendanceLineMarkup
      .call(state, [{ ...record, status: 'absent' }])
      .includes('data-attendance-time'),
    false
  );
  const partial = AdminDashboard.prototype.attendanceLineMarkup.call(state, [
    { ...record, checkedInAt: null, status: 'checkout-only' },
  ]);
  assert.equal(partial.includes('Checked in 30 min ago'), false);
  assert.match(partial, /Checked out 5 min ago/);
  const pending = AdminDashboard.prototype.attendanceLineMarkup.call(state, [
    {
      ...record,
      checkedInAt: null,
      checkedOutAt: null,
      status: 'pending',
      pending: true,
      displayOnly: true,
    },
  ]);
  assert.match(pending, /Not yet checked in/);
  assert.doesNotMatch(pending, /Absent|Checked in<|data-attendance-time|data-correct-attendance/);
  const review = AdminDashboard.prototype.attendanceLineMarkup.call(state, [
    { ...record, rosterUnverified: true, assignmentUnverified: true },
  ]);
  assert.match(review, /<p class="attendance-no-record">No attendance recorded<\/p>/);
  assert.match(review, /Needs review — assigned after attendance opened/);
  const corrected = AdminDashboard.prototype.attendanceLineMarkup.call(state, [
    {
      ...record,
      recordSource: 'admin-corrected',
      correctionReason: 'Verified checkout with event staff.',
    },
  ]);
  assert.match(
    corrected,
    /<p class="attendance-correction-reason"><span>Correction reason:<\/span> Verified checkout with event staff\.<\/p>/
  );
  assert.doesNotMatch(html, /attendance-correction-reason/);
  const missingReason = AdminDashboard.prototype.attendanceLineMarkup.call(state, [
    { ...record, recordSource: 'admin-corrected' },
  ]);
  assert.match(missingReason, /Correction reason:<\/span> Reason not recorded/);
  const absentRow = {
    ...record,
    id: 'absent:a:event',
    checkedInAt: null,
    checkedOutAt: null,
    status: 'absent',
    displayOnly: true,
  };
  assert.doesNotMatch(
    AdminDashboard.prototype.attendanceLineMarkup.call(state, [absentRow]),
    /data-correct-attendance/
  );
  state.can = () => true;
  assert.match(
    AdminDashboard.prototype.attendanceLineMarkup.call(state, [absentRow]),
    /data-correct-attendance="absent:a:event"/
  );
  assert.doesNotMatch(
    AdminDashboard.prototype.attendanceLineMarkup.call(state, [
      { ...absentRow, status: 'pending', pending: true },
    ]),
    /data-correct-attendance/
  );
  let opened;
  Object.assign(state, {
    historyController: { records: [], displayRecords: () => [absentRow] },
    attendance: [],
    correctionController: {
      open: (row) => {
        opened = row;
      },
    },
  });
  AdminDashboard.prototype.handleCorrection.call(state, {
    target: { closest: () => ({ dataset: { correctAttendance: absentRow.id } }) },
  });
  assert.equal(opened, absentRow);
  opened = null;
  AdminDashboard.prototype.handleCorrection.call(state, {
    target: { closest: () => ({ dataset: { correctAttendance: 'stale-row' } }) },
  });
  assert.equal(opened, null);
  const css = fs.readFileSync(path.join(root, 'assets/css/dashboard.css'), 'utf8');
  assert.match(
    css,
    /\.attendance-line-times > \.attendance-no-record\s*\{[^}]*grid-column: 1 \/ -1;[^}]*font-size: \.65rem/
  );
});

test('event metadata sync preserves saved check-in, checkout, arrival and completion fields', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  Object.assign(shared, { getDocs: async () => ({ docs: [{ ref: 'record' }], size: 1 }) });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    fakeBrowser()
  );
  const original = {
    checkedInAt: 'server-in',
    checkedOutAt: 'server-out',
    attendedAt: 'server-in',
    arrivalStatus: 'late',
    status: 'completed',
    eventId: 'event',
  };
  let saved;
  const state = {
    can: () => false,
    writeInBatches: async (items, write) => {
      for (const item of items)
        write(
          {
            set: (_ref, update) => {
              saved = { ...original, ...update };
            },
          },
          item
        );
    },
  };
  await AdminDashboard.prototype.syncEventRecords.call(state, 'event', {
    name: 'Edited',
    date: '2026-10-20',
    timeIn: '07:30',
    timeOut: '12:00',
  });
  for (const key of [
    'checkedInAt',
    'checkedOutAt',
    'attendedAt',
    'arrivalStatus',
    'status',
    'eventId',
  ])
    assert.equal(saved[key], original[key]);
  assert.equal(saved.timeIn, '07:30');
  assert.equal(saved.eventName, 'Edited');
});

test('event update distinguishes a saved event from a linked record synchronization failure', () => {
  const source = fs.readFileSync(path.join(root, 'assets/js/admin/AdminDashboard.js'), 'utf8');
  assert.match(source, /async syncEventRecordsAfterSave\(eventId, event\)/);
  assert.match(
    source,
    /linkedRecordsSynced = \(await dashboard\.syncEventRecordsAfterSave\(id, record\)\)\.synced/
  );
  assert.match(source, /The event was saved, but existing attendance records could not be updated/);
});
async function isolatedModule(relative, shared = {}, globals = {}) {
  const context = vm.createContext({ console, setTimeout, clearTimeout, ...globals });
  const modules = new Map();
  const mock = (id, values) => {
    if (!modules.has(id))
      modules.set(
        id,
        new vm.SyntheticModule(
          Object.keys(values),
          function () {
            for (const [key, value] of Object.entries(values)) this.setExport(key, value);
          },
          { context, identifier: id }
        )
      );
    return modules.get(id);
  };
  const load = (filename) => {
    if (!modules.has(filename))
      modules.set(
        filename,
        new vm.SourceTextModule(fs.readFileSync(filename, 'utf8'), {
          context,
          identifier: filename,
        })
      );
    return modules.get(filename);
  };
  const module = load(path.join(root, relative));
  await module.link((specifier, referencing) => {
    if (specifier.includes('dashboard.js')) return mock('shared', { sessionState: {}, ...shared });
    if (specifier.includes('firebase-config.js')) return mock('config', { db: {} });
    if (specifier.startsWith('https:'))
      return mock('sdk', {
        EmailAuthProvider: { credential: (email, password) => ({ email, password }) },
        reauthenticateWithCredential: shared.reauthenticateWithCredential || (async () => {}),
        signInWithEmailAndPassword: shared.signInWithEmailAndPassword || (async () => {}),
        collection: (...args) => ({ path: args.join('/') }),
        doc: (...args) => ({
          path: args.join('/'),
          id: args.length === 1 ? 'audit-1' : args.at(-1),
        }),
        Timestamp: { fromDate: (date) => date },
        serverTimestamp: () => 'server-time',
        updateDoc: async () => {},
        runTransaction: async () => {},
        query: (...args) => args,
        where: (...args) => args,
        orderBy: (...args) => args,
        limit: (size) => ({ limit: size }),
        startAfter: (cursor) => ({ cursor }),
        getCountFromServer:
          shared.getCountFromServer || (async () => ({ data: () => ({ count: 0 }) })),
        onSnapshot: shared.onSnapshot || (() => () => {}),
        getDocsFromServer: async () => ({ docs: [] }),
        getDocFromServer: async () => ({ exists: () => false }),
        getDocFromCache: shared.getDocFromCache || (async () => ({ exists: () => false })),
        writeBatch:
          shared.writeBatch || (() => ({ set() {}, delete() {}, commit: async () => {} })),
      });
    return load(path.resolve(path.dirname(referencing.identifier), specifier.split('?')[0]));
  });
  await module.evaluate();
  return module.namespace;
}

test('During settings default off, save PH times through the backend, and make no request until Save', async () => {
  const browser = fakeBrowser();
  let calls = 0,
    rendered = 0,
    allowed = true;
  const event = { id: 'morning', name: 'Morning session', date: '2099-11-17' };
  const make = browser.document.createElement;
  browser.document.createElement = (tag) => {
    const node = make(tag);
    node.showModal = () => {};
    node.close = () => {};
    return node;
  };
  const { DuringAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/DuringAttendanceController.js',
    {},
    browser
  );
  const controller = new DuringAttendanceController({
    ...browser,
    getEvents: () => [event],
    getUser: () => ({ uid: 'admin' }),
    can: () => allowed,
    notify() {},
    onSaved: () => rendered++,
    api: {
      call: async (path, user, body) => {
        calls++;
        assert.equal(path, '/v1/admin/during-attendance');
        assert.equal(user.uid, 'admin');
        assert.equal(body.enabled, true);
        assert.equal(body.opensAt, Date.parse('2099-11-17T10:00:00+08:00'));
        assert.equal(body.closesAt, Date.parse('2099-11-17T10:10:00+08:00'));
        return {
          checkpoint: {
            id: 'checkpoint',
            enabled: true,
            label: body.label,
            opensAt: body.opensAt,
            closesAt: body.closesAt,
          },
        };
      },
    },
  });
  controller.open('morning');
  const dialog = controller.dialog;
  assert.equal(calls, 0);
  assert.equal(dialog.querySelector('[name="enabled"]').checked, false);
  assert.equal(dialog.querySelector('[name="opens"]').disabled, true);
  const enabled = dialog.querySelector('[name="enabled"]');
  enabled.checked = true;
  enabled.onchange();
  assert.equal(dialog.querySelector('[name="opens"]').disabled, false);
  dialog.querySelector('[name="opens"]').value = '10:00';
  dialog.querySelector('[name="closes"]').value = '10:10';
  await dialog.querySelector('form').onsubmit({ preventDefault() {} });
  assert.equal(calls, 1);
  assert.equal(rendered, 1);
  assert.equal(event.duringAttendance.id, 'checkpoint');
  assert.equal(controller.dialog, null);
  allowed = false;
  controller.open('morning');
  assert.equal(controller.dialog, null);
});

test('During presentation keeps disabled sessions unchanged and exposes the optional middle checkpoint when enabled', async () => {
  const { EventSchedulePresenter } =
    await import('../../assets/js/controllers/events/EventSchedulePresenter.js');
  const presenter = new EventSchedulePresenter({
    formatTime: (value) => value,
    escapeHtml: String,
    addMinutes: (value) => value,
  });
  const event = {
    id: 'event',
    name: 'Morning',
    date: '2099-11-17',
    timeIn: '09:00',
    timeOut: '11:00',
    checkInCutoff: '09:30',
    checkOutCutoff: '11:15',
  };
  assert.doesNotMatch(presenter.render(event), /Mid-event|During ·/);
  event.duringAttendance = {
    enabled: true,
    label: 'Mid-event',
    opensAt: Date.parse('2099-11-17T10:00:00+08:00'),
    closesAt: Date.parse('2099-11-17T10:10:00+08:00'),
  };
  const html = presenter.render(event);
  assert.match(html, /During · Mid-event/);
  assert.match(html, /10:00/);
  assert.match(html, /10:10/);
  assert.ok(html.indexOf('Check-in') < html.indexOf('During ·'));
  assert.ok(html.indexOf('During ·') < html.indexOf('Check-out'));
});

test('During verification cancels on navigation, identity, session or checkpoint changes and still saves on Events', async () => {
  for (const change of [
    'none',
    'leave',
    'away-return',
    'account',
    'session',
    'checkpoint',
    'signout',
    'password',
    'hidden-return',
    'dispose',
  ]) {
    const browser = fakeBrowser(),
      events = new Map(),
      documentEvents = new Map(),
      toasts = [];
    let finish,
      writes = 0,
      reads = 0;
    browser.window.addEventListener = (type, fn) => events.set(type, fn);
    browser.window.removeEventListener = (type) => events.delete(type);
    browser.document.addEventListener = (type, fn) => documentEvents.set(type, fn);
    browser.document.removeEventListener = (type) => documentEvents.delete(type);
    const shared = birthdayOnboardingShared({
      showDashboardToast: (...args) => toasts.push(args),
      getDocFromServer: async () => {
        reads++;
        return { exists: () => false };
      },
    });
    const { StudentAttendanceController: C } = await isolatedModule(
      'assets/js/controllers/attendance/StudentAttendanceController.js',
      shared,
      browser
    );
    const now = Date.now(),
      event = {
        id: 'event',
        openAt: now - 60000,
        closeAt: now + 120000,
        duringAttendance: {
          id: 'checkpoint',
          enabled: true,
          opensAt: now - 10000,
          closesAt: now + 60000,
        },
      };
    const state = {
      events: [event],
      attendance: [
        {
          studentUid: 'student-1',
          eventId: 'event',
          checkedInAt: now - 30000,
          status: 'checked-in',
        },
      ],
      view: 'events',
      userUid: 'student-1',
      sessionId: 'session',
    };
    const controller = new C({
      getState: () => state,
      setFaceRegistration() {},
      showError() {},
      bridge: { publish() {} },
      checkIn: {},
    });
    controller.requireFaceRegistration = () => new Promise((resolve) => (finish = resolve));
    controller.securityApi = {
      call: async () => {
        writes++;
        return { saved: true };
      },
    };
    const button = { dataset: { duringAttendance: 'event' }, disabled: false };
    const pending = controller.handleEventClick({
      target: { closest: (name) => (name === '[data-during-attendance]' ? button : null) },
    });
    if (change === 'leave') state.view = 'profile';
    if (change === 'away-return') {
      state.view = 'profile';
      events.get('presence:viewchange')();
      state.view = 'events';
      events.get('presence:viewchange')();
    }
    if (change === 'account') state.userUid = 'other';
    if (change === 'session') state.sessionId = 'new-session';
    if (change === 'checkpoint')
      state.events = [
        { ...event, duringAttendance: { ...event.duringAttendance, id: 'replacement' } },
      ];
    if (change === 'signout') events.get('presence:device-signing-out')();
    if (change === 'password') events.get('presence:password-session-start')();
    if (change === 'hidden-return') {
      browser.document.hidden = true;
      documentEvents.get('visibilitychange')();
      browser.document.hidden = false;
      documentEvents.get('visibilitychange')();
    }
    if (change === 'dispose') controller.dispose();
    finish();
    await pending;
    assert.equal(writes, change === 'none' ? 1 : 0, change);
    assert.equal(reads, change === 'none' ? 1 : 0, change);
    assert.equal(toasts.length, change === 'none' ? 1 : 0, change);
    assert.equal(button.disabled, false);
    controller.dispose();
    assert.equal(events.size, 0);
    assert.equal(documentEvents.size, 0);
  }
});

test('During cancels after GPS navigation and lets an already sent confirmation reconcile without extra reads', async () => {
  for (const stage of ['gps', 'sent']) {
    const browser = fakeBrowser(),
      toasts = [];
    let finish,
      writes = 0,
      reads = 0;
    const shared = birthdayOnboardingShared({
      showDashboardToast: (...args) => toasts.push(args),
      getDocFromServer: async () => {
        reads++;
        return { exists: () => false };
      },
    });
    const { StudentAttendanceController: C } = await isolatedModule(
      'assets/js/controllers/attendance/StudentAttendanceController.js',
      shared,
      browser
    );
    const now = Date.now(),
      event = {
        id: 'event',
        requiresGeofence: stage === 'gps',
        openAt: now - 60000,
        closeAt: now + 120000,
        duringAttendance: {
          id: 'checkpoint',
          enabled: true,
          opensAt: now - 10000,
          closesAt: now + 60000,
        },
      };
    const state = {
      events: [event],
      attendance: [
        {
          studentUid: 'student-1',
          eventId: 'event',
          checkedInAt: now - 30000,
          status: 'checked-in',
        },
      ],
      view: 'events',
      userUid: 'student-1',
      sessionId: 'session',
    };
    const controller = new C({
      getState: () => state,
      setFaceRegistration() {},
      showError() {},
      bridge: { publish() {} },
      checkIn: {},
    });
    controller.requireFaceRegistration = async () => {};
    controller.verifiedGeofenceLocation = () => new Promise((resolve) => (finish = resolve));
    controller.securityApi = {
      call: () => {
        writes++;
        return new Promise((resolve) => (finish = resolve));
      },
    };
    const button = { dataset: { duringAttendance: 'event' }, disabled: false };
    const pending = controller.handleEventClick({
      target: { closest: (name) => (name === '[data-during-attendance]' ? button : null) },
    });
    await new Promise((resolve) => setImmediate(resolve));
    state.view = 'profile';
    finish(stage === 'gps' ? {} : { saved: true });
    await pending;
    assert.equal(writes, stage === 'sent' ? 1 : 0);
    assert.equal(reads, 0);
    assert.equal(toasts.length, 0);
    assert.equal(button.disabled, false);
    controller.dispose();
  }
});

test('the complete static module graph links with matching exports', async () => {
  const context = vm.createContext({});
  const modules = new Map();
  const sdkNames = new Set();
  function collect(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) collect(filename);
      else if (entry.name.endsWith('.js')) {
        for (const match of fs
          .readFileSync(filename, 'utf8')
          .matchAll(/import\s*\{([^}]+)\}\s*from\s*["']https:/g)) {
          for (const name of match[1].split(',').map((name) => name.trim())) sdkNames.add(name);
        }
      }
    }
  }
  collect(path.join(root, 'assets/js'));
  collect(path.join(root, 'config'));
  const load = (filename) => {
    if (!modules.has(filename))
      modules.set(
        filename,
        new vm.SourceTextModule(fs.readFileSync(filename, 'utf8'), {
          context,
          identifier: filename,
        })
      );
    return modules.get(filename);
  };
  const linker = (specifier, referencing) => {
    if (specifier.startsWith('https:')) {
      if (!modules.has(specifier))
        modules.set(
          specifier,
          new vm.SyntheticModule([...sdkNames], function () {}, { context, identifier: specifier })
        );
      return modules.get(specifier);
    }
    return load(path.resolve(path.dirname(referencing.identifier), specifier.split('?')[0]));
  };
  for (const entry of [
    'assets/js/student/StudentDashboard.js',
    'assets/js/admin/AdminDashboard.js',
  ]) {
    const module = load(path.join(root, entry));
    if (module.status === 'unlinked') await module.link(linker);
    assert.equal(module.status, 'linked');
  }
});

test('scoped listeners start once, stop on exit, and discard late callbacks', async () => {
  const { ScopedSubscriptions } = await import(
    pathToFileURL(path.join(root, 'assets/js/core/shared/ScopedSubscriptions.js'))
  );
  let starts = 0;
  let stops = 0;
  let received = 0;
  let callback;
  const subscriptions = new ScopedSubscriptions();
  subscriptions.register('directory', ['students'], (guard) => {
    starts++;
    callback = guard(() => received++);
    return () => stops++;
  });
  subscriptions.setView('dashboard');
  assert.equal(starts, 0);
  subscriptions.setView('students');
  subscriptions.setView('students');
  assert.equal(starts, 1);
  callback();
  assert.equal(received, 1);
  subscriptions.setView('dashboard');
  assert.equal(stops, 1);
  callback();
  assert.equal(received, 1);
  subscriptions.setView('students');
  assert.equal(starts, 2);
  subscriptions.stop();
  assert.equal(stops, 2);
});

test('shared summary listeners survive navigation and stop during disposal', async () => {
  const { ScopedSubscriptions } = await import(
    pathToFileURL(path.join(root, 'assets/js/core/shared/ScopedSubscriptions.js'))
  );
  let starts = 0;
  let stops = 0;
  const subscriptions = new ScopedSubscriptions();
  subscriptions.register('summary', ['*'], () => {
    starts++;
    return () => stops++;
  });
  subscriptions.setView('dashboard');
  subscriptions.setView('profile');
  assert.equal(starts, 1);
  assert.equal(stops, 0);
  subscriptions.stop();
  subscriptions.stop();
  assert.equal(stops, 1);
});

test('attendance policy keeps check-in open as late until checkout closes', async () => {
  const { AttendancePolicy } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceController.js',
    { currentUser: {}, currentUserRole: 'student', formatEventTime: (value) => value }
  );
  const policy = new AttendancePolicy({
    eventOpenDate: (event) => event.open,
    eventCheckInCloseDate: (event) => event.cutoff,
    eventCheckoutCloseDate: (event) => event.checkoutClose,
  });
  const event = { open: new Date(1000), cutoff: new Date(2000), checkoutClose: new Date(4000) };
  assert.equal(policy.evaluateCheckIn(null).available, false);
  assert.equal(policy.evaluateCheckIn(event, new Date(999)).available, false);
  assert.equal(policy.evaluateCheckIn(event, new Date(1000)).arrivalStatus, 'present');
  assert.equal(policy.evaluateCheckIn(event, new Date(1999)).arrivalStatus, 'present');
  assert.equal(policy.evaluateCheckIn(event, new Date(2000)).arrivalStatus, 'late');
  assert.equal(policy.evaluateCheckIn(event, new Date(3999)).arrivalStatus, 'late');
  assert.equal(policy.evaluateCheckIn(event, new Date(4000)).arrivalStatus, 'late');
  assert.equal(policy.evaluateCheckIn(event, new Date(4001)).available, false);
});

test('deleted profile attendance UI shows saved section and timestamps without an absence badge', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  shared.escapeHtml = String;
  shared.formatAttendanceTimestamp = (value) => value || 'Not recorded';
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    fakeBrowser()
  );
  const state = { students: [], events: [{ id: 'event', attendanceRoster: { deleted: '2B' } }] };
  const html = AdminDashboard.prototype.attendanceLineMarkup.call(state, [
    {
      studentUid: 'deleted',
      eventId: 'event',
      checkedInAt: 'saved-check-in',
      checkedOutAt: 'saved-checkout',
      studentId: 'SAVED-ID',
    },
  ]);
  for (const expected of [
    'Deleted/missing student profile',
    'Needs review — profile missing',
    '2B',
    'SAVED-ID',
    'saved-check-in',
    'saved-checkout',
  ])
    assert.ok(html.includes(expected), expected);
  assert.ok(!html.includes('Absent in'));
  assert.ok(!html.includes('Absent — no attendance'));
});

test('missing-profile history is review-only rather than confirmed absent/completed', async () => {
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js'
  );
  const controller = new AttendanceHistoryController({
    getStudents: () => [],
    getEvents: () => [{ id: 'event', attendanceRoster: { deleted: '2B' } }],
    summary: { needsReview: () => false },
  });
  controller.records = [
    { studentUid: 'deleted', eventId: 'event', status: 'absent' },
    { studentUid: 'deleted', eventId: 'event', checkedOutAt: 'saved' },
  ];
  controller.applied = { status: 'review', section: '2B' };
  assert.equal(controller.filtered().length, 2);
  controller.applied.status = 'absent';
  assert.equal(controller.filtered().length, 0);
  controller.applied.status = 'completed';
  assert.equal(controller.filtered().length, 0);
});

test('attendance projection marks only no-record roster members absent after checkout closes', async () => {
  const { AttendanceRecordProjectionService } = await isolatedModule(
    'assets/js/controllers/reports/AttendanceRecordProjectionService.js'
  );
  const event = {
    id: 'event',
    name: 'Assembly',
    date: '2026-10-13',
    attendanceRoster: { absent: '2A', checkoutOnly: '2A' },
  };
  const service = new AttendanceRecordProjectionService({
    getEvents: () => [event],
    getStudents: () => [{ uid: 'absent', section: '2A' }],
    checkoutCloseDate: () => new Date(1000),
    now: () => new Date(2000),
  });
  const records = service.project([
    {
      id: 'checkoutOnly_event',
      studentUid: 'checkoutOnly',
      eventId: 'event',
      status: 'checkout-only',
      checkedOutAt: 'time',
    },
  ]);
  assert.equal(records.length, 2);
  assert.equal(records.find((record) => record.studentUid === 'absent').status, 'absent');
  assert.equal(
    records.find((record) => record.studentUid === 'checkoutOnly').status,
    'checkout-only'
  );
});

test('attendance projection never adds a phantom absence for a duplicate event schedule with real attendance', async () => {
  const { AttendanceRecordProjectionService } = await isolatedModule(
    'assets/js/controllers/reports/AttendanceRecordProjectionService.js'
  );
  const original = {
    id: 'original',
    name: 'Assembly',
    date: '2026-10-13',
    timeIn: '07:10',
    timeOut: '11:10',
    audience: 'Section 2A',
    attendanceRoster: { student: '2A' },
  };
  const duplicate = { ...original, id: 'duplicate' };
  const service = new AttendanceRecordProjectionService({
    getEvents: () => [original, duplicate],
    checkoutCloseDate: () => new Date(1000),
    now: () => new Date(2000),
  });
  const records = service.project([
    {
      id: 'student_original',
      studentUid: 'student',
      eventId: 'original',
      eventName: 'Assembly',
      eventDate: '2026-10-13',
      timeIn: '07:10',
      timeOut: '11:10',
      audience: 'Section 2A',
      checkedInAt: 'time',
      checkedOutAt: 'time',
      status: 'completed',
    },
  ]);
  assert.equal(records.length, 1);
  assert.equal(records[0].status, 'completed');
});

test('attendance projection does not append absences to a late-only result', async () => {
  const { AttendanceRecordProjectionService } = await isolatedModule(
    'assets/js/controllers/reports/AttendanceRecordProjectionService.js'
  );
  const event = { id: 'event', date: '2026-10-13', attendanceRoster: { absent: '2A', late: '2A' } };
  const service = new AttendanceRecordProjectionService({
    getEvents: () => [event],
    checkoutCloseDate: () => new Date(1000),
    now: () => new Date(2000),
  });
  const records = service.project(
    [{ id: 'late_event', studentUid: 'late', eventId: 'event', arrivalStatus: 'late' }],
    { status: 'late' }
  );
  assert.deepEqual(
    records.map((record) => record.studentUid),
    ['late']
  );
});

test('absence filter keeps completed students out when it projects display-only absences', async () => {
  const { AttendanceRecordProjectionService } = await isolatedModule(
    'assets/js/controllers/reports/AttendanceRecordProjectionService.js'
  );
  const event = {
    id: 'event',
    date: '2026-10-13',
    attendanceRoster: { completed: '2A', absent: '2A' },
  };
  const service = new AttendanceRecordProjectionService({
    getEvents: () => [event],
    getStudents: () => [{ uid: 'absent', section: '2A' }],
    checkoutCloseDate: () => new Date(1000),
    now: () => new Date(2000),
  });
  const completed = {
    id: 'completed_event',
    studentUid: 'completed',
    eventId: 'event',
    checkedInAt: 'time',
    checkedOutAt: 'time',
    status: 'completed',
  };
  const records = service.project([], { status: 'absent' }, [completed]);
  assert.equal(records.map((record) => record.studentUid).join(','), 'absent');
});

test('absence projection respects the selected roster section', async () => {
  const { AttendanceRecordProjectionService } = await isolatedModule(
    'assets/js/controllers/reports/AttendanceRecordProjectionService.js'
  );
  const event = {
    id: 'event',
    date: '2026-10-13',
    attendanceRoster: { sectionOne: '1A', sectionTwo: '2A' },
  };
  const service = new AttendanceRecordProjectionService({
    getEvents: () => [event],
    getStudents: () => [
      { uid: 'sectionOne', section: '1A' },
      { uid: 'sectionTwo', section: '2A' },
    ],
    checkoutCloseDate: () => new Date(1000),
    now: () => new Date(2000),
  });
  const records = service.project([], { status: 'absent', section: '2A' });
  assert.equal(records.map((record) => record.studentUid).join(','), 'sectionTwo');
});

test('directory reconciliation includes missing participants and excludes attended or later accounts', async () => {
  const { AttendanceRecordProjectionService } = await isolatedModule(
    'assets/js/controllers/reports/AttendanceRecordProjectionService.js'
  );
  const event = { id: 'event', date: '2026-10-13', audience: 'All students', attendanceRoster: {} };
  const students = [
    { uid: 'allen', section: '3A', createdAt: { toDate: () => new Date(500) } },
    { uid: 'attended', section: '3A' },
    { uid: 'later', section: '3A', createdAt: { toDate: () => new Date(1500) } },
    { uid: 'unknown', section: '3A' },
    { uid: 'other', section: '2A' },
  ];
  const service = new AttendanceRecordProjectionService({
    getEvents: () => [event],
    getStudents: () => students,
    checkoutCloseDate: () => new Date(1000),
    now: () => new Date(2000),
  });
  const result = service.project([], { section: '3A', status: 'absent' }, [
    { studentUid: 'attended', eventId: 'event', checkedInAt: 'time' },
  ]);
  assert.equal(result.map((record) => record.studentUid).join(','), 'allen,unknown');
  assert.equal(result[0].rosterUnverified, false);
  assert.equal(result[1].rosterUnverified, true);
});

test('late check-in cancellation prevents saving and confirmation rechecks the window', async () => {
  const { AttendanceCheckInController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceController.js',
    { currentUser: {}, currentUserRole: 'student', formatEventTime: (value) => value }
  );
  const cancelled = new AttendanceCheckInController({
    policy: { evaluateCheckIn: () => ({ available: true, arrivalStatus: 'late' }) },
    lateModal: { open: async () => false },
  });
  assert.equal((await cancelled.begin({})).cancelled, true);
  let checks = 0;
  const expired = new AttendanceCheckInController({
    policy: {
      evaluateCheckIn: () =>
        ++checks === 1 ? { available: true, arrivalStatus: 'late' } : { available: false },
    },
    lateModal: { open: async () => true },
  });
  assert.equal((await expired.begin({})).available, false);
  assert.equal(checks, 2);
});

test('reopened sessions reject new check-ins and checkout-only actions in the client', async () => {
  const { AttendancePolicy } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceController.js',
    { currentUser: {}, currentUserRole: 'student', formatEventTime: String }
  );
  const policy = new AttendancePolicy({});
  assert.equal(policy.evaluateCheckIn({ checkoutOnlyReopened: true }).available, false);
  assert.equal(
    policy.evaluateCheckIn({ checkoutOnlyReopened: true }).reason,
    'checkout-only-reopened'
  );
  let message;
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({
      showDashboardToast: (_title, text) => {
        message = text;
      },
    })
  );
  await StudentAttendanceController.prototype.checkOutAttendance.call({}, null, {
    checkoutOnlyReopened: true,
  });
  assert.match(message, /reopened for checkout only/);
});

function attendanceMocks(overrides = {}) {
  const mocks = {
    currentUser: { uid: 'student-1' },
    currentUserProfile: {},
    showDashboardToast: () => {},
    openView: () => {},
    isCheckoutAvailable: () => true,
    db: {},
    Timestamp: { now: () => new Date() },
    doc: (_, collection, id) => ({ collection, id }),
    getDocFromServer: async () => ({
      exists: () => true,
      data: () => ({ enabled: true, latitude: 14, longitude: 121, radiusMeters: 100 }),
    }),
    serverTimestamp: () => 'server-time',
    setDoc: async () => {},
    ...overrides,
  };
  mocks.writeBatch ||= () => {
    const writes = [];
    return {
      set: (...args) => writes.push(args),
      commit: async () => {
        for (const args of writes) await mocks.setDoc(...args);
      },
    };
  };
  return mocks;
}
const gridDocument = { querySelector: () => ({ addEventListener() {}, removeEventListener() {} }) };

test('submission preflight failure never writes and identifies the failing stage', async () => {
  const { AttendanceSubmissionService } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceSubmissionService.js'
  );
  let writes = 0;
  const service = new AttendanceSubmissionService({
    read: async () => {
      throw Object.assign(new Error('Denied'), { code: 'permission-denied' });
    },
    write: async () => writes++,
  });
  await assert.rejects(
    service.submit({ reference: { id: 'student_event' }, matches: () => false, payload: {} }),
    (error) => error.attendanceStage === 'preflight'
  );
  assert.equal(writes, 0);
  assert.equal(service.pending.size, 0);
  service.read = async () => ({ exists: () => false });
  service.write = async () => {
    throw Object.assign(new Error('Denied'), { code: 'permission-denied' });
  };
  await assert.rejects(
    service.submit({ reference: { id: 'student_event' }, matches: () => false, payload: {} }),
    (error) => error.attendanceStage === 'write'
  );
  assert.equal(service.pending.size, 0);
});

test('attendance policy rejects malformed, reversed and nonfinite window dates', async () => {
  const { AttendancePolicy } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceController.js',
    { currentUser: {}, currentUserRole: 'student', formatEventTime: (value) => value }
  );
  const policy = new AttendancePolicy({
    eventOpenDate: (event) => event.open,
    eventCheckInCloseDate: (event) => event.cutoff,
    eventCheckoutCloseDate: (event) => event.checkoutClose,
  });
  for (const event of [
    { open: new Date(NaN), cutoff: new Date(2000), checkoutClose: new Date(3000) },
    { open: new Date(3000), cutoff: new Date(2000), checkoutClose: new Date(4000) },
    { open: new Date(1000), cutoff: new Date(4000), checkoutClose: new Date(3000) },
    { open: new Date(1000), cutoff: new Date(500), checkoutClose: new Date(3000) },
  ])
    assert.equal(policy.evaluateCheckIn(event, new Date(2000)).reason, 'invalid-window');
});

test('invalid GPS cannot pass either geometry check and errors distinguish preflight from save', async () => {
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks(),
    { document: gridDocument }
  );
  const messages = [];
  const controller = new StudentAttendanceController({
    showError: (...args) => messages.push(args),
  });
  for (const coords of [
    { latitude: NaN, longitude: 121 },
    { latitude: 14, longitude: 181 },
    { latitude: 91, longitude: 121 },
    { latitude: '14', longitude: 121 },
  ]) {
    controller.getCurrentCheckInLocation = async () => ({ coords });
    await assert.rejects(
      controller.verifiedGeofenceLocation({ id: 'event' }),
      (error) => error.geofenceIssue === 'location'
    );
  }
  assert.match(
    controller.submissionErrorMessage({ code: 'permission-denied', attendanceStage: 'preflight' }),
    /before saving/
  );
  assert.match(
    controller.submissionErrorMessage({ code: 'permission-denied', attendanceStage: 'write' }),
    /save/
  );
  controller.showLocationError({ locationErrorCode: 3, message: 'GPS timed out' });
  assert.equal(messages.at(-1)[1], 'GPS timed out');
  controller.dispose();
});

test('attendance rules separate missing-document preflight from owner-scoped queries', () => {
  // Structural regression only; actual authorization must also be tested in the emulator.
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  const attendance = rules.slice(
    rules.indexOf('match /attendance/{attendanceId}'),
    rules.indexOf('match /corrections/{correctionId}')
  );
  assert.match(attendance, /allow get:/);
  assert.match(
    attendance,
    /exists\(\/databases\/\$\(database\)\/documents\/attendance\/\$\(attendanceId\)\)/
  );
  assert.match(attendance, /request.auth.uid.matches/);
  assert.match(attendance, /attendanceId.matches/);
  assert.match(
    attendance,
    /allow list: if canViewAttendanceReports\(\)\s*\|\| \(isStudent\(\) && resource.data.studentUid == request.auth.uid\)/
  );
});

const polygonArea = {
  enabled: true,
  type: 'polygon',
  vertices: [
    { latitude: 14, longitude: 121 },
    { latitude: 14, longitude: 121.001 },
    { latitude: 14.001, longitude: 121.001 },
    { latitude: 14.001, longitude: 121 },
  ],
};

test('circle legacy data and polygon boundaries share inside/outside checks', async () => {
  const { GeofenceBoundary } = await isolatedModule(
    'assets/js/controllers/location/GeofenceBoundary.js'
  );
  const circle = GeofenceBoundary.create({ latitude: 14, longitude: 121, radiusMeters: 100 });
  assert.equal(circle.evaluate({ latitude: 14, longitude: 121 }).inside, true);
  assert.equal(circle.evaluate({ latitude: 14.01, longitude: 121 }).inside, false);
  const polygon = GeofenceBoundary.create(polygonArea);
  assert.equal(polygon.evaluate({ latitude: 14.0005, longitude: 121.0005 }).inside, true);
  assert.equal(polygon.evaluate({ latitude: 14, longitude: 121 }).inside, true);
  assert.equal(polygon.evaluate({ latitude: 14.0005, longitude: 121.0011 }).inside, false);
  assert.equal(polygon.evaluate({ latitude: 14.0005, longitude: 121.0011 }, 20).inside, true);
  assert.equal(polygon.evaluate({ latitude: 14.0005, longitude: 121.002 }, 20).inside, false);
  assert.equal(
    GeofenceBoundary.create({
      ...polygonArea,
      vertices: [...polygonArea.vertices].reverse(),
    }).evaluate({ latitude: 14.0005, longitude: 121.0005 }).inside,
    true
  );
});

test('polygon rejects incomplete, duplicate, crossed, collinear and oversized boundaries', async () => {
  const { GeofenceBoundary } = await isolatedModule(
    'assets/js/controllers/location/GeofenceBoundary.js'
  );
  const v = polygonArea.vertices;
  for (const vertices of [
    v.slice(0, 2),
    [v[0], v[1], v[1], v[3]],
    [v[0], v[2], v[1], v[3]],
    [v[0], v[1], { latitude: 14, longitude: 121.002 }],
    Array(11).fill(v[0]),
    [v[0], v[1], { latitude: 15, longitude: 122 }],
    [v[0], v[1], { latitude: NaN, longitude: 121 }],
  ]) {
    assert.throws(() => GeofenceBoundary.create({ type: 'polygon', vertices }));
  }
  assert.throws(() => GeofenceBoundary.create({ type: 'unknown' }));
});

test('concave polygon excludes a point in its bounding box but outside its shape', async () => {
  const { GeofenceBoundary } = await isolatedModule(
    'assets/js/controllers/location/GeofenceBoundary.js'
  );
  const boundary = GeofenceBoundary.create({
    type: 'polygon',
    vertices: [
      { latitude: 14, longitude: 121 },
      { latitude: 14, longitude: 121.002 },
      { latitude: 14.001, longitude: 121.001 },
      { latitude: 14.002, longitude: 121.002 },
      { latitude: 14.002, longitude: 121 },
    ],
  });
  assert.equal(boundary.evaluate({ latitude: 14.001, longitude: 121.0018 }).inside, false);
  assert.equal(boundary.evaluate({ latitude: 14.001, longitude: 121.0005 }).inside, true);
});

test('circle supports 100 km but rejects larger radii, while polygon size limits stay unchanged', async () => {
  const { GeofenceBoundary, MAX_CIRCLE_RADIUS_METERS } = await isolatedModule(
    'assets/js/controllers/location/GeofenceBoundary.js'
  );
  assert.equal(MAX_CIRCLE_RADIUS_METERS, 100000);
  const boundary = GeofenceBoundary.create({
    type: 'circle',
    latitude: 10,
    longitude: 124,
    radiusMeters: 100000,
  });
  assert.equal(boundary.evaluate({ latitude: 10.8, longitude: 124 }).inside, true);
  assert.equal(boundary.evaluate({ latitude: 11, longitude: 124 }).inside, false);
  for (const radiusMeters of [100001, Infinity, NaN, 0, -1])
    assert.throws(
      () => GeofenceBoundary.create({ latitude: 10, longitude: 124, radiusMeters }),
      /valid center/
    );
  assert.throws(
    () =>
      GeofenceBoundary.create({
        type: 'polygon',
        vertices: [
          { latitude: 10, longitude: 124 },
          { latitude: 10.5, longitude: 124 },
          { latitude: 10.5, longitude: 124.5 },
        ],
      }),
    /10 km/
  );
});

test('event and manager editors round-trip the full 100 km circle without silently reducing it', async () => {
  for (const prefix of ['event', 'manager']) {
    const browser = fakeBrowser();
    const { GeofenceController } = await isolatedModule(
      'assets/js/controllers/location/GeofenceController.js',
      {},
      browser
    );
    const controller = new GeofenceController(prefix, { showToast() {} });
    controller.enabled.checked = true;
    controller.type.value = 'circle';
    controller.latitude.value = '10';
    controller.longitude.value = '124';
    controller.radius.value = '100000';
    assert.equal(controller.radius.max, '100000');
    assert.equal(controller.currentRadius(), 100000);
    assert.equal(controller.validate().radiusMeters, 100000);
    controller.radius.value = '100001';
    assert.throws(() => controller.validate(), /cannot exceed/);
    controller.type.value = 'polygon';
    controller.vertices = polygonArea.vertices;
    controller.closed = true;
    assert.equal(
      controller.validate().type,
      'polygon',
      'a stale circle radius must not affect polygon validation'
    );
    controller.dispose();
  }
});

test('student polygon verification uses capped accuracy and checks malformed boundaries before GPS', async () => {
  let area = polygonArea;
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({ getDocFromServer: async () => ({ exists: () => true, data: () => area }) }),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({});
  let gps = 0,
    longitude = 121.0005;
  controller.getCurrentCheckInLocation = async () => {
    gps++;
    return { timestamp: Date.now(), coords: { latitude: 14.0005, longitude, accuracy: 50 } };
  };
  assert.equal((await controller.verifiedGeofenceLocation({ id: 'event' })).distanceMeters, 0);
  longitude = 121.002;
  await assert.rejects(
    controller.verifiedGeofenceLocation({ id: 'event' }),
    (error) => error.geofenceIssue === 'outside' && error.boundaryType === 'polygon'
  );
  area = { ...polygonArea, vertices: polygonArea.vertices.slice(0, 2) };
  await assert.rejects(
    controller.verifiedGeofenceLocation({ id: 'event' }),
    (error) => error.geofenceIssue === 'configuration'
  );
  assert.equal(gps, 4);
  area = polygonArea;
  let samples = 0;
  controller.getCurrentCheckInLocation = async () => ({
    timestamp: Date.now(),
    coords:
      samples++ === 0
        ? { latitude: 14.0005, longitude: 121.002, accuracy: 100 }
        : { latitude: 14.0005, longitude: 121.0005, accuracy: 5 },
  });
  assert.equal((await controller.verifiedGeofenceLocation({ id: 'event' })).accuracy, 5);
  assert.equal(samples, 2);
  controller.dispose();
});

test('polygon editor requires closing, supports undo/clear, and round-trips saved shapes', async () => {
  const browser = fakeBrowser();
  const { GeofenceController } = await isolatedModule(
    'assets/js/controllers/location/GeofenceController.js',
    {},
    browser
  );
  const controller = new GeofenceController('event', { showToast() {} });
  controller.ensureMap = async () => ({ fitBounds() {} });
  controller.enabled.checked = true;
  controller.type.value = 'polygon';
  polygonArea.vertices.forEach((point) => controller.addVertex(point.latitude, point.longitude));
  assert.throws(() => controller.validate(), /Close/);
  controller.closePolygon();
  assert.equal(controller.validate().vertices.length, 4);
  controller.set(polygonArea);
  assert.equal(controller.type.value, 'polygon');
  assert.equal(controller.closed, true);
  assert.equal(controller.validate().vertices.length, 4);
  controller.undoLastPoint();
  assert.equal(controller.closed, false);
  assert.equal(controller.vertices.length, 3);
  assert.throws(() => controller.validate(), /Close/);
  controller.clearPolygon();
  assert.equal(controller.vertices.length, 0);
  assert.equal(controller.closeBoundary.disabled, true);
  controller.clear();
  assert.equal(controller.type.value, 'circle');
  assert.equal(controller.vertices.length, 0);
  controller.dispose();
  controller.dispose();
});

test('student geofence rejects missing configuration before requesting GPS', async () => {
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({
      getDocFromServer: async () => ({ exists: () => false, data: () => undefined }),
    }),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({});
  await assert.rejects(
    controller.verifiedGeofenceLocation({ id: 'event' }),
    (error) => error.geofenceIssue === 'configuration'
  );
});

test('student geofence accepts inside location and caps GPS allowance outside', async () => {
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks(),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({});
  controller.getCurrentCheckInLocation = async () => ({
    timestamp: Date.now(),
    coords: { latitude: 14, longitude: 121, accuracy: 5 },
  });
  assert.equal((await controller.verifiedGeofenceLocation({ id: 'event' })).distanceMeters, 0);
  controller.getCurrentCheckInLocation = async () => ({
    timestamp: Date.now(),
    coords: { latitude: 15, longitude: 121, accuracy: 50 },
  });
  await assert.rejects(
    controller.verifiedGeofenceLocation({ id: 'event' }),
    (error) => error.geofenceIssue === 'outside'
  );
});

test('attendance rejects stale/coarse GPS, retries an improving fix, and sends sample time only to the Worker', async () => {
  const writes = [],
    requests = [];
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({ setDoc: async (...args) => writes.push(args) }),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({});
  for (const sample of [
    { timestamp: Date.now(), coords: { latitude: 14, longitude: 121, accuracy: 500 } },
    { timestamp: Date.now() - 31000, coords: { latitude: 14, longitude: 121, accuracy: 1 } },
    { timestamp: Date.now(), coords: { latitude: 14, longitude: 121 } },
  ]) {
    let calls = 0;
    controller.getCurrentCheckInLocation = async () => {
      calls++;
      return sample;
    };
    await assert.rejects(controller.verifiedGeofenceLocation({ id: 'event' }), /administrator.*QR/);
    assert.equal(calls, 3, 'GPS retries are bounded and do not perform more boundary reads');
  }
  let calls = 0;
  const sampledAt = Date.now();
  controller.getCurrentCheckInLocation = async () => ({
    timestamp: sampledAt,
    coords: { latitude: 14, longitude: 121, accuracy: calls++ ? 5.25 : 500 },
  });
  const location = await controller.verifiedGeofenceLocation({ id: 'event' });
  assert.equal(calls, 2);
  assert.equal(location.accuracy, 5.25);
  controller.securityApi = { call: async (...args) => requests.push(args) };
  const reference = { id: 'student-1_event' },
    payload = { eventId: 'event', checkInLocation: location };
  await controller.submission.write(reference, payload, {});
  assert.equal(requests[0][2].sampledAt, sampledAt);
  assert.equal(requests[0][2].location, location);
  assert.equal(writes[0][1].checkInLocation, location);
  assert.equal(Object.hasOwn(location, 'timestamp'), false);
  assert.equal(Object.hasOwn(payload, 'sampledAt'), false);
  controller.dispose();
});

test('checkout rejects a closed window without writing any record', async () => {
  let writes = 0;
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({ isCheckoutAvailable: () => false, setDoc: async () => writes++ }),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({});
  await controller.checkOutAttendance({ eventId: 'event' }, {}, { disabled: false });
  assert.equal(writes, 0);
});

test('checkout preserves record identity and verifies the server acknowledgement', async () => {
  const writes = [];
  const publications = [];
  const messages = [];
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({
      setDoc: async (...args) => writes.push(args),
      getDocFromServer: async () => ({
        exists: () => true,
        id: 'student-1_event',
        data: () => ({
          studentUid: 'student-1',
          eventId: 'event',
          checkedInAt: 'original-time',
          status: writes.length ? 'completed' : 'checked-in',
          ...(writes.length ? { checkedOutAt: 'server-time' } : {}),
        }),
      }),
      showDashboardToast: (title) => messages.push(title),
    }),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({
    bridge: { publish: (...args) => publications.push(args) },
  });
  await controller.checkOutAttendance({ eventId: 'event' }, {}, { disabled: false });
  assert.equal(writes[0][0].id, 'student-1_event');
  assert.equal(writes[0][1].status, 'completed');
  assert.equal(writes[0][2].merge, true);
  assert.equal(publications.length, 1);
  assert.equal(messages.at(-1), 'Checkout recorded');
});

test('checkout refuses missing, foreign or invalid server check-ins without writing', async () => {
  let saved = null,
    writes = 0;
  const messages = [];
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({
      getDocFromServer: async () => ({ exists: () => saved !== null, data: () => saved }),
      setDoc: async () => writes++,
      showDashboardToast: (_, message) => messages.push(message),
    }),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({});
  const valid = {
    studentUid: 'student-1',
    eventId: 'event',
    status: 'checked-in',
    checkedInAt: 'original-time',
  };
  for (const candidate of [
    null,
    { ...valid, studentUid: 'other' },
    { ...valid, eventId: 'other' },
    { ...valid, status: 'invalid' },
    { ...valid, checkedInAt: null },
  ]) {
    saved = candidate;
    const button = { disabled: false };
    await controller.checkOutAttendance({ eventId: 'event' }, {}, button);
    assert.equal(button.disabled, false);
    assert.match(messages.at(-1), /saved check-in is required/);
  }
  assert.equal(writes, 0);
  assert.equal(controller.checkoutBusy.size, 0);
  controller.dispose();
});

test('already completed checkout retry preserves its timestamp without another write', async () => {
  let writes = 0,
    publications = 0;
  const saved = {
    studentUid: 'student-1',
    eventId: 'event',
    status: 'completed',
    checkedInAt: 'original-in',
    checkedOutAt: 'original-out',
  };
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({
      getDocFromServer: async () => ({
        exists: () => true,
        id: 'student-1_event',
        data: () => saved,
      }),
      setDoc: async () => writes++,
    }),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({
    bridge: {
      publish: (_, data) => {
        publications++;
        assert.equal(data.checkedOutAt, 'original-out');
      },
    },
  });
  await controller.checkOutAttendance({ eventId: 'event' }, {}, { disabled: false });
  assert.equal(writes, 0);
  assert.equal(publications, 1);
  controller.dispose();
});

test('checkout rule validates only allowed patch fields and preserves original check-in', () => {
  // Structural regression; run equivalent positive/negative cases in the emulator.
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  const checkout = rules.slice(
    rules.indexOf('function studentCanCheckOut('),
    rules.indexOf('// A correction and its immutable')
  );
  assert.match(checkout, /attendanceId == request.auth.uid \+ "_" \+ previous.eventId/);
  assert.match(checkout, /previous.checkedInAt is timestamp/);
  assert.match(checkout, /data.checkedOutAt == request.time/);
  assert.match(checkout, /request.time >= event.closeAt && request.time <= event.checkOutClosesAt/);
  assert.match(
    checkout,
    /affectedKeys\(\).hasOnly\(\["checkOutLocation", "checkedOutAt", "status"\]\)/
  );
  assert.match(checkout, /validLocation\(data.checkOutLocation\)/);
  assert.match(
    rules,
    /\|\| studentCanCheckOut\(attendanceId, request.resource.data, resource.data\)/
  );
});

for (const arrivalStatus of ['present', 'late']) {
  test(`check-in saves ${arrivalStatus} with server timestamps and verifies its acknowledgement`, async () => {
    const writes = [];
    const publications = [];
    const messages = [];
    const record = {
      studentUid: 'student-1',
      eventId: 'event',
      status: 'checked-in',
      arrivalStatus,
      checkedInAt: 'server-time',
    };
    const { StudentAttendanceController } = await isolatedModule(
      'assets/js/controllers/attendance/StudentAttendanceController.js',
      attendanceMocks({
        setDoc: async (...args) => writes.push(args),
        getDocFromCache: async () => ({
          id: 'student-1_event',
          exists: () => true,
          metadata: { hasPendingWrites: false },
          data: () => record,
        }),
        getDocFromServer: async (reference) => ({
          id: reference.id,
          exists: () => reference.collection === 'faceRegistrations' || writes.length > 0,
          data: () =>
            reference.collection === 'faceRegistrations' ? { registered: true } : record,
        }),
        showDashboardToast: (title) => messages.push(title),
      }),
      { document: gridDocument }
    );
    const controller = new StudentAttendanceController({
      getState: () => ({ events: [{ id: 'event' }], attendance: [] }),
      setFaceRegistration() {},
      checkIn: { begin: async () => ({ available: true, arrivalStatus }) },
      bridge: { publish: (...args) => publications.push(args) },
    });
    const button = { dataset: { attendEvent: 'event' }, disabled: false };
    await controller.handleEventClick({
      target: { closest: (selector) => (selector === '[data-attend-event]' ? button : null) },
    });
    assert.equal(writes.length, 2);
    assert.equal(writes[1][0].collection, 'attendancePushOutbox');
    assert.equal(writes[1][1].method, 'student_button');
    assert.equal(writes[0][0].id, 'student-1_event');
    assert.equal(writes[0][1].arrivalStatus, arrivalStatus);
    assert.equal(writes[0][1].checkedInAt, 'server-time');
    assert.equal(publications.length, 1);
    assert.equal(
      messages.at(-1),
      arrivalStatus === 'late' ? 'Late attendance recorded' : 'Attendance recorded'
    );
  });
}

test('unregistered face blocks check-in without writing attendance', async () => {
  let writes = 0;
  const errors = [];
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({
      setDoc: async () => writes++,
      getDocFromServer: async () => ({ data: () => ({ registered: false }) }),
    }),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({
    getState: () => ({ events: [{ id: 'event' }], attendance: [] }),
    setFaceRegistration() {},
    showError: (title) => errors.push(title),
  });
  const button = { dataset: { attendEvent: 'event' } };
  await controller.handleEventClick({
    target: { closest: (selector) => (selector === '[data-attend-event]' ? button : null) },
  });
  assert.equal(writes, 0);
  assert.equal(errors[0], 'Facial recognition required');
});

test('geofence editor rejects blank coordinates instead of silently saving 0,0', async () => {
  const elements = new Map();
  const document = {
    querySelector: (selector) => {
      if (!elements.has(selector))
        elements.set(selector, {
          value: '',
          checked: false,
          addEventListener() {},
          closest() {
            return this;
          },
          insertAdjacentHTML() {},
        });
      return elements.get(selector);
    },
  };
  const { GeofenceController } = await isolatedModule(
    'assets/js/controllers/location/GeofenceController.js',
    {},
    { document }
  );
  const controller = new GeofenceController('event', { showToast() {} });
  controller.enabled.checked = true;
  assert.equal(Number.isNaN(controller.value().latitude), true);
  assert.equal(Number.isNaN(controller.value().longitude), true);
});

test('lazy map asset failures can be retried', async () => {
  const pending = [];
  const window = {};
  const document = {
    createElement: () => ({ remove() {} }),
    head: { append: (element) => pending.push(element) },
  };
  const { loadLeaflet } = await isolatedModule(
    'assets/js/controllers/location/GeofenceController.js',
    {},
    { document, window }
  );
  const first = loadLeaflet();
  assert.equal(loadLeaflet(), first);
  assert.equal(pending.length, 2);
  pending[0].onload();
  pending[1].onerror();
  await assert.rejects(first);
  const retry = loadLeaflet();
  assert.equal(pending.length, 4);
  window.L = {};
  pending[2].onload();
  pending[3].onload();
  await retry;
});

test('concurrent map requests initialize one map per editor', async () => {
  let mapCount = 0;
  const assets = [];
  const nodes = new Map();
  const map = {
    setView() {
      return this;
    },
    on() {},
  };
  const window = {
    L: {
      map: () => {
        mapCount++;
        return map;
      },
      tileLayer: () => ({ addTo() {} }),
    },
  };
  const document = {
    querySelector: (selector) => {
      if (!nodes.has(selector))
        nodes.set(selector, {
          addEventListener() {},
          closest() {
            return this;
          },
          insertAdjacentHTML() {},
        });
      return nodes.get(selector);
    },
    createElement: () => ({}),
    head: { append: (element) => assets.push(element) },
  };
  const { GeofenceController } = await isolatedModule(
    'assets/js/controllers/location/GeofenceController.js',
    {},
    { document, window }
  );
  const controller = new GeofenceController('event', { showToast() {} });
  const first = controller.ensureMap();
  const second = controller.ensureMap();
  assets[0].onload();
  await Promise.all([first, second]);
  assert.equal(mapCount, 1);
});

function fakeBrowser() {
  const nodes = new Map();
  const listeners = new Map();
  const element = (selector) => {
    if (!nodes.has(selector)) {
      const handlers = new Map();
      const node = {
        handlers,
        value: '',
        checked: false,
        hidden: true,
        disabled: false,
        dataset: {},
        style: {},
        textContent: '',
        innerHTML: '',
        classList: { add() {}, remove() {}, toggle() {} },
        addEventListener(type, callback) {
          if (!handlers.has(type)) handlers.set(type, new Set());
          handlers.get(type).add(callback);
        },
        removeEventListener(type, callback) {
          handlers.get(type)?.delete(callback);
        },
        async emit(type, event = {}) {
          for (const callback of handlers.get(type) || []) await callback(event);
        },
        insertAdjacentHTML() {},
        setAttribute() {},
        removeAttribute() {},
        toggleAttribute() {},
        focus() {},
        reset() {},
        remove() {},
        closest: () => node,
        querySelector: (child) => element(child),
        querySelectorAll: (child) =>
          child === 'th' ? [element('th0'), element('th1'), element('th2'), element('th3')] : [],
      };
      node.children = [];
      node.append = (child) => node.children.push(child);
      node.replaceChildren = (...children) => {
        node.children = children;
      };
      nodes.set(selector, node);
    }
    return nodes.get(selector);
  };
  const document = {
    querySelector: element,
    querySelectorAll: () => [],
    body: element('body'),
    addEventListener() {},
    removeEventListener() {},
  };
  let created = 0;
  document.createElement = () => element(`created-${++created}`);
  const window = {
    addEventListener: (name, callback) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(callback);
    },
    removeEventListener: (name, callback) => listeners.get(name)?.delete(callback),
    emit: (viewName) => {
      for (const callback of listeners.get('presence:viewchange') || [])
        callback({ detail: { viewName } });
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  };
  return { document, window, sessionStorage: { getItem: () => null, setItem() {} } };
}

test('fine dropdown is student-specific, clears stale future selection, and preserves only an existing assignment', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  shared.escapeHtml = String;
  const browser = fakeBrowser();
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  const dashboard = new AdminDashboard(browser);
  for (const name of ['fineStudent', 'fineEvent', 'fineStudentSearch', 'fineStudentSearchResults'])
    dashboard[name] = browser.document.querySelector('#' + name);
  dashboard.students = [
    { uid: 'one', accountId: '1' },
    { uid: 'two', accountId: '2' },
  ];
  dashboard.events = [{ id: 'future', name: 'Future' }];
  dashboard.attendance = [];
  dashboard.fines = [];
  dashboard.fineEligibility = {
    candidates: (student) => (student?.uid === 'one' ? [{ id: 'absent', name: 'Missed' }] : []),
  };
  dashboard.fineStudent.value = 'one';
  dashboard.fineEvent.value = 'future';
  dashboard.renderFineOptions();
  assert.ok(!dashboard.fineEvent.innerHTML.includes('Future'));
  assert.equal(dashboard.fineEvent.value, '');
  assert.ok(dashboard.fineEvent.innerHTML.includes('Missed'));
  dashboard.fineStudent.value = 'two';
  dashboard.attendanceConfirmed = true;
  dashboard.renderFineOptions();
  assert.ok(dashboard.fineEvent.innerHTML.includes('No confirmed missed events'));
  dashboard.fines = [
    { id: 'fine', studentUid: 'two', eventId: 'historical', eventName: 'Historical' },
  ];
  browser.document.querySelector('#editingFineId').value = 'fine';
  dashboard.fineEvent.value = 'historical';
  dashboard.renderFineOptions();
  assert.equal(dashboard.fineEvent.value, 'historical');
  dashboard.fineStudent.value = 'one';
  dashboard.renderFineOptions();
  assert.ok(dashboard.fineEvent.innerHTML.includes('Historical'));
  assert.equal(dashboard.fineStudent.value, 'two');
  assert.equal(dashboard.fineStudent.disabled, true);
  assert.equal(dashboard.fineEvent.disabled, true);
  assert.equal(dashboard.fineStudentSearch.disabled, true);
});

test('fine submission blocks duplicate clicks during server verification and unlocks after failure', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    fakeBrowser()
  );
  const dashboard = new AdminDashboard(fakeBrowser());
  let finish,
    calls = 0;
  dashboard.submitFine = () => {
    calls++;
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  const event = { preventDefault() {} };
  const first = dashboard.handleFineFormSubmit(event);
  await dashboard.handleFineFormSubmit(event);
  assert.equal(calls, 1);
  finish();
  await first;
  assert.equal(dashboard.fineAssignmentPending, false);
  dashboard.submitFine = async () => {
    throw Error('offline');
  };
  await assert.rejects(dashboard.handleFineFormSubmit(event), /offline/);
  assert.equal(dashboard.fineAssignmentPending, false);
});

for (const role of ['Student', 'Admin']) {
  test(`${role} dashboard initializes and disposes its view subscriptions`, async () => {
    const sharedSource = fs.readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8');
    const names = sharedSource
      .match(/export\s*\{([^}]+)\}/)[1]
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean);
    const shared = Object.fromEntries(names.map((name) => [name, () => '']));
    const active = new Map();
    const started = [];
    Object.assign(shared, {
      currentUser: { uid: 'student-1', email: 'test@example.com' },
      currentUserProfile: {},
      currentUserRole: role === 'Student' ? 'student' : 'super_admin',
      activeView: 'dashboard',
      ASSIGNABLE_ROLE_LABELS: {},
      sessionState: {},
      db: {},
      collection: (_, name) => name,
      doc: (_, name, id) => `${name}/${id}`,
      query: (value) => value,
      onAuthStateChanged: () => () => {},
      onSnapshot: (reference, optionsOrCallback, next) => {
        const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : next;
        started.push(reference);
        active.set(reference, callback);
        return () => active.delete(reference);
      },
      setDoc: async () => {},
      createDeviceSessionToken: () => 'test-session',
      FineModalController: class {},
      Timestamp: { now: () => new Date(), fromMillis: (value) => new Date(value) },
    });
    if (role === 'Student') {
      shared.where = (field, operation, value) => ({ field, operation, value });
      shared.query = (value, ...filters) =>
        value === 'events'
          ? filters.some(
              (filter) =>
                filter?.field === 'checkOutClosesAt' &&
                filter.operation === '>=' &&
                Number.isFinite(+filter.value)
            )
            ? 'events-current'
            : 'events-history'
          : value;
    }
    const browser = fakeBrowser();
    const module = await isolatedModule(
      `assets/js/${role.toLowerCase()}/${role}Dashboard.js`,
      shared,
      browser
    );
    const dashboard = new module[`${role}Dashboard`]();
    dashboard.initialize();
    const initialSubscriptions = started.length;
    dashboard.initialize();
    assert.equal(started.length, initialSubscriptions);
    browser.window.emit('dashboard');
    if (role === 'Admin') {
      assert.equal(active.has('presenceSessions'), false);
      assert.equal(active.has('faceRegistrations'), false);
      browser.window.emit('modify-students');
      assert.equal(active.has('presenceSessions'), true);
      assert.equal(active.has('faceRegistrations'), true);
      browser.window.emit('dashboard');
      assert.equal(active.has('presenceSessions'), false);
      browser.window.emit('geofence');
      assert.equal(active.has('students'), false); // D1 directory does not retain a whole-roster listener.
      browser.window.emit('create');
      assert.equal(active.has('students'), true);
      browser.window.emit('modify-events');
      assert.equal(active.has('students'), false);
      browser.window.emit('past-events');
      assert.equal(active.has('students'), false);
      const queued = new Map();
      let token = 0,
        filtered = 0;
      browser.window.setTimeout = (handler, delay) => {
        assert.equal(delay, 200);
        queued.set(++token, handler);
        return token;
      };
      browser.window.clearTimeout = (id) => queued.delete(id);
      dashboard.resetStudentDirectoryPage = () => filtered++;
      await dashboard.studentSearch.emit('input');
      await dashboard.studentSearch.emit('input');
      assert.equal(queued.size, 1);
      assert.equal(filtered, 0);
      [...queued.values()][0]();
      assert.equal(filtered, 1);
    } else {
      assert.equal(active.has('dismissedHistory'), false);
      browser.window.emit('history');
      assert.equal(active.has('dismissedHistory'), true);
      browser.window.emit('dashboard');
      assert.equal(active.has('dismissedHistory'), false);
      browser.window.emit('surveys');
      assert.equal(active.has('events-current'), true);
      assert.equal(active.has('events-history'), false);
      assert.equal(active.has('attendance'), true);
      browser.window.emit('attendance-qr');
      assert.equal(active.has('events-current'), true);
      assert.equal(active.has('events-history'), false);
      browser.window.emit('attendances');
      assert.equal(active.has('events-history'), true);
      assert.equal(active.has('events-current'), false);
      assert.equal(active.has('attendance'), true);
      browser.document.hidden = true;
      dashboard.subscriptions.setVisible(false);
      assert.equal(active.has('events-history'), false);
      assert.equal(active.has('attendance'), false);
      browser.document.hidden = false;
      dashboard.subscriptions.setVisible(true);
      assert.equal(active.has('events-history'), true);
      assert.equal(active.has('attendance'), true);
      const grid = browser.document.querySelector('#studentEventGrid');
      let markup = '',
        writes = 0;
      Object.defineProperty(grid, 'innerHTML', {
        get: () => markup,
        set: (value) => {
          markup = value;
          writes++;
        },
      });
      browser.window.emit('events');
      dashboard.renderEvents();
      dashboard.renderEvents();
      assert.equal(writes, 1, 'unchanged event markup should retain existing elements');
      browser.window.emit('profile');
      dashboard.renderEvents();
      dashboard.renderMyAttendances();
      assert.equal(writes, 1, 'hidden event screen must not render');
    }
    assert.ok(started.length > 0);
    dashboard.dispose();
    assert.equal(active.size, 0);
  });
}

test('controller scope cleans listeners, mounted elements and every cleanup even on failure', async () => {
  const { ControllerScope } = await isolatedModule('assets/js/core/shared/ControllerScope.js');
  const scope = new ControllerScope();
  const browser = fakeBrowser();
  const target = browser.document.querySelector('#scope');
  scope.initialize();
  assert.equal(scope.initialize(), false);
  let clicks = 0,
    removed = 0,
    cleaned = 0;
  scope.listen(target, 'click', () => clicks++);
  await target.emit('click');
  assert.equal(clicks, 1);
  const container = {
    childNodes: [],
    insertAdjacentHTML() {
      this.childNodes.push({
        remove() {
          removed++;
        },
      });
    },
  };
  scope.mount(container, 'beforeend', '<p>Owned content</p>');
  scope.addCleanup(() => cleaned++);
  scope.addCleanup(() => {
    throw Error('failed cleanup');
  });
  assert.throws(() => scope.dispose(), /failed cleanup/);
  await target.emit('click');
  assert.equal(clicks, 1);
  assert.equal(removed, 1);
  assert.equal(cleaned, 1);
  scope.dispose();
  assert.equal(scope.initialize(), true);
  scope.dispose();
});

test('dashboard session service verifies each role and discards late authentication work', async () => {
  const { DashboardSessionService } = await isolatedModule(
    'assets/js/controllers/dashboard/DashboardSessionService.js'
  );
  let unsubscribed = 0,
    published = 0,
    callback,
    resolveProfile;
  const user = { uid: 'student', email: 'student@test.local' };
  const service = new DashboardSessionService({
    auth: {},
    dashboardRole: 'admin',
    superAdminUid: 'owner',
    subscribe: (_, next) => {
      callback = next;
      return () => unsubscribed++;
    },
    loadStudent: () =>
      new Promise((resolve) => {
        resolveProfile = resolve;
      }),
    onState: () => published++,
  });
  const waiting = service.waitForUser();
  callback(user);
  assert.equal(await waiting, user);
  assert.equal(unsubscribed, 1);
  const verification = service.verifyRole(user);
  service.dispose();
  resolveProfile({ data: () => ({ role: 'head_admin', active: true }), exists: () => true });
  assert.equal(await verification, false);
  assert.equal(published, 0);
  const pending = service.waitForUser();
  service.dispose();
  assert.equal(await pending, null);
  assert.equal(unsubscribed, 2);
  for (const role of [
    'student',
    'student_manager',
    'attendance_admin',
    'head_admin',
    'viewer',
    'unknown',
  ]) {
    service.loadStudent = async () => ({
      data: () => ({ role, active: true }),
      exists: () => true,
    });
    service.dashboardRole = 'admin';
    assert.equal(
      await service.verifyRole(user),
      ['student_manager', 'attendance_admin', 'head_admin'].includes(role)
    );
    service.dashboardRole = 'student';
    assert.equal(await service.verifyRole(user), ['student', 'viewer'].includes(role));
  }
  service.loadStudent = () => {
    throw Error('super admin must not need a student record');
  };
  service.dashboardRole = 'admin';
  assert.equal(
    await service.verifyRole({
      uid: 'owner',
      email: 'owner@test.local',
      getIdTokenResult: async () => ({ claims: { superAdmin: true } }),
    }),
    true
  );
  assert.equal(
    await service.verifyRole({
      uid: 'owner',
      email: 'changed@example.test',
      getIdTokenResult: async () => ({ claims: { superAdmin: true } }),
    }),
    true
  );
  service.loadStudent = async () => ({
    exists: () => true,
    data: () => ({ active: true, role: 'student' }),
  });
  assert.equal(await service.verifyRole({ uid: 'impostor', email: 'owner@test.local' }), false);
  service.loadStudent = async () => ({
    exists: () => true,
    data: () => ({ active: false, role: 'head_admin' }),
  });
  assert.equal(await service.verifyRole(user), false);
  service.loadStudent = async () => ({
    exists: () => true,
    data: () => ({ active: true, role: 'super_admin' }),
  });
  assert.equal(await service.verifyRole(user), false);
});

test('face registration service preserves authenticated upload/reset payloads and polls acknowledgement', async () => {
  const { FaceRegistrationService } = await isolatedModule(
    'assets/js/controllers/accounts/FaceRegistrationService.js'
  );
  const requests = [];
  let now = 0,
    reads = 0;
  const service = new FaceRegistrationService({
    endpoint: 'https://example.test/upload',
    getUser: () => ({ getIdToken: async () => 'test-token' }),
    fetch: async (url, request) =>
      requests.push({ url, ...request, body: JSON.parse(request.body) }),
    now: () => now,
    delay: async (ms) => {
      now += ms;
    },
    loadRegistration: async () => ({ exists: () => ++reads > 1 }),
  });
  await service.upload('test-photo', {
    firstName: 'Test',
    lastName: 'Student',
    accountId: 'ID-1',
    section: '2A',
  });
  await service.reset('student');
  assert.equal(requests[0].mode, 'no-cors');
  assert.equal(requests[0].body.idToken, 'test-token');
  assert.equal(requests[0].body.studentName, 'Test Student');
  assert.equal(requests[1].body.action, 'reset');
  assert.equal(requests[1].body.studentUid, 'student');
  assert.ok(await service.waitForRegistration('student', true));
  assert.equal(now, 800);
  service.loadRegistration = async () => ({ exists: () => false });
  assert.equal(await service.waitForRegistration('student', true, 1600), null);
  service.endpoint = '';
  await assert.rejects(service.reset('student'), /not configured/);
});

test('face upload and reset retain the browser fetch receiver', async () => {
  const requests = [];
  const { FaceRegistrationService } = await isolatedModule(
    'assets/js/controllers/accounts/FaceRegistrationService.js',
    {},
    {
      browserReceiver: true,
      fetch: function (url, request) {
        if (this?.browserReceiver !== true) throw new TypeError('Illegal invocation');
        requests.push({ url, ...request, body: JSON.parse(request.body) });
        return Promise.resolve({});
      },
    }
  );
  const service = new FaceRegistrationService({
    endpoint: 'https://example.test/upload',
    getUser: () => ({ getIdToken: async () => 'test-token' }),
    loadRegistration: async () => ({ exists: () => false }),
  });
  await service.reset('student');
  await service.upload('test-photo', { accountId: 'ID-1' });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].body.action, 'reset');
  assert.equal(requests[0].body.studentUid, 'student');
  assert.equal(requests[1].body.imageDataUrl, 'test-photo');
  assert.equal(requests[0].body.idToken, 'test-token');
  assert.equal(requests[0].mode, 'no-cors');
});

test('face service bounds stalled sign-in, Drive requests and Firebase acknowledgement reads', async () => {
  const { FaceRegistrationService } = await isolatedModule(
    'assets/js/controllers/accounts/FaceRegistrationService.js'
  );
  const pending = () => new Promise(() => {});
  const service = new FaceRegistrationService({
    endpoint: 'https://example.test/upload',
    getUser: () => ({ getIdToken: pending }),
    fetch: pending,
    loadRegistration: pending,
    requestTimeoutMs: 10,
  });
  await assert.rejects(service.reset('student'), /Sign-in verification timed out/);
  service.getUser = () => ({ getIdToken: async () => 'token' });
  await assert.rejects(service.reset('student'), /request was not confirmed/);
  await assert.rejects(
    service.waitForRegistration('student', false, 10),
    /status could not be confirmed/
  );
});

test('face reset passes explicit recovery and reads only its matching request error', async () => {
  const { FaceRegistrationService } = await isolatedModule(
    'assets/js/controllers/accounts/FaceRegistrationService.js'
  );
  const requests = [],
    resultIds = [];
  const service = new FaceRegistrationService({
    endpoint: 'https://example.test/upload',
    getUser: () => ({ getIdToken: async () => 'token' }),
    createRequestId: () => 'request-1234567890',
    fetch: async (_, options) => requests.push(JSON.parse(options.body)),
    loadRegistration: async () => ({ exists: () => true }),
    loadResetResult: async (id) => {
      resultIds.push(id);
      return {
        exists: () => true,
        data: () => ({ status: 'failed', error: 'Drive access failed (403)' }),
      };
    },
  });
  await service.reset('student', {
    recoverMissing: true,
    recoveryReason: 'Verified the original photo was removed',
  });
  assert.equal(requests[0].recoverMissing, true);
  assert.equal(requests[0].requestId, 'request-1234567890');
  await assert.rejects(
    service.waitForRegistration('student', false),
    /Drive access failed \(403\)/
  );
  assert.deepEqual(resultIds, ['request-1234567890']);
});

test('admin reset restores the button after failures and ignores duplicate clicks', async () => {
  const sharedSource = fs.readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8');
  const names = sharedSource
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  const browser = fakeBrowser();
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  const dashboard = new AdminDashboard(browser);
  dashboard.can = () => true;
  dashboard.selectedFaceResetStudent = { uid: 'student' };
  let finish,
    calls = 0;
  dashboard.resetStudentFaceRegistration = () => {
    calls++;
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  const button = browser.document.querySelector('#confirmResetFace');
  const first = dashboard.handleConfirmResetFaceClick();
  await dashboard.handleConfirmResetFaceClick();
  assert.equal(calls, 1);
  assert.equal(button.disabled, true);
  finish(false);
  await first;
  assert.equal(button.disabled, false);
  assert.equal(dashboard.faceResetPending, false);
  dashboard.resetStudentFaceRegistration = async () => {
    throw new Error('offline');
  };
  await dashboard.handleConfirmResetFaceClick();
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Reset face registration');
});

test('confirmed face reset does not await notification delivery', async () => {
  const sharedSource = fs.readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8');
  const names = sharedSource
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  Object.assign(shared, {
    resetFacePhotoInDrive: async () => {},
    waitForFaceRegistration: async () => ({}),
    createNotification: () => new Promise(() => {}),
  });
  const browser = fakeBrowser();
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  const dashboard = new AdminDashboard(browser);
  dashboard.can = () => true;
  dashboard.faceRegistrationsByUid = new Map([['student', { registered: true }]]);
  const invalidations = [];
  dashboard.faceEnrollmentReview = { invalidate: (...args) => invalidations.push(args) };
  dashboard.notifyRoles = () => new Promise(() => {});
  assert.equal(await dashboard.resetStudentFaceRegistration({ uid: 'student' }), true);
  assert.deepEqual(
    invalidations,
    [['student', true]],
    'reset invalidates any retained photo before sending the request'
  );
});

test('notification creation service keeps role/category policy and server timestamps', async () => {
  const { NotificationService } = await isolatedModule(
    'assets/js/controllers/notifications/NotificationService.js'
  );
  const saved = [];
  const service = new NotificationService({
    getSession: () => ({ user: { uid: 'student' }, role: 'student' }),
    canReceive: (_, category) => category === 'attendance',
    save: async (record) => saved.push(record),
    serverTimestamp: () => 'server',
  });
  assert.equal(await service.create({ recipientUid: 'student', category: 'system' }), null);
  assert.equal(saved.length, 0);
  await service.create({ recipientUid: 'student', category: 'attendance', title: 'Test' });
  assert.equal(saved[0].read, false);
  assert.equal(saved[0].createdAt, 'server');
  assert.equal(saved[0].targetView, 'dashboard');
});

test('notification center initializes once, unsubscribes on dispose and ignores late callbacks', async () => {
  const browser = fakeBrowser();
  let subscribed = 0,
    stopped = 0,
    callback,
    failure;
  const shared = {
    db: {},
    currentUser: { uid: 'student' },
    currentUserRole: 'student',
    dashboardRole: 'student',
    escapeHtml: String,
    formatNotificationTime: () => '',
    query: (x) => x,
    collection: () => 'notifications',
    where() {},
    onSnapshot: (_, next, error) => {
      subscribed++;
      callback = next;
      failure = error;
      return () => stopped++;
    },
    setDoc() {},
    doc() {},
    serverTimestamp() {},
    writeBatch() {},
    showDashboardToast() {},
    openView() {},
    canReceiveNotification: () => true,
  };
  const { NotificationCenterController } = await isolatedModule(
    'assets/js/controllers/notifications/NotificationCenterController.js',
    shared,
    browser
  );
  const controller = new NotificationCenterController(browser);
  controller.initialize();
  controller.initialize();
  assert.equal(subscribed, 1);
  callback({ docs: [{ id: 'one', data: () => ({ title: 'Saved', category: 'attendance' }) }] });
  assert.equal(controller.notificationRecords.length, 1);
  controller.dispose();
  assert.equal(stopped, 1);
  callback({ docs: [] });
  failure({ code: 'offline' });
  controller.subscribeToNotifications();
  assert.equal(subscribed, 1);
  assert.equal(controller.notificationRecords.length, 1);
  assert.equal(browser.document.querySelector('#notificationBell').handlers.get('click').size, 0);
});

test('notifications reuse visibility subscriptions, back off transient failures and stop permission retries', async () => {
  const browser = fakeBrowser();
  let subscribed = 0,
    failure;
  const timers = new Map();
  let sequence = 0;
  browser.window.setTimeout = (fn, delay) => {
    timers.set(++sequence, { fn, delay });
    return sequence;
  };
  browser.window.clearTimeout = (id) => timers.delete(id);
  const shared = {
    db: {},
    currentUser: { uid: 's' },
    currentUserRole: 'student',
    dashboardRole: 'student',
    escapeHtml: String,
    formatNotificationTime: () => '',
    query: (x) => x,
    collection: () => 'notifications',
    where() {},
    onSnapshot: (_, next, error) => {
      subscribed++;
      failure = error;
      return () => {};
    },
    setDoc() {},
    doc() {},
    serverTimestamp() {},
    writeBatch() {},
    showDashboardToast() {},
    openView() {},
    canReceiveNotification: () => true,
  };
  const { NotificationCenterController } = await isolatedModule(
    'assets/js/controllers/notifications/NotificationCenterController.js',
    shared,
    browser
  );
  const controller = new NotificationCenterController(browser);
  controller.initialize();
  controller.subscribeToNotifications();
  assert.equal(subscribed, 1);
  failure({ code: 'unavailable' });
  assert.equal([...timers.values()][0].delay, 15000);
  const [id, timer] = [...timers.entries()][0];
  timers.delete(id);
  timer.fn();
  assert.equal(subscribed, 2);
  failure({ code: 'unavailable' });
  assert.equal([...timers.values()][0].delay, 30000);
  const [nextId, next] = [...timers.entries()][0];
  timers.delete(nextId);
  next.fn();
  failure({ code: 'permission-denied' });
  assert.equal(timers.size, 0);
  controller.subscribeToNotifications();
  assert.equal(subscribed, 3);
  controller.dispose();
});

test('notifications pause during password renewal and ignore stale failures before resuming', async () => {
  const browser = fakeBrowser();
  let subscribed = 0,
    stopped = 0,
    callback,
    failure;
  const events = new Map();
  browser.window.addEventListener = (name, fn) => events.set(name, fn);
  browser.window.removeEventListener = (name) => events.delete(name);
  browser.window.emit = (name) => events.get(name)?.({});
  const shared = {
    db: {},
    currentUser: { uid: 'student' },
    currentUserRole: 'student',
    dashboardRole: 'student',
    escapeHtml: String,
    formatNotificationTime: () => '',
    query: (x) => x,
    collection: () => 'notifications',
    where() {},
    onSnapshot: (_, next, error) => {
      subscribed++;
      callback = next;
      failure = error;
      return () => stopped++;
    },
    setDoc() {},
    doc() {},
    serverTimestamp() {},
    writeBatch() {},
    showDashboardToast() {},
    openView() {},
    canReceiveNotification: () => true,
  };
  const { NotificationCenterController } = await isolatedModule(
    'assets/js/controllers/notifications/NotificationCenterController.js',
    shared,
    browser
  );
  const controller = new NotificationCenterController(browser);
  controller.initialize();
  const staleData = callback,
    staleFailure = failure;
  await browser.window.emit('presence:password-session-start', {});
  staleData({ docs: [{ id: 'stale', data: () => ({}) }] });
  staleFailure({ code: 'permission-denied' });
  await browser.window.emit('online', {});
  controller.subscribeToNotifications();
  assert.equal(stopped, 1);
  assert.equal(subscribed, 1);
  assert.equal(controller.notificationRecords.length, 0);
  assert.equal(Boolean(controller.notificationsBlocked), false);
  await browser.window.emit('presence:password-session-ready', {});
  assert.equal(subscribed, 2);
  callback({ docs: [{ id: 'fresh', data: () => ({ title: 'Current', category: 'attendance' }) }] });
  assert.equal(controller.notificationRecords[0].id, 'fresh');
  controller.dispose();
});

test('More reuses the existing fines listener so warnings remain live after refresh without duplicate subscriptions', async () => {
  const browser = fakeBrowser();
  const shared = birthdayOnboardingShared({
    currentUser: { uid: 'student' },
    ROLE_VIEWS: {
      student: [
        'dashboard',
        'events',
        'attendance-qr',
        'attendances',
        'more',
        'history',
        'fines',
        'face',
        'surveys',
        'profile',
      ],
    },
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  const registered = [];
  const state = {
    listen: (key, views) => registered.push({ key, views }),
    receiveEvents() {},
    receiveAttendance() {},
    scheduleEventRender() {},
    renderFines() {},
    document: browser.document,
    subscriptions: { setView() {} },
    view: 'more',
  };
  StudentDashboard.prototype.startSubscriptions.call(state);
  const fines = registered.filter((item) => item.key === 'fines');
  assert.equal(fines.length, 1);
  assert.ok(fines[0].views.includes('more'));
  assert.ok(fines[0].views.includes('fines'));
});

test('student More navigation selects the mobile tab for secondary pages while preserving each real route', async () => {
  const { ROLE_VIEWS } = await import('../../assets/js/core/security/permissions.js');
  const { pageCopy } = await import('../../assets/js/core/dashboard/DashboardPresentation.js');
  assert.ok(ROLE_VIEWS.student.includes('more'));
  assert.ok(ROLE_VIEWS.attendance_admin.includes('more'));
  const browser = fakeBrowser();
  const secondary = ['history', 'fines', 'face', 'surveys', 'profile'];
  const makeButton = (view, mobile = false) => ({
    dataset: { view, ...(mobile ? { studentMobileView: '' } : {}) },
    selected: false,
    current: false,
    classList: {
      toggle(_name, selected) {
        this.owner.selected = selected;
      },
    },
    setAttribute() {
      this.current = true;
    },
    removeAttribute() {
      this.current = false;
    },
  });
  const buttons = ['dashboard', 'events', 'attendance-qr', 'attendances', 'more'].map((view) =>
    makeButton(view, true)
  );
  buttons.push(...secondary.map((view) => makeButton(view)));
  buttons.forEach((button) => (button.classList.owner = button));
  const sections = [...ROLE_VIEWS.student].map((view) => ({
    dataset: { section: view },
    hidden: true,
  }));
  const back = { hidden: true };
  browser.document.querySelectorAll = (selector) =>
    ({ '[data-view]': buttons, '[data-section]': sections, '[data-student-more-back]': [back] })[
      selector
    ] || [];
  browser.window.dispatchEvent = () => {};
  browser.window.scrollTo = () => {};
  browser.CustomEvent = class {
    constructor(type, options) {
      this.type = type;
      this.detail = options.detail;
    }
  };
  let reads = 0;
  const shared = birthdayOnboardingShared({
    dashboardRole: 'student',
    currentUserRole: 'student',
    ROLE_VIEWS,
    pageCopy,
    setDashboardViewState() {},
    getDocFromServer() {
      reads++;
      throw Error('Unexpected navigation read');
    },
  });
  const { DashboardNavigationController } = await isolatedModule(
    'assets/js/controllers/dashboard/DashboardNavigationController.js',
    shared,
    browser
  );
  const navigation = new DashboardNavigationController(browser);
  for (const view of [
    'dashboard',
    'events',
    'attendance-qr',
    'attendances',
    'more',
    ...secondary,
  ]) {
    navigation.renderView(view);
    assert.equal(navigation.activeView, view);
    assert.deepEqual(
      sections.filter((section) => !section.hidden).map((section) => section.dataset.section),
      [view]
    );
    const active = buttons.filter(
      (button) => button.dataset.studentMobileView !== undefined && button.current
    );
    assert.equal(active.length, 1);
    assert.equal(active[0].dataset.view, secondary.includes(view) ? 'more' : view);
    assert.equal(back.hidden, !secondary.includes(view));
  }
  navigation.renderView('assign-fine');
  assert.equal(navigation.activeView, 'profile');
  assert.equal(reads, 0);
});

test('admin navigation hubs preserve real routes, role boundaries and selected tabs without reads', async () => {
  const { ROLE_VIEWS, hasPermission } =
    await import('../../assets/js/core/security/permissions.js');
  const { pageCopy } = await import('../../assets/js/core/dashboard/DashboardPresentation.js');
  const primary = ['dashboard', 'students-menu', 'events-menu', 'attendance-line', 'more'];
  const pages = Object.keys(pageCopy.admin);
  for (const role of ['super_admin', 'head_admin', 'attendance_admin', 'student_manager']) {
    const browser = fakeBrowser();
    const makeButton = (view, mobile = false) => {
      const button = {
        dataset: { view, ...(mobile ? { adminMobileView: '' } : {}) },
        hidden: false,
        current: false,
        setAttribute() {
          this.current = true;
        },
        removeAttribute() {
          this.current = false;
        },
        classList: { toggle() {} },
      };
      return button;
    };
    const buttons = [
      ...primary.map((view) => makeButton(view, true)),
      ...pages.filter((view) => !primary.includes(view)).map((view) => makeButton(view)),
    ];
    const shortcuts = pages.map((goView) => ({ dataset: { goView }, hidden: false }));
    const sections = pages.map((section) => ({ dataset: { section }, hidden: true }));
    const back = { dataset: {}, hidden: true };
    const groups = [
      {
        hidden: false,
        querySelectorAll: () =>
          shortcuts.filter((button) =>
            ['account-approvals', 'correction-requests'].includes(button.dataset.goView)
          ),
      },
      {
        hidden: false,
        querySelectorAll: () =>
          shortcuts.filter((button) =>
            ['assign-fine', 'assigned-fines', 'geofence', 'surveys'].includes(button.dataset.goView)
          ),
      },
    ];
    browser.document.querySelectorAll = (selector) =>
      ({
        '[data-view]': buttons,
        '[data-go-view]': shortcuts,
        '[data-section]': sections,
        '[data-admin-menu-back]': [back],
        '[data-admin-menu-group]': groups,
      })[selector] || [];
    browser.window.dispatchEvent = () => {};
    browser.window.scrollTo = () => {};
    browser.CustomEvent = class {
      constructor(type, options) {
        this.type = type;
        this.detail = options.detail;
      }
    };
    let reads = 0;
    const shared = birthdayOnboardingShared({
      dashboardRole: 'admin',
      currentUserRole: role,
      ROLE_VIEWS,
      pageCopy,
      setDashboardViewState() {},
      getDocFromServer() {
        reads++;
        throw Error('Unexpected navigation read');
      },
    });
    const { DashboardNavigationController } = await isolatedModule(
      'assets/js/controllers/dashboard/DashboardNavigationController.js',
      shared,
      browser
    );
    const navigation = new DashboardNavigationController(browser);
    navigation.applyRoleNavigation();
    assert.equal(ROLE_VIEWS[role].includes('students-menu'), hasPermission(role, 'viewStudents'));
    assert.equal(ROLE_VIEWS[role].includes('events-menu'), hasPermission(role, 'manageEvents'));
    for (const button of shortcuts)
      assert.equal(
        button.hidden,
        !ROLE_VIEWS[role].includes(button.dataset.goView),
        role + ': ' + button.dataset.goView
      );
    for (const view of ROLE_VIEWS[role]) {
      navigation.renderView(view);
      assert.equal(navigation.activeView, view);
      assert.deepEqual(
        sections.filter((section) => !section.hidden).map((section) => section.dataset.section),
        [view]
      );
      const selected = buttons.filter(
        (button) => button.dataset.adminMobileView !== undefined && button.current
      );
      assert.equal(selected.length, 1);
      assert.equal(selected[0].dataset.view, DashboardNavigationController.adminMenuView(view));
      assert.equal(selected[0].hidden, false);
      assert.equal(back.hidden, primary.includes(view));
      if (!back.hidden)
        assert.equal(back.dataset.goView, DashboardNavigationController.adminMenuView(view));
    }
    const last = navigation.activeView;
    for (const view of pages.filter((view) => !ROLE_VIEWS[role].includes(view))) {
      navigation.renderView(view);
      assert.equal(navigation.activeView, last, 'Rejected ' + role + ': ' + view);
    }
    assert.equal(reads, 0);
  }
});

test('admin request badges reuse existing count updates and clear More only when both queues are empty', async () => {
  const browser = fakeBrowser();
  const mirrors = Object.fromEntries(
    ['account-approvals', 'correction-requests'].map((view) => [
      view,
      {
        hidden: true,
        textContent: '',
        setAttribute() {},
        closest: () => ({ hidden: false }),
      },
    ])
  );
  const pending = { hidden: true };
  browser.document.querySelectorAll = (selector) =>
    selector === '[data-admin-menu-count]'
      ? Object.values(mirrors)
      : selector === '[data-admin-more-pending]'
        ? [pending]
        : Object.entries(mirrors)
            .filter(([view]) => selector === `[data-admin-menu-count="${view}"]`)
            .map(([, badge]) => badge);
  const { AccountApprovalController } = await isolatedModule(
    'assets/js/controllers/admin/AccountApprovalController.js',
    {},
    browser
  );
  const { CorrectionRequestsController } = await isolatedModule(
    'assets/js/controllers/attendance/CorrectionRequestsController.js',
    {},
    browser
  );
  const approvals = { document: browser.document };
  const corrections = {
    admin: true,
    root: { ownerDocument: browser.document },
    badge: browser.document.querySelector('#correctionRequestNavCount'),
  };
  AccountApprovalController.prototype.renderNavigationCount.call(approvals, 125);
  assert.equal(mirrors['account-approvals'].textContent, '99+');
  assert.equal(pending.hidden, false);
  CorrectionRequestsController.prototype.updateBadge.call(corrections, 3);
  AccountApprovalController.prototype.renderNavigationCount.call(approvals, 0);
  assert.equal(pending.hidden, false);
  assert.equal(mirrors['correction-requests'].textContent, '3');
  CorrectionRequestsController.prototype.updateBadge.call(corrections, 0);
  assert.equal(pending.hidden, true);
});

test('shared navigation history is idempotent and cleans up modal and popstate listeners', async () => {
  const browser = fakeBrowser();
  let pushes = 0,
    replaces = 0,
    rendered = 0;
  browser.window.location = { href: 'https://presence.test/pages/student-dashboard.html' };
  const shared = {
    dashboardRole: 'student',
    pageCopy: { student: { dashboard: ['Dashboard', 'Test'] } },
    currentUser: {},
    currentUserRole: 'student',
    currentUserProfile: {},
    activeView: 'dashboard',
    previousView: 'dashboard',
    sessionState: {},
    ROLE_VIEWS: { student: ['dashboard'] },
    ROLE_ACCESS_LABELS: {},
    roleLabel: () => 'Student',
    renderView: () => rendered++,
    openView() {},
    setDashboardViewState() {},
    auth: {},
    db: {},
    signOut() {},
    setDoc() {},
    doc() {},
    serverTimestamp() {},
    showDashboardToast() {},
  };
  const history = {
    state: null,
    replaceState() {
      replaces++;
    },
    pushState() {
      pushes++;
    },
    go() {},
  };
  const { DashboardNavigationController } = await isolatedModule(
    'assets/js/controllers/dashboard/DashboardNavigationController.js',
    shared,
    browser
  );
  const controller = new DashboardNavigationController({ ...browser, history });
  controller.initialize();
  controller.initialize();
  controller.initializeDashboardHistory();
  controller.initializeDashboardHistory();
  assert.equal(pushes, 1);
  assert.equal(replaces, 1);
  assert.equal(rendered, 1);
  controller.dispose();
  assert.equal(browser.document.querySelector('#confirmLogout').handlers.get('click').size, 0);
});

async function navigationIndicatorFixture(reduced = false) {
  const names = [
    'dashboardRole',
    'pageCopy',
    'currentUser',
    'currentUserRole',
    'currentUserProfile',
    'activeView',
    'previousView',
    'sessionState',
    'ROLE_VIEWS',
    'ROLE_ACCESS_LABELS',
    'roleLabel',
    'renderView',
    'openView',
    'setDashboardViewState',
    'auth',
    'db',
    'signOut',
    'setDoc',
    'doc',
    'serverTimestamp',
    'showDashboardToast',
  ];
  const shared = Object.fromEntries(names.map((name) => [name, () => {}]));
  const browser = fakeBrowser(),
    frames = [],
    observers = [],
    animations = [];
  browser.window.requestAnimationFrame = (callback) => {
    frames.push(callback);
    return frames.length;
  };
  browser.window.getComputedStyle = () => ({ borderRadius: '12px' });
  browser.window.matchMedia = () => ({ matches: reduced });
  browser.window.ResizeObserver = class {
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  };
  const list = browser.document.querySelector('nav');
  Object.assign(list, {
    scrollLeft: 40,
    scrollTop: 15,
    clientLeft: 1,
    clientTop: 1,
    clientWidth: 400,
    clientHeight: 100,
    getBoundingClientRect: () => ({ left: 10, top: 20 }),
    prepend(node) {
      this.indicator = node;
    },
  });
  const buttons = ['dashboard', 'events'].map((view, index) => {
    const icon = {
      animate() {
        const animation = {
          cancel() {
            this.cancelled = true;
          },
        };
        animations.push(animation);
        return animation;
      },
    };
    return {
      dataset: { view },
      hidden: false,
      classList: { contains: () => index === 0 },
      getClientRects: () => [1],
      getBoundingClientRect: () => ({ left: 11 + index * 90, top: 21, width: 80, height: 50 }),
      querySelector: () => icon,
    };
  });
  list.querySelectorAll = () => buttons;
  browser.document.querySelectorAll = (selector) => (selector === '.nav-list' ? [list] : []);
  const { NavigationIndicatorController } = await isolatedModule(
    'assets/js/controllers/dashboard/DashboardNavigationController.js',
    shared,
    browser
  );
  const controller = new NavigationIndicatorController(browser);
  controller.initialize();
  return { browser, controller, list, buttons, frames, observers, animations };
}

test('navigation highlight coalesces rapid selections and cancels the previous icon animation', async () => {
  const { browser, controller, list, frames, animations } = await navigationIndicatorFixture();
  frames.shift()();
  assert.equal(list.indicator.style.transform, 'translate3d(40px, 15px, 0)');
  assert.equal(list.indicator.style.transition, 'none');
  browser.window.emit('events');
  browser.window.emit('dashboard');
  browser.window.emit('events');
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.equal(list.indicator.style.transform, 'translate3d(130px, 15px, 0)');
  assert.equal(list.indicator.style.transition, '');
  assert.equal(animations.length, 3);
  assert.ok(animations[0].cancelled && animations[1].cancelled);
  controller.dispose();
  assert.equal(animations[2].cancelled, true);
});

test('navigation indicator respects reduced motion, remeasures and hides unavailable selections', async () => {
  const { browser, controller, list, buttons, frames, observers, animations } =
    await navigationIndicatorFixture(true);
  frames.shift()();
  browser.window.emit('events');
  frames.shift()();
  assert.equal(animations.length, 0);
  buttons[1].getBoundingClientRect = () => ({ left: 11, top: 91, width: 180, height: 45 });
  observers[0].callback();
  frames.shift()();
  assert.equal(list.indicator.style.transform, 'translate3d(40px, 85px, 0)');
  assert.equal(list.indicator.style.width, '180px');
  buttons[1].hidden = true;
  observers[0].callback();
  frames.shift()();
  assert.equal(list.indicator.hidden, true);
  controller.dispose();
  assert.equal(observers[0].disconnected, true);
  browser.window.emit('dashboard');
  assert.equal(frames.length, 0);
});

function liveListFixture() {
  const document = { activeElement: null };
  let parses = 0;
  const container = {
    ownerDocument: document,
    children: [],
    get firstElementChild() {
      return this.children[0] || null;
    },
    insertBefore(node, cursor) {
      if (node.parentElement) node.remove();
      const index = cursor ? this.children.indexOf(cursor) : this.children.length;
      assert.ok(index >= 0);
      this.children.splice(index, 0, node);
      node.parentElement = this;
    },
    replaceChildren(fragment) {
      this.children.forEach((node) => {
        node.parentElement = null;
      });
      this.children = [];
      fragment.children.forEach((node) => this.insertBefore(node, null));
    },
  };
  const makeNode = ({ key, text }) => ({
    key,
    outerHTML: JSON.stringify({ key, text }),
    parentElement: null,
    getAttribute() {
      return key || null;
    },
    querySelectorAll: () => [],
    get nextElementSibling() {
      return this.parentElement?.children[this.parentElement.children.indexOf(this) + 1] || null;
    },
    remove() {
      if (this.parentElement) {
        const rows = this.parentElement.children;
        rows.splice(rows.indexOf(this), 1);
        this.parentElement = null;
      }
    },
    replaceWith(node) {
      const parent = this.parentElement,
        index = parent.children.indexOf(this);
      parent.children[index] = node;
      node.parentElement = parent;
      this.parentElement = null;
    },
  });
  document.createRange = () => ({
    selectNodeContents(target) {
      assert.equal(target, container);
    },
    createContextualFragment(markup) {
      parses++;
      return { children: JSON.parse(markup).map(makeNode) };
    },
  });
  return {
    container,
    parses: () => parses,
    markup: (rows) => JSON.stringify(rows.map(([key, text]) => ({ key, text }))),
  };
}

test('live list refresh retains unchanged rows, updates changed rows, and reorders without duplicates', async () => {
  const { StableListRenderer } = await import('../../assets/js/core/shared/StableListRenderer.js');
  const { container, markup, parses } = liveListFixture();
  StableListRenderer.render(
    container,
    markup([
      ['a', 'Present'],
      ['b', 'Checked in'],
    ])
  );
  const [first, second] = container.children;
  StableListRenderer.render(
    container,
    markup([
      ['a', 'Present'],
      ['b', 'Completed'],
    ])
  );
  assert.equal(container.children[0], first);
  assert.notEqual(container.children[1], second);
  const updated = container.children[1];
  StableListRenderer.render(
    container,
    markup([
      ['c', 'Late'],
      ['b', 'Completed'],
      ['a', 'Present'],
    ])
  );
  assert.equal(container.children[1], updated);
  assert.equal(container.children[2], first);
  StableListRenderer.render(container, markup([['a', 'Present']]));
  assert.deepEqual(container.children, [first]);
  const before = parses();
  StableListRenderer.render(container, markup([['a', 'Present']]));
  assert.equal(parses(), before);
});

test('live list renderer safely replaces empty states and duplicate or missing keys', async () => {
  const { StableListRenderer } = await import('../../assets/js/core/shared/StableListRenderer.js');
  const { container, markup } = liveListFixture();
  StableListRenderer.render(
    container,
    markup([
      [null, 'Loading'],
      [null, 'Other placeholder'],
    ])
  );
  StableListRenderer.render(container, markup([['a', 'Present']]));
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0].key, 'a');
  StableListRenderer.render(
    container,
    markup([
      ['a', 'First'],
      ['a', 'Duplicate'],
    ])
  );
  assert.equal(container.children.length, 2);
  StableListRenderer.render(container, '[]');
  assert.equal(container.children.length, 0);
});

async function loadingControllerClass(name = 'DashboardLoadingController') {
  const shared = Object.fromEntries(
    [
      'waitForUser',
      'verifyRole',
      'auth',
      'signOut',
      'wireCommonNavigation',
      'wireNotificationCenter',
      'applyRoleNavigation',
      'dashboardRole',
      'currentUserProfile',
      'currentUserRole',
      'updateDashboardGreeting',
      'sessionState',
      'db',
      'setDoc',
      'doc',
      'serverTimestamp',
      'escapeHtml',
      'openView',
      'showDashboardToast',
      'initializeDashboardHistory',
    ].map((name) => [name, () => {}])
  );
  return (
    await isolatedModule(
      'assets/js/controllers/dashboard/DashboardApplication.js',
      shared,
      fakeBrowser()
    )
  )[name];
}

test('Android pull refresh requires a deliberate downward release at the top and reloads only once', async () => {
  const Controller = await loadingControllerClass('DashboardPullRefreshController');
  const browser = fakeBrowser(),
    frames = [];
  let reloads = 0,
    prevented = 0;
  browser.window.navigator = { userAgent: 'Android', onLine: true };
  browser.window.location = { reload: () => reloads++ };
  browser.window.requestAnimationFrame = (callback) => {
    frames.push(callback);
    return frames.length;
  };
  browser.window.getComputedStyle = () => ({ overflowY: 'visible' });
  browser.document.documentElement = browser.document.querySelector('html');
  browser.document.scrollingElement = { scrollTop: 0 };
  browser.document.body.hasAttribute = () => false;
  const controller = new Controller(browser);
  controller.initialize();
  controller.indicator.style.setProperty = () => {};
  const target = {
    closest: () => null,
    parentElement: browser.document.body,
    scrollHeight: 10,
    clientHeight: 10,
  };
  const start = () => controller.start({ target, touches: [{ clientX: 10, clientY: 10 }] });
  const move = (x, y) =>
    controller.move({
      touches: [{ clientX: x, clientY: y }],
      cancelable: true,
      preventDefault: () => prevented++,
    });
  start();
  move(10, 80);
  controller.release();
  assert.equal(frames.length, 0);
  assert.equal(controller.indicator.hidden, true);
  start();
  move(100, 40);
  controller.release();
  assert.equal(frames.length, 0);
  browser.document.scrollingElement.scrollTop = 20;
  start();
  move(10, 190);
  controller.release();
  assert.equal(frames.length, 0);
  browser.document.scrollingElement.scrollTop = 0;
  start();
  move(10, 190);
  controller.release();
  controller.release();
  assert.equal(frames.length, 1);
  assert.ok(prevented > 0);
  frames.shift()();
  frames.shift()();
  assert.equal(reloads, 1);
  controller.dispose();
});

test('pull refresh excludes desktop, edited forms, nested scroll areas and open dialogs', async () => {
  const Controller = await loadingControllerClass('DashboardPullRefreshController');
  const browser = fakeBrowser();
  const desktop = new Controller(browser);
  desktop.initialize();
  assert.equal(desktop.indicator, undefined);
  browser.window.navigator = { userAgent: 'Android' };
  browser.window.getComputedStyle = () => ({ overflowY: 'auto', visibility: 'visible' });
  browser.document.documentElement = browser.document.querySelector('html');
  browser.document.scrollingElement = { scrollTop: 0 };
  browser.document.body.hasAttribute = () => false;
  const controller = new Controller(browser);
  controller.initialize();
  const target = {
    closest: () => null,
    scrollHeight: 200,
    clientHeight: 100,
    parentElement: browser.document.body,
  };
  const event = { target, touches: [{ clientX: 0, clientY: 0 }] };
  controller.start(event);
  assert.equal(controller.origin, null);
  target.scrollHeight = 100;
  controller.dirtyForms.add({ isConnected: true, getClientRects: () => [1] });
  controller.start(event);
  assert.equal(controller.origin, null);
  controller.dirtyForms.clear();
  browser.document.querySelectorAll = (selector) =>
    selector.includes('dialog') ? [{ getClientRects: () => [1] }] : [];
  controller.start(event);
  assert.equal(controller.origin, null);
  controller.dispose();
});

test('startup skeleton waits for active data sources and never returns during background refresh', async () => {
  const DashboardLoadingController = await loadingControllerClass();
  const browser = fakeBrowser();
  const attributes = new Set(['data-dashboard-loading']);
  browser.document.body.hasAttribute = (key) => attributes.has(key);
  browser.document.body.removeAttribute = (key) => attributes.delete(key);
  const frames = [];
  browser.window.requestAnimationFrame = (callback) => {
    frames.push(callback);
    return frames.length;
  };
  const loading = new DashboardLoadingController(browser);
  loading.start();
  // A callback can finish before history activates the final initial view.
  loading.settle('events');
  loading.completeStartup({
    subscriptions: {
      entries: new Map([
        ['events', { unsubscribe() {} }],
        ['attendance', { unsubscribe() {} }],
        ['students', { unsubscribe: null }],
      ]),
    },
  });
  assert.equal(frames.length, 0);
  assert.ok(attributes.has('data-dashboard-loading'));
  loading.settle('attendance');
  assert.equal(frames.length, 1);
  frames.shift()();
  frames.shift()();
  assert.ok(!attributes.has('data-dashboard-loading'));
  loading.settle('events');
  loading.settle('attendance');
  assert.equal(frames.length, 0);
  loading.dispose();
});

test('startup skeleton offers retry on slow/failed startup and ignores readiness after disposal', async () => {
  const DashboardLoadingController = await loadingControllerClass();
  const browser = fakeBrowser();
  browser.document.body.hasAttribute = () => true;
  let slowTimeout;
  browser.window.setTimeout = (callback) => {
    slowTimeout = callback;
    return 1;
  };
  const loading = new DashboardLoadingController(browser);
  loading.start();
  slowTimeout();
  assert.equal(browser.document.querySelector('[data-dashboard-loading-retry]').hidden, false);
  assert.match(
    browser.document.querySelector('[data-dashboard-loading-message]').textContent,
    /Still connecting/
  );
  let failedClass;
  browser.document.querySelector('.dashboard-loading').classList.add = (name) => {
    failedClass = name;
  };
  loading.fail();
  assert.match(
    browser.document.querySelector('[data-dashboard-loading-message]').textContent,
    /Unable to load/
  );
  assert.equal(failedClass, 'has-error');
  loading.dispose();
  loading.settle('events');
  assert.equal(loading.settledSources.size, 0);
});

test('a session lost during role verification cannot initialize the dashboard', async () => {
  const browser = fakeBrowser();
  let complete,
    initialized = 0;
  const shared = {
    waitForUser: async () => ({ uid: 'manager' }),
    verifyRole: () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
    dashboardRole: 'admin',
    currentUserRole: 'student_manager',
    currentUserProfile: {},
    sessionState: {},
    auth: {},
    signOut() {},
    wireCommonNavigation() {},
    wireNotificationCenter() {},
    applyRoleNavigation() {},
    updateDashboardGreeting() {},
    initializeDashboardHistory() {},
    db: {},
    setDoc() {},
    doc() {},
    serverTimestamp() {},
    escapeHtml: String,
    openView() {},
    showDashboardToast() {},
  };
  const { DashboardApplication } = await isolatedModule(
    'assets/js/controllers/dashboard/DashboardApplication.js',
    shared,
    browser
  );
  const app = new DashboardApplication({
    ...browser,
    loadDashboard: async () => ({
      AdminDashboard: class {
        initialize() {
          initialized++;
        }
        dispose() {}
      },
    }),
  });
  const pending = app.initialize();
  await new Promise((resolve) => setImmediate(resolve));
  app.sessionLost = true;
  complete(true);
  await pending;
  assert.equal(initialized, 0);
  app.dispose();
});

test('application boot is idempotent and disposes its role controller without late initialization', async () => {
  const browser = fakeBrowser();
  browser.window.location = { replace() {} };
  let created = 0,
    initialized = 0,
    disposed = 0,
    sharedCleanups = 0;
  const shared = {
    waitForUser: async () => ({ uid: 'manager' }),
    verifyRole: async () => true,
    auth: {},
    signOut() {},
    wireCommonNavigation() {},
    wireNotificationCenter() {},
    applyRoleNavigation() {},
    dashboardRole: 'admin',
    currentUserProfile: {},
    currentUserRole: 'student_manager',
    updateDashboardGreeting() {},
    sessionState: {},
    db: {},
    escapeHtml: String,
    openView() {},
    showDashboardToast() {},
    initializeDashboardHistory() {},
  };
  Object.assign(shared, { setDoc() {}, doc() {}, serverTimestamp() {} });
  const { DashboardApplication } = await isolatedModule(
    'assets/js/controllers/dashboard/DashboardApplication.js',
    shared,
    browser
  );
  const AdminDashboard = class {
    constructor() {
      created++;
    }
    initialize() {
      initialized++;
    }
    dispose() {
      disposed++;
    }
  };
  const application = new DashboardApplication({
    ...browser,
    loadDashboard: async () => ({ AdminDashboard }),
    cleanupShared: () => sharedCleanups++,
  });
  const pending = application.initialize();
  assert.equal(application.initialize(), pending);
  await pending;
  assert.equal(created, 1);
  assert.equal(initialized, 1);
  assert.equal(shared.sessionState.dashboard, application);
  application.dispose();
  application.dispose();
  assert.equal(disposed, 1);
  assert.equal(sharedCleanups, 1);
  let resolveModule;
  const next = new DashboardApplication({
    ...browser,
    loadDashboard: () =>
      new Promise((resolve) => {
        resolveModule = resolve;
      }),
  });
  const nextBoot = next.initialize();
  await new Promise((resolve) => setImmediate(resolve));
  next.dispose();
  resolveModule({ AdminDashboard });
  await nextBoot;
  assert.equal(created, 1);
  assert.equal(initialized, 1);
});

test('dashboard module loads during authentication but does not initialize before authorization', async () => {
  const browser = fakeBrowser();
  browser.window.location = { replace() {} };
  let resolveUser,
    loaded = 0,
    initialized = 0,
    verified = 0;
  const shared = {
    waitForUser: () =>
      new Promise((resolve) => {
        resolveUser = resolve;
      }),
    verifyRole: async () => {
      verified++;
      return true;
    },
    wireCommonNavigation() {},
    wireNotificationCenter() {},
    applyRoleNavigation() {},
    dashboardRole: 'admin',
    currentUserProfile: {},
    currentUserRole: 'student_manager',
    updateDashboardGreeting() {},
    sessionState: {},
    initializeDashboardHistory() {},
  };
  Object.assign(shared, {
    auth: {},
    signOut() {},
    db: {},
    setDoc() {},
    doc() {},
    serverTimestamp() {},
    escapeHtml: String,
    openView() {},
    showDashboardToast() {},
  });
  const { DashboardApplication } = await isolatedModule(
    'assets/js/controllers/dashboard/DashboardApplication.js',
    shared,
    browser
  );
  const application = new DashboardApplication({
    ...browser,
    loadDashboard: async () => {
      loaded++;
      return {
        AdminDashboard: class {
          initialize() {
            initialized++;
          }
          dispose() {}
        },
      };
    },
  });
  const pending = application.initialize();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(loaded, 1);
  assert.equal(verified, 0);
  assert.equal(initialized, 0);
  resolveUser({ uid: 'manager' });
  await pending;
  assert.equal(verified, 1);
  assert.equal(initialized, 1);
  application.dispose();
});

for (const role of ['admin', 'student'])
  test(`the real ${role} bootstrap evaluates its cyclic module graph exactly once with mocked Firebase`, async () => {
    const browser = fakeBrowser();
    browser.document.body.dataset.dashboard = role;
    let surveySections = 0,
      notificationPanels = 0,
      logoutPanels = 0;
    browser.document.querySelector('.content').insertAdjacentHTML = (_, html) => {
      if (html.includes('data-section="surveys"')) surveySections++;
    };
    browser.document.body.insertAdjacentHTML = (_, html) => {
      if (html.includes('id="notificationPanel"')) notificationPanels++;
      if (html.includes('id="logoutModal"')) logoutPanels++;
    };
    browser.window.location = {
      href: 'https://presence.test/pages/admin-dashboard.html',
      replace() {},
    };
    browser.window.scrollTo = () => {};
    browser.window.dispatchEvent = (event) => browser.window.emit(event.detail.viewName);
    const history = { state: null, replaceState() {}, pushState() {}, go() {} };
    const context = vm.createContext({
      ...browser,
      history,
      console,
      URL,
      setTimeout,
      clearTimeout,
      CustomEvent: class {
        constructor(type, options) {
          this.type = type;
          Object.assign(this, options);
        }
      },
      fetch: async () => ({}),
    });
    const sdk = {
      Timestamp: { now: () => new Date(), fromMillis: (n) => new Date(n), fromDate: (n) => n },
      onAuthStateChanged: (_, next) => {
        queueMicrotask(() =>
          next({
            uid: role,
            email: role === 'admin' ? 'owner@test.local' : 'student@test.local',
            getIdTokenResult: async () => ({ claims: { superAdmin: role === 'admin' } }),
          })
        );
        return () => {};
      },
      signOut: async () => {},
      collection: (_, name) => name,
      doc: (_, name, uid) => `${name}/${uid}`,
      query: (x) => x,
      where() {},
      orderBy() {},
      serverTimestamp: () => 'server',
      onSnapshot: () => () => {},
      getDoc: async () => ({ exists: () => true, data: () => ({ role: 'student', active: true }) }),
      getDocFromCache: async () => ({ exists: () => false }),
      getDocFromServer: async (ref) => ({
        exists: () => String(ref).startsWith('students/'),
        data: () => (String(ref).startsWith('students/') ? { role: 'student', active: true } : {}),
      }),
      getDocs: async () => ({ docs: [] }),
      getDocsFromServer: async () => ({ docs: [] }),
      setDoc: async () => {},
      writeBatch: () => ({ set() {}, delete() {}, commit: async () => {} }),
      limit() {},
      startAfter() {},
      runTransaction() {},
      addDoc: async () => ({ id: 'test' }),
      deleteDoc: async () => {},
      deleteField() {},
      createUserWithEmailAndPassword() {},
      deleteUser() {},
      signInWithEmailAndPassword() {},
      updatePassword() {},
      updateProfile() {},
    };
    Object.assign(sdk, {
      getCountFromServer: async () => ({ data: () => ({ count: 0 }) }),
      EmailAuthProvider: { credential: () => ({}) },
      reauthenticateWithCredential: async () => {},
    });
    const modules = new Map();
    const synthetic = (key, values) => {
      if (!modules.has(key))
        modules.set(
          key,
          new vm.SyntheticModule(
            Object.keys(values),
            function () {
              for (const [name, value] of Object.entries(values)) this.setExport(name, value);
            },
            { context, identifier: key }
          )
        );
      return modules.get(key);
    };
    const load = (filename) => {
      if (!modules.has(filename))
        modules.set(
          filename,
          new vm.SourceTextModule(fs.readFileSync(filename, 'utf8'), {
            context,
            identifier: filename,
            importModuleDynamically: async (specifier, parent) => {
              const target = resolve(specifier, parent);
              if (target.status === 'unlinked') await target.link(resolve);
              if (target.status === 'linked') await target.evaluate();
              return target;
            },
          })
        );
      return modules.get(filename);
    };
    const resolve = (specifier, parent) => {
      if (specifier.startsWith('https:')) return synthetic('sdk', sdk);
      if (specifier.includes('firebase-config.js'))
        return synthetic('config', {
          SUPER_ADMIN_UID: 'admin',
          auth: {},
          db: {},
          studentIdToEmail: (x) => x,
          studentProvisioningAuth: {},
          getStudentProvisioningServices: () => ({ auth: {}, db: {} }),
        });
      return load(path.resolve(path.dirname(parent.identifier), specifier.split('?')[0]));
    };
    const entry = load(path.join(root, 'assets/js/dashboard.js'));
    await entry.link(resolve);
    await entry.evaluate();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      surveySections,
      1,
      browser.document.querySelector('#dashboardToastMessage').textContent
    );
    assert.equal(notificationPanels, 1);
    assert.equal(logoutPanels, 1);
    assert.equal(entry.namespace.currentUserRole, role === 'admin' ? 'super_admin' : 'student');
    assert.equal(
      entry.namespace.sessionState.dashboard.dashboard.constructor.name,
      role === 'admin' ? 'AdminDashboard' : 'StudentDashboard'
    );
    assert.equal(entry.namespace.sessionState.constructor.name, 'DashboardState');
    assert.equal(entry.namespace.sessionState.user.uid, role);
    assert.equal(entry.namespace.sessionState.role, entry.namespace.currentUserRole);
    entry.namespace.setDashboardViewState({ activeView: 'dashboard', previousView: 'events' });
    assert.equal(entry.namespace.activeView, 'dashboard');
    assert.equal(entry.namespace.previousView, 'events');
    assert.equal(entry.namespace.sessionState.previousView, 'events');
    assert.equal(
      [...modules.keys()].some((file) => path.basename(file) === 'SurveyController.js'),
      false,
      'survey implementation must not load at startup'
    );
    if (role === 'student') {
      const controller = entry.namespace.sessionState.dashboard.dashboard;
      // onSnapshot deliberately never delivers: the verified profile must render anyway.
      assert.equal(controller.studentProfile.active, true);
      assert.equal(
        browser.document.querySelector('#profileStatusBadge').textContent,
        'Profile active'
      );
      assert.match(
        browser.document.querySelector('#studentProfileContent').innerHTML,
        /student-profile-card/
      );
      const profileMarkup = browser.document.querySelector('#studentProfileContent').innerHTML;
      for (const label of ['Academic information', 'Personal information', 'Contact information'])
        assert.ok(profileMarkup.includes(label), label + ' stays visible');
      for (const label of [
        'Course',
        'Section',
        'Gender',
        'Birthday',
        'Age',
        'Hometown',
        'Phone',
        'Email',
      ])
        assert.ok(profileMarkup.includes(`<dt>${label}</dt>`), label + ' stays visible');
      assert.equal((profileMarkup.match(/Student ID/g) || []).length, 1);
      assert.equal((profileMarkup.match(/id="editStudentProfile"/g) || []).length, 1);
      assert.equal((profileMarkup.match(/id="checkStudentFines"/g) || []).length, 1);
      assert.equal(browser.document.querySelector('#profileStatusBadge').hidden, true);
      assert.doesNotMatch(profileMarkup, /Course Registered|profile-fact/);
      controller.applyProfile({
        ...controller.studentProfile,
        firstName: 'Updated',
        mustChangePassword: true,
      });
      assert.match(browser.document.querySelector('#studentProfileContent').innerHTML, /Updated/);
      assert.equal(browser.document.querySelector('#requiredPasswordChangeModal').hidden, false);
      controller.applyProfile({ ...controller.studentProfile, mustChangePassword: false });
      assert.equal(browser.document.querySelector('#requiredPasswordChangeModal').hidden, true);
      controller.dispose();
      controller.applyProfile({ firstName: 'Late callback' });
      assert.equal(controller.studentProfile.firstName, 'Updated');
    }
    entry.namespace.sessionState.dashboard.dispose();
  });

test('student identity handoff is display-only, user-scoped, expiring and storage-failure safe', async () => {
  const { StudentIdentityController } = await isolatedModule(
    'assets/js/controllers/students/StudentIdentityController.js'
  );
  const records = new Map();
  let now = 1000;
  const storage = {
    getItem: (key) => records.get(key),
    setItem: (key, value) => records.set(key, value),
    removeItem: (key) => records.delete(key),
  };
  const nodes = new Map();
  const document = {
    querySelectorAll: (selector) => {
      if (!nodes.has(selector)) nodes.set(selector, [{ textContent: '', removeAttribute() {} }]);
      return nodes.get(selector);
    },
  };
  const controller = new StudentIdentityController({ storage, document, now: () => now });
  controller.save('one', {
    firstName: 'Test',
    lastName: 'Student',
    section: '2A',
    course: 'IT',
    role: 'super_admin',
    active: true,
    password: 'never cache',
    mustChangePassword: false,
  });
  assert.equal(controller.restore('one'), true);
  assert.equal(nodes.get('[data-student-name]')[0].textContent, 'Test Student');
  const saved = JSON.parse(records.get(controller.key));
  assert.equal(saved.identity.role, undefined);
  assert.equal(saved.identity.active, undefined);
  assert.equal(saved.identity.password, undefined);
  assert.equal(controller.restore('two'), false);
  assert.equal(records.size, 0);
  controller.save('one', { firstName: 'Test', photoDataUrl: 'javascript:alert(1)' });
  controller.restore('one');
  assert.equal(nodes.get('[data-student-photo]')[0].hidden, true);
  now += 15 * 60 * 1000 + 1;
  assert.equal(controller.restore('one'), false);
  records.set(controller.key, '{broken');
  assert.equal(controller.restore('one'), false);
  controller.storage = {
    getItem() {
      throw Error('blocked');
    },
    setItem() {
      throw Error('quota');
    },
    removeItem() {
      throw Error('blocked');
    },
  };
  assert.equal(controller.restore('one'), false);
  controller.save('one', { firstName: 'Test' });
  controller.clear();
});

test('dashboard entry points use the same shared-module version', () => {
  let entry;
  for (const role of ['student', 'admin']) {
    const html = fs.readFileSync(path.join(root, `pages/${role}-dashboard.html`), 'utf8');
    const source = html.match(/src="([^"]*dashboard\.js\?v=[^"]+)"/)[1];
    const url = new URL(source, `https://presence.test/pages/${role}-dashboard.html`).href;
    if (entry) assert.equal(url, entry);
    else entry = url;
  }
  const inspect = (directory) => {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, item.name);
      if (item.isDirectory()) {
        inspect(file);
        continue;
      }
      if (!file.endsWith('.js')) continue;
      const source = fs.readFileSync(file, 'utf8');
      const base = `https://presence.test/${path.relative(root, file).replaceAll('\\', '/')}`;
      for (const match of source.matchAll(/from\s*['"]([^'"]*dashboard\.js(?:\?[^'"]*)?)['"]/g)) {
        assert.equal(
          new URL(match[1], base).href,
          entry,
          `${path.relative(root, file)} loads a second dashboard module`
        );
      }
    }
  };
  inspect(path.join(root, 'assets/js'));
});

test('roster readiness follows cache-to-server metadata even when documents do not change', async () => {
  const source = fs.readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8');
  const names = source
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  const callbacks = new Map(),
    options = new Map(),
    messages = [];
  Object.assign(shared, {
    currentUser: { uid: 'admin', email: 'test@example.com' },
    currentUserProfile: {},
    currentUserRole: 'super_admin',
    activeView: 'create',
    ASSIGNABLE_ROLE_LABELS: {},
    db: {},
    collection: (_, name) => name,
    doc: (_, name, id) => `${name}/${id}`,
    query: (value) => value,
    onSnapshot: (reference, optionsOrCallback, next) => {
      callbacks.set(reference, typeof optionsOrCallback === 'function' ? optionsOrCallback : next);
      if (typeof optionsOrCallback !== 'function') options.set(reference, optionsOrCallback);
      return () => callbacks.delete(reference);
    },
    showDashboardToast: (title) => messages.push(title),
    FineModalController: class {},
    Timestamp: { fromMillis: (value) => new Date(value) },
  });
  const browser = fakeBrowser();
  let submit;
  browser.document.querySelector('#eventForm').addEventListener = (type, callback) => {
    if (type === 'submit') submit = callback;
  };
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  const dashboard = new AdminDashboard();
  dashboard.initialize();
  browser.window.emit('create');
  assert.equal(options.get('students').includeMetadataChanges, true);
  const receive = callbacks.get('students');
  const docs = [];
  receive({ docs, metadata: { fromCache: true } });
  await submit({ preventDefault() {} });
  assert.equal(messages.at(-1), 'Participant roster not ready');
  receive({ docs, metadata: { fromCache: false } });
  await submit({ preventDefault() {} });
  assert.equal(messages.at(-1), 'Invalid attendance window');
  receive({ docs, metadata: { fromCache: true } });
  await submit({ preventDefault() {} });
  assert.equal(messages.at(-1), 'Participant roster not ready');
  dashboard.dispose();
  assert.equal(callbacks.size, 0);
});

test('fixed role permissions deny unknown roles/actions and keep Student Manager read-only reports', async () => {
  const {
    hasPermission: can,
    requirePermission,
    ROLE_VIEWS,
  } = await import(pathToFileURL(path.join(root, 'assets/js/core/security/permissions.js')));
  for (const action of [
    'viewStudents',
    'addStudents',
    'editStudents',
    'resetFace',
    'viewFines',
    'viewAbsences',
  ])
    assert.equal(can('student_manager', action), true, action);
  for (const action of [
    'changePasswords',
    'deleteStudents',
    'changeRoles',
    'manageFines',
    'correctAttendance',
    'manageEvents',
  ])
    assert.equal(can('student_manager', action), false, action);
  for (const action of ['manageEvents', 'manageGeofences', 'correctAttendance'])
    assert.equal(can('attendance_admin', action), true, action);
  for (const action of [
    'viewFines',
    'manageFines',
    'editStudents',
    'resetFace',
    'changePasswords',
    'changeRoles',
    'resetData',
  ])
    assert.equal(can('attendance_admin', action), false, action);
  for (const action of ['manageFines', 'changePasswords', 'correctAttendance', 'resetFace'])
    assert.equal(can('head_admin', action), true, action);
  for (const action of [
    'deleteStudents',
    'deleteEvents',
    'deleteFines',
    'changeRoles',
    'resetData',
  ])
    assert.equal(can('head_admin', action), false, action);
  assert.equal(can('unknown', 'changeRoles'), false);
  assert.equal(can('super_admin', 'unknown'), false);
  assert.throws(() => requirePermission('student_manager', 'correctAttendance'), {
    code: 'permission-denied',
  });
  assert.ok(ROLE_VIEWS.student_manager.includes('assigned-fines'));
  assert.ok(!ROLE_VIEWS.student_manager.includes('assign-fine'));
  assert.ok(!ROLE_VIEWS.attendance_admin.includes('assigned-fines'));
});

test('manual corrections reject missing reasons, invalid dates and reversed checkout', async () => {
  const { correctionValues } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceCorrectionController.js'
  );
  const input = {
    checkIn: '2026-10-01T09:00',
    checkOut: '2026-10-01T10:00',
    arrival: 'present',
    reason: ' Verified attendance ',
  };
  assert.equal(correctionValues(input).reason, 'Verified attendance');
  for (const invalid of [
    { reason: '   ' },
    { reason: 'x'.repeat(1001) },
    { checkIn: '' },
    { checkIn: 'invalid' },
    { checkIn: '2999-01-01T09:00' },
    { checkOut: '2026-10-01T08:00' },
    { arrival: 'fake' },
  ]) {
    assert.throws(() => correctionValues({ ...input, ...invalid }));
  }
});

for (const role of ['head_admin', 'attendance_admin', 'student_manager']) {
  test(`${role} initializes only authorized report/directory listeners`, async () => {
    const names = fs
      .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
      .match(/export\s*\{([^}]+)\}/)[1]
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean);
    const shared = Object.fromEntries(names.map((name) => [name, () => '']));
    const active = new Map();
    Object.assign(shared, {
      currentUser: { uid: 'manager-1' },
      currentUserProfile: {},
      currentUserRole: role,
      activeView: 'dashboard',
      ASSIGNABLE_ROLE_LABELS: {},
      db: {},
      collection: (_, name) => name,
      doc: (_, name, id) => `${name}/${id}`,
      query: (value) => value,
      onSnapshot: (reference, optionsOrCallback, next) => {
        const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : next;
        active.set(reference, callback);
        return () => active.delete(reference);
      },
      FineModalController: class {},
      Timestamp: { fromMillis: (value) => new Date(value) },
    });
    const browser = fakeBrowser();
    const { AdminDashboard } = await isolatedModule(
      'assets/js/admin/AdminDashboard.js',
      shared,
      browser
    );
    const dashboard = new AdminDashboard();
    dashboard.initialize();
    browser.window.emit('modify-students');
    assert.equal(active.has('fines'), role !== 'attendance_admin');
    assert.equal(active.has('faceRegistrations'), role !== 'attendance_admin');
    assert.equal(
      browser.document.querySelector('#addAttendanceCorrection').hidden,
      role === 'student_manager'
    );
    assert.equal(active.has('adminProfiles/manager-1'), false);
    browser.window.emit('dashboard');
    assert.equal(active.has('fines'), false);
    dashboard.dispose();
    assert.equal(active.size, 0);
  });
}

test('attendance corrections atomically preserve the previous record and identify the actor', async () => {
  const { AttendanceCorrectionController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceCorrectionController.js'
  );
  const writes = [];
  const before = {
    studentUid: 'student-1',
    eventId: 'event-1',
    status: 'checked-in',
    checkedOutAt: new Date('2026-10-01T11:00'),
    checkOutLocation: {},
  };
  const controller = new AttendanceCorrectionController({
    db: {},
    user: { uid: 'manager-1' },
    role: 'attendance_admin',
    getStudents: () => [{ uid: 'student-1', accountId: '123', section: '2A', active: true }],
    getEvents: () => [
      {
        id: 'event-1',
        name: 'Event',
        type: 'School Event',
        description: '',
        date: '2026-10-01',
        timeIn: '09:00',
        timeOut: '10:00',
        location: 'School',
        audience: 'Section 2A',
      },
    ],
    transaction: async (_, run) =>
      run({
        get: async () => ({ exists: () => true, data: () => before }),
        set: (ref, data) => writes.push({ ref, data }),
      }),
  });
  const input = {
    studentUid: 'student-1',
    eventId: 'event-1',
    checkIn: '2026-10-01T09:00',
    checkOut: '',
    arrival: 'present',
    reason: 'Verified with event staff',
  };
  await controller.save(input);
  assert.equal(writes.length, 3);
  assert.equal(writes[0].data.correctedBy, 'manager-1');
  assert.equal(writes[0].data.recordSource, 'admin-corrected');
  assert.equal(writes[1].data.before, before);
  assert.equal(writes[1].data.after, writes[0].data);
  assert.equal(writes[1].data.reason, input.reason);
  assert.equal(writes[1].data.at, 'server-time');
  assert.equal('checkedOutAt' in writes[0].data, false);
  assert.equal('checkOutLocation' in writes[0].data, false);
  controller.role = 'student_manager';
  await assert.rejects(controller.save(input), { code: 'permission-denied' });
  assert.equal(writes.length, 3);
  controller.role = 'attendance_admin';
  controller.getEvents = () => [{ id: 'event-1', audience: 'Section 1A' }];
  await assert.rejects(controller.save(input), /not assigned/);
  assert.equal(writes.length, 3);
});

test('admin event cards show linked schedules once with separately targeted session actions', async () => {
  const css = fs.readFileSync(path.join(root, 'assets/css/dashboard.css'), 'utf8');
  assert.match(css, /\.admin-event-card-grid\s*\{\s*align-items: start;\s*\}/);
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  let finished = true;
  Object.assign(shared, {
    escapeHtml: String,
    formatEventDate: String,
    getEventStatus: () => 'closed',
    eventStatusBadge: () => '<span>Closed</span>',
    isEventFinished: () => finished,
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    fakeBrowser()
  );
  const events = ['morning', 'afternoon'].map((period, index) => ({
    id: index ? 'day_afternoon' : 'day',
    sessionGroupId: 'day',
    sessionBaseName: 'Day 5',
    sessionPeriod: period,
    name: `Day 5 — ${period}`,
    date: '2026-10-23',
    timeIn: index ? '13:00' : '07:00',
    checkOutCutoff: index ? '17:00' : '12:00',
  }));
  let schedules = 0;
  const state = {
    events,
    can: () => true,
    schedulePresenter: {
      render: () => {
        schedules++;
        return '<div>Both schedules</div>';
      },
    },
  };
  const html = AdminDashboard.prototype.eventCardMarkup.call(state, events[0], true);
  assert.equal(schedules, 1);
  assert.equal((html.match(/<article/g) || []).length, 1);
  assert.match(html, /<h3>Day 5<\/h3>/);
  for (const id of ['day', 'day_afternoon'])
    for (const action of ['edit-event', 'delete-event', 'survey-event'])
      assert.ok(html.includes(`data-${action}="${id}"`));
  assert.match(html, /admin-session-action-label">Morning/);
  assert.match(html, /admin-session-action-label">Afternoon/);
  assert.doesNotMatch(html, /data-manage-geofence/);
  state.can = () => false;
  const restricted = AdminDashboard.prototype.eventCardMarkup.call(state, events[0], true);
  assert.doesNotMatch(restricted, /data-delete-event|data-survey-event/);
  finished = false;
  events[0].duringAttendance = { enabled: true };
  state.can = (action) => action !== 'deleteEvents';
  const ongoing = AdminDashboard.prototype.eventCardMarkup.call(state, events[0], false);
  for (const id of ['day', 'day_afternoon'])
    for (const action of ['edit-event', 'survey-event', 'manage-geofence', 'during-event'])
      assert.ok(ongoing.includes(`data-${action}="${id}"`), `${action} retains session ${id}`);
  assert.match(ongoing, /During attendance · On/);
  assert.match(ongoing, /During attendance · Off/);
  assert.doesNotMatch(ongoing, /data-delete-event/);
  finished = true;
  state.can = () => false;
  state.pastEventList = {};
  state.eventCardMarkup = AdminDashboard.prototype.eventCardMarkup;
  AdminDashboard.prototype.renderPastEvents.call(state);
  assert.equal((state.pastEventList.innerHTML.match(/<article/g) || []).length, 1);
  const timeline = {},
    count = {};
  state.document = { querySelector: (id) => (id === '#adminEventTimeline' ? timeline : count) };
  state.eventTableBody = {};
  state.can = () => true;
  AdminDashboard.prototype.renderAdminEvents.call(state);
  assert.match(
    timeline.innerHTML,
    /<button type="button" class="timeline-item timeline-event-button" data-edit-event="day"/
  );
  assert.match(timeline.innerHTML, /aria-label="Edit Day 5/);
  let edited;
  state.editEvent = (id) => {
    edited = id;
  };
  await AdminDashboard.prototype.handleEventCardAction.call(state, {
    target: {
      closest: (selector) =>
        selector === '[data-edit-event]' ? { dataset: { editEvent: 'day' } } : null,
    },
  });
  assert.equal(edited, 'day');
  assert.match(css, /\.timeline-item:hover\s*\{[^}]*background: var\(--blue-soft\)/);
  assert.match(css, /\.timeline-event-button:focus-visible/);
});

test('correcting a roster-only absence creates real attendance and an audit with no previous document', async () => {
  const { AttendanceCorrectionController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceCorrectionController.js'
  );
  const writes = [];
  const controller = new AttendanceCorrectionController({
    db: {},
    user: { uid: 'admin' },
    role: 'attendance_admin',
    getStudents: () => [{ uid: 'a', accountId: '123', section: '2A', active: true }],
    getEvents: () => [
      {
        id: 'morning',
        name: 'Morning',
        type: 'Activity',
        date: '2026-10-01',
        timeIn: '07:00',
        timeOut: '11:00',
        location: 'School',
        audience: 'All students',
        attendanceRoster: { a: '2A' },
      },
    ],
    transaction: async (_, run) =>
      run({ get: async () => ({ exists: () => false }), set: (ref, data) => writes.push(data) }),
  });
  await controller.save({
    studentUid: 'a',
    eventId: 'morning',
    checkIn: '2026-10-01T07:30',
    checkOut: '2026-10-01T11:00',
    arrival: 'present',
    reason: 'Verified attendance with event staff',
  });
  assert.equal(writes.length, 3);
  assert.equal(writes[0].eventId, 'morning');
  assert.equal(writes[0].studentUid, 'a');
  assert.equal(writes[0].status, 'completed');
  assert.equal(writes[0].recordSource, 'admin-corrected');
  assert.equal(writes[1].before, null);
  assert.equal(writes[1].after, writes[0]);
  assert.equal(writes[1].reason, writes[0].correctionReason);
});

test('shared summaries preserve roster eligibility after a section change and exclude nonparticipants', async () => {
  const { AttendanceSummaryService } = await isolatedModule(
    'assets/js/controllers/reports/AttendanceSummaryService.js'
  );
  const summary = new AttendanceSummaryService({
    closeDate: (event) => new Date(event.close),
    checkoutCloseDate: (event) => new Date(event.end),
    now: () => new Date(10000),
  });
  const student = { uid: 'a', section: '2B' };
  const events = [
    {
      id: 'rostered',
      date: '2026-10-01',
      close: 1000,
      end: 2000,
      audience: 'Section 2A',
      attendanceRoster: { a: '2A' },
    },
    { id: 'other', close: 1000, end: 2000, attendanceRoster: { b: '2B' } },
    { id: 'legacy', close: 1000, end: 2000, audience: 'All students' },
    { id: 'before-enrollment', close: 1000, end: 2000, audience: 'All students' },
  ];
  let result = summary.summarize(student, events, []);
  assert.equal(result.absences.length, 1);
  assert.equal(result.absences[0].id, 'rostered');
  assert.equal(result.unverified.length, 2);
  result = summary.summarize(
    { ...student, createdAt: { toDate: () => new Date(5000) } },
    events,
    []
  );
  assert.equal(result.unverified.length, 0);
  assert.equal(result.absences.length, 1);
  const newlyApproved = { uid: 'new', section: '2A', createdAt: { toDate: () => new Date(500) } };
  const rosteredBeforeApproval = {
    id: 'newly-approved',
    close: 1000,
    end: 2000,
    audience: 'Section 2A',
    attendanceRoster: { a: '2A' },
    rosterCapturedAt: { toDate: () => new Date(400) },
  };
  assert.equal(summary.eligibility(newlyApproved, rosteredBeforeApproval), 'provisional');
  assert.equal(summary.summarize(newlyApproved, [rosteredBeforeApproval], []).unverified.length, 1);
  result = summary.summarize(student, events, [], { coverageConfirmed: false });
  assert.equal(result.absences.length, 0);
  result = summary.summarize(student, events, [], { coverageFrom: '2026-10-02' });
  assert.equal(result.absences.length, 0);
});

test('missed checkout is review, not absence, and completed records leave review', async () => {
  const { AttendanceSummaryService } = await isolatedModule(
    'assets/js/controllers/reports/AttendanceSummaryService.js'
  );
  let now = 1000;
  const summary = new AttendanceSummaryService({
    closeDate: () => new Date(500),
    checkoutCloseDate: () => new Date(2000),
    now: () => new Date(now),
  });
  const event = { id: 'event', attendanceRoster: { a: '2A' }, checkOutClosesAt: true };
  const record = {
    studentUid: 'a',
    eventId: 'event',
    checkedInAt: new Date(100),
    eventDate: '1970-01-01',
  };
  assert.equal(summary.needsReview(record, event), false);
  now = 3000;
  const result = summary.summarize({ uid: 'a' }, [event], [record]);
  assert.equal(result.review.length, 1);
  assert.equal(result.absences.length, 0);
  assert.equal(result.attendedCount, 1);
  assert.equal(summary.needsReview({ ...record, checkedOutAt: new Date(200) }, event), false);
});

test('today totals include scheduled active participants only and no event means zero pending', async () => {
  const { AttendanceSummaryService } = await isolatedModule(
    'assets/js/controllers/reports/AttendanceSummaryService.js'
  );
  const summary = new AttendanceSummaryService({});
  const students = [{ uid: 'a' }, { uid: 'b' }, { uid: 'c', active: false }, { uid: 'd' }];
  const event = { date: '2026-10-01', attendanceRoster: { a: '2A', b: '2A', c: '2A' } };
  const records = [{ studentUid: 'a', eventDate: event.date, checkedInAt: true }];
  const totals = summary.today(students, [event], records, event.date);
  assert.equal(totals.pending, 1);
  assert.equal(totals.expected, 2);
  assert.equal(totals.rate, 50);
  assert.equal(summary.today(students, [], [], event.date).pending, 0);
});

test('submission retries preserve existing attendance and reconcile a competing tab', async () => {
  const { AttendanceSubmissionService } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceSubmissionService.js'
  );
  let writes = 0,
    reads = 0;
  const snapshot = (exists) => ({ exists: () => exists, data: () => ({ checkedInAt: true }) });
  const service = new AttendanceSubmissionService({
    read: async () => snapshot(true),
    write: async () => writes++,
  });
  const request = {
    reference: { id: 'a_event' },
    matches: (record) => Boolean(record.checkedInAt),
    payload: {},
  };
  assert.equal((await service.submit(request)).state, 'existing');
  assert.equal(writes, 0);
  service.read = async () => snapshot(++reads > 1);
  service.write = async () => {
    writes++;
    throw Object.assign(new Error('Duplicate rejected'), { code: 'permission-denied' });
  };
  assert.equal((await service.submit(request)).state, 'existing');
  assert.equal(writes, 1);
});

test('acknowledged save with failed confirmation is not reported as a failed save', async () => {
  const { AttendanceSubmissionService } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceSubmissionService.js'
  );
  let reads = 0;
  const service = new AttendanceSubmissionService({
    read: async () => {
      if (++reads === 1) return { exists: () => false };
      throw new Error('Offline');
    },
    write: async () => {},
  });
  const request = { reference: { id: 'a_event' }, matches: () => true, payload: {} };
  assert.equal((await service.submit(request)).state, 'confirmation-pending');
  assert.equal(service.pending.size, 0);
  service.read = async () => ({ exists: () => false });
  service.write = async () => {
    throw new Error('Write rejected');
  };
  await assert.rejects(service.submit(request), /Write rejected/);
});

test('concurrent submission is blocked while the first operation is pending', async () => {
  const { AttendanceSubmissionService } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceSubmissionService.js'
  );
  let finish;
  const service = new AttendanceSubmissionService({
    read: async () => ({ exists: () => false }),
    write: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const request = { reference: { id: 'a_event' }, matches: () => true, payload: {} };
  const first = service.submit(request);
  await Promise.resolve();
  assert.equal((await service.submit(request)).state, 'busy');
  finish();
  assert.equal((await first).state, 'confirmation-pending');
  assert.equal(service.pending.size, 0);
});

for (const outcome of ['late', 'closed', 'cancelled']) {
  test(`GPS crossing a cutoff handles ${outcome} before writing`, async () => {
    const writes = [],
      publications = [];
    const { StudentAttendanceController } = await isolatedModule(
      'assets/js/controllers/attendance/StudentAttendanceController.js',
      attendanceMocks({
        setDoc: async (...args) => writes.push(args),
        getDocFromServer: async (reference) => ({
          id: reference.id,
          exists: () => reference.collection === 'faceRegistrations' || writes.length > 0,
          data: () =>
            reference.collection === 'faceRegistrations'
              ? { registered: true }
              : {
                  studentUid: 'student-1',
                  eventId: 'event',
                  checkedInAt: true,
                  arrivalStatus: 'late',
                },
        }),
      }),
      { document: gridDocument }
    );
    let begins = 0;
    const checkIn = {
      begin: async () =>
        ++begins === 1
          ? { available: true, arrivalStatus: 'present' }
          : outcome === 'cancelled'
            ? { available: false, cancelled: true }
            : { available: true, arrivalStatus: 'late' },
      policy: {
        evaluateCheckIn: () =>
          outcome === 'closed' ? { available: false } : { available: true, arrivalStatus: 'late' },
      },
    };
    const controller = new StudentAttendanceController({
      getState: () => ({ events: [{ id: 'event', requiresGeofence: true }], attendance: [] }),
      setFaceRegistration() {},
      checkIn,
      bridge: { publish: (...args) => publications.push(args) },
    });
    controller.verifiedGeofenceLocation = async () => ({ latitude: 14, longitude: 121 });
    let locationProofs = 0;
    controller.securityApi = {
      call: async (route, user, body) => {
        locationProofs++;
        assert.equal(route, '/v1/student/attendance-location');
        assert.equal(body.action, 'in');
        assert.equal(body.eventId, 'event');
      },
    };
    const button = { dataset: { attendEvent: 'event' } };
    await controller.handleEventClick({
      target: { closest: (selector) => (selector === '[data-attend-event]' ? button : null) },
    });
    assert.equal(writes.length, outcome === 'late' ? 2 : 0);
    assert.equal(locationProofs, outcome === 'late' ? 1 : 0);
    if (writes.length) assert.equal(writes[0][1].arrivalStatus, 'late');
    else assert.equal(button.disabled, false);
  });
}

test('a rejected backend location proof never writes attendance or publishes success', async () => {
  const writes = [],
    publications = [];
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({
      setDoc: async (...args) => writes.push(args),
      getDocFromServer: async (reference) => ({
        id: reference.id,
        exists: () => reference.collection === 'faceRegistrations',
        data: () => ({ registered: true }),
      }),
    }),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({
    getState: () => ({ events: [{ id: 'event', requiresGeofence: true }], attendance: [] }),
    setFaceRegistration() {},
    checkIn: { begin: async () => ({ available: true, arrivalStatus: 'present' }) },
    bridge: { publish: (...args) => publications.push(args) },
  });
  controller.verifiedGeofenceLocation = async () => ({
    latitude: 14,
    longitude: 121,
    accuracy: 1,
    distanceMeters: 0,
  });
  let attempts = 0;
  controller.securityApi = {
    call: async () => {
      attempts++;
      throw Error('Outside the attendance area.');
    },
  };
  const button = { dataset: { attendEvent: 'event' } };
  await controller.handleEventClick({
    target: { closest: (selector) => (selector === '[data-attend-event]' ? button : null) },
  });
  assert.equal(attempts, 1);
  assert.equal(writes.length, 0);
  assert.equal(publications.length, 0);
  assert.equal(button.disabled, false);
});

test('history reads are bounded, date-filtered, and use server document cursors', async () => {
  const { AttendanceRepository } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js'
  );
  const requests = [],
    docs = [{ id: 'one', data: () => ({ eventDate: '2026-10-01' }) }];
  const repository = new AttendanceRepository({}, async (reference) => {
    requests.push(reference);
    return { docs };
  });
  const result = await repository.page({ from: '2026-10-01', to: '2026-10-02', size: 1 });
  assert.equal(result.more, true);
  assert.equal(result.cursor, docs[0]);
  assert.match(JSON.stringify(requests[0]), /eventDate.*desc/);
  assert.match(JSON.stringify(requests[0]), /2026-10-01/);
  assert.match(JSON.stringify(requests[0]), /limit/);
  await repository.page({ cursor: result.cursor });
  assert.equal(
    requests[1].some((item) => item?.cursor === result.cursor),
    true
  );
  await repository.page({
    event: 'day',
    eventIds: ['day', 'day_afternoon'],
    from: '2026-10-01',
    to: '2026-10-01',
  });
  assert.match(JSON.stringify(requests[2]), /eventId.*in.*day_afternoon/);
  await repository.page({ event: 'single' });
  assert.match(JSON.stringify(requests[3]), /eventId.*==.*single/);
});

test('dashboard attendance range follows Philippine midnight and retains only unfinished earlier dates', async () => {
  const { DailyAttendanceClock } =
    await import('../../assets/js/controllers/attendance/DailyAttendanceClock.js');
  const now = new Date('2026-11-03T00:10:00+08:00'),
    close = (e) => new Date(e.close);
  const events = [
    { date: '2026-10-01', close: '2026-10-01T17:00:00+08:00' },
    { date: '2026-11-02', close: '2026-11-03T00:30:00+08:00' },
  ];
  assert.deepEqual(DailyAttendanceClock.attendanceRange(events, close, now), {
    from: '2026-11-02',
    to: '2026-11-03',
  });
  assert.deepEqual(
    DailyAttendanceClock.attendanceRange(events, close, new Date('2026-11-03T00:31:00+08:00')),
    { from: '2026-11-03', to: '2026-11-03' }
  );
  assert.deepEqual(DailyAttendanceClock.attendanceRange([], close, now), {
    from: '2026-11-03',
    to: '2026-11-03',
  });
});

test('history filters use historical sections and pagination discards stale responses', async () => {
  const browser = fakeBrowser();
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js',
    {},
    browser
  );
  let finish,
    calls = 0;
  const rows = [],
    errors = [];
  const repository = {
    page: () =>
      ++calls === 1
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve({
            records: [{ id: 'new', studentUid: 'a', eventId: 'event', eventDate: '2026-10-01' }],
            more: false,
          }),
  };
  const controller = new AttendanceHistoryController({
    repository,
    getStudents: () => [{ uid: 'a', section: '2B', firstName: 'Apollo' }],
    getEvents: () => [{ id: 'event', attendanceRoster: { a: '2A' } }],
    summary: { needsReview: () => true },
    render: (records) => rows.push(records),
    notify: (...args) => errors.push(args),
  });
  controller.initialize();
  controller.initialize();
  browser.document.querySelector('#attendanceSection').value = '2A';
  browser.document.querySelector('#attendanceStatus').value = 'review';
  browser.document.querySelector('#attendanceStudentSearch').value = 'apollo';
  const old = controller.reload();
  const recent = controller.reload();
  await recent;
  finish({ records: [{ id: 'stale' }], more: true });
  await old;
  assert.equal(controller.records.length, 1);
  assert.equal(controller.filtered()[0].id, 'new');
  browser.document.querySelector('#attendanceFromDate').value = '2026-10-02';
  browser.document.querySelector('#attendanceToDate').value = '2026-10-01';
  await controller.reload();
  assert.equal(errors.at(-1)[0], 'Invalid date range');
  assert.equal(calls, 2);
  controller.dispose();
});

test('student profile history is fetched by UID in pages of 50 and excludes stale selections', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  const requests = [];
  let page = 0;
  const records = (count) =>
    Array.from({ length: count }, (_, index) => ({
      id: `${page}-${index}`,
      data: () => ({ studentUid: 'student', eventDate: '2026-11-03' }),
    }));
  Object.assign(shared, {
    activeView: 'modify-students',
    db: {},
    collection: (_, name) => name,
    doc: (_, _name, uid) => uid,
    where: (...values) => ({ where: values }),
    orderBy: (...values) => ({ orderBy: values }),
    query: (...values) => values,
    getDocFromServer: async (uid) => ({
      exists: () => true,
      data: () => ({ uid, firstName: 'Verified' }),
    }),
    getDocsFromServer: async (reference) => {
      requests.push(reference);
      page++;
      return { docs: records(page === 1 ? 50 : 3) };
    },
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    fakeBrowser()
  );
  const state = { can: () => true, scope: { initialized: true }, renderSelectedStudent() {} };
  await AdminDashboard.prototype.loadStudentDetail.call(state, 'student');
  assert.equal(state.studentDetailAttendance.length, 50);
  assert.equal(state.studentDetailMore, true);
  assert.deepEqual(Array.from(requests[0][1].where), ['studentUid', '==', 'student']);
  assert.equal(requests[0].at(-1).limit, 50);
  const cursor = state.studentDetailCursor;
  await AdminDashboard.prototype.loadStudentDetail.call(state, 'student', true);
  assert.equal(requests[1].at(-2).cursor, cursor);
  assert.equal(state.studentDetailAttendance.length, 53);
  assert.equal(state.studentDetailMore, false);
  let finish;
  shared.getDocsFromServer = async () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  // A separate module captures the deferred source so leaving the selected UID
  // while the request is in flight cannot paint the previous student's details.
  const delayed = await isolatedModule('assets/js/admin/AdminDashboard.js', shared, fakeBrowser());
  const pending = delayed.AdminDashboard.prototype.loadStudentDetail.call(state, 'old-student');
  await new Promise((resolve) => setImmediate(resolve));
  state.selectedManagedStudentUid = 'new-student';
  finish({ docs: [] });
  await pending;
  assert.equal(state.studentDetailProfile, null);
  assert.equal(state.selectedManagedStudentUid, 'new-student');
});

test('Present Today directory combines multiple sections with course filters and clear actions', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  Object.assign(shared, { activeView: 'modify-students', escapeHtml: String });
  const browser = fakeBrowser(),
    { AdminDashboard } = await isolatedModule('assets/js/admin/AdminDashboard.js', shared, browser);
  const { StudentSectionFilter } = await isolatedModule(
    'assets/js/controllers/students/StudentSectionFilter.js'
  );
  const { DailyAttendanceClock } = await isolatedModule(
    'assets/js/controllers/attendance/DailyAttendanceClock.js'
  );
  const state = {
    document: browser.document,
    students: ['2A', '2B', '1A', '2B'].map((section, index) => ({
      uid: String(index),
      section,
      course: index === 1 ? 'BSMB' : 'BSA',
      lastName: String(index),
      accountId: String(index),
    })),
    directoryAttendance: ['0', '1', '2'].map((studentUid) => ({
      studentUid,
      eventDate: DailyAttendanceClock.dateKey(),
    })),
    directoryAttendanceReady: true,
    attendance: [],
    fines: [],
    presenceByUid: new Map(),
    legacyPresenceByUid: new Map(),
    faceRegistrationsByUid: new Map(),
    studentPage: 1,
    studentPageSize: 10,
    studentDirectoryMediaQuery: { matches: false },
    can: () => false,
    getStudentPresence: () => ({ status: 'offline', label: 'Offline' }),
    studentActions: { render: () => '' },
    renderSelectedStudent() {},
    renderAdminAttendance() {},
    resetStudentDirectoryPage() {
      this.studentPage = 1;
    },
  };
  for (const name of [
    'studentSearch',
    'studentCourseFilter',
    'studentFaceFilter',
    'studentAccountFilter',
    'studentAttendanceFilter',
    'studentFineFilter',
    'studentSort',
    'studentTableBody',
    'studentMobileCards',
    'studentPagination',
    'studentPageInfo',
    'previousStudentPage',
    'nextStudentPage',
  ])
    state[name] = browser.document.querySelector('#' + name);
  state.studentSearch.value = '';
  for (const name of [
    'studentCourseFilter',
    'studentFaceFilter',
    'studentAccountFilter',
    'studentFineFilter',
  ])
    state[name].value = 'all';
  state.studentAttendanceFilter.value = 'present';
  state.studentSort.value = 'name';
  state.studentSectionPicker = new StudentSectionFilter({
    root: browser.document.querySelector('#studentSectionFilter'),
    document: browser.document,
    escapeHtml: String,
    onChange() {},
  });
  state.studentSectionPicker.selected.add('2A');
  state.studentSectionPicker.selected.add('2B');
  AdminDashboard.prototype.renderStudents.call(state);
  assert.equal(
    browser.document.querySelector('#studentResultCount').textContent,
    '2 matching students · D1 directory'
  );
  state.studentCourseFilter.value = 'BSMB';
  AdminDashboard.prototype.renderStudents.call(state);
  assert.equal(
    browser.document.querySelector('#studentResultCount').textContent,
    '1 matching student · D1 directory'
  );
  state.studentCourseFilter.value = 'all';
  state.studentSectionPicker.reset();
  AdminDashboard.prototype.renderStudents.call(state);
  assert.equal(
    browser.document.querySelector('#studentResultCount').textContent,
    '3 matching students · D1 directory'
  );
  assert.equal(state.studentAttendanceFilter.value, 'present');
  state.studentSectionPicker.selected.add('2A');
  state.studentPage = 3;
  AdminDashboard.prototype.openStudentAttendanceDirectory.call(state, 'present');
  assert.equal(state.studentSectionPicker.selected.size, 0);
  assert.equal(state.studentAttendanceFilter.value, 'present');
  assert.equal(state.studentPage, 1);
  AdminDashboard.prototype.handleClearStudentFiltersClick.call(state);
  assert.equal(state.studentAttendanceFilter.value, 'all');
  AdminDashboard.prototype.renderStudents.call(state);
  assert.equal(
    browser.document.querySelector('#studentResultCount').textContent,
    '4 matching students · D1 directory'
  );
});

test('attendance history filters late arrivals and redraws immediately while searching', async () => {
  const browser = fakeBrowser();
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js',
    {},
    browser
  );
  const rendered = [];
  const controller = new AttendanceHistoryController({
    repository: {},
    getStudents: () => [
      { uid: 'late', firstName: 'Late' },
      { uid: 'present', firstName: 'Present' },
      { uid: 'absent', firstName: 'Absent' },
    ],
    getEvents: () => [],
    summary: { needsReview: () => false },
    render: (records) => rendered.push(records),
    notify() {},
  });
  controller.initialize();
  controller.records = [
    { id: 'late', studentUid: 'late', arrivalStatus: 'late' },
    { id: 'present', studentUid: 'present', arrivalStatus: 'present' },
  ];
  const status = browser.document.querySelector('#attendanceStatus');
  status.value = 'late';
  await status.emit('change');
  assert.deepEqual(
    rendered.at(-1).map((record) => record.id),
    ['late']
  );
  const search = browser.document.querySelector('#attendanceStudentSearch');
  search.value = 'present';
  await search.emit('input');
  assert.deepEqual(rendered.at(-1), []);
  search.value = '';
  await search.emit('input');
  controller.records.push({
    id: 'absent',
    studentUid: 'absent',
    status: 'absent',
    arrivalStatus: 'absent',
  });
  status.value = 'absent';
  await status.emit('change');
  assert.deepEqual(
    rendered.at(-1).map((record) => record.id),
    ['absent']
  );
  status.value = '';
  await status.emit('change');
  const sort = browser.document.querySelector('#attendanceSort');
  sort.value = 'name-desc';
  await sort.emit('change');
  assert.equal(
    controller
      .sortForDisplay(rendered.at(-1))
      .map((record) => record.id)
      .join(','),
    'present,late,absent'
  );
  controller.dispose();
});

test('checked-in filter includes completed, late, review and legacy arrivals but never rows without a saved check-in', async () => {
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js'
  );
  const events = ['morning', 'afternoon'].map((sessionPeriod, index) => ({
    id: index ? 'day_afternoon' : 'day',
    sessionGroupId: 'day',
    sessionPeriod,
    date: '2026-10-23',
    timeIn: index ? '13:00' : '07:00',
  }));
  const controller = new AttendanceHistoryController({
    getStudents: () => [{ uid: 'a', section: '2A' }],
    getEvents: () => events,
    summary: { needsReview: (record) => record.id === 'review' },
  });
  controller.records = [
    {
      id: 'completed',
      studentUid: 'a',
      eventId: 'day',
      checkedInAt: { seconds: 1 },
      checkedOutAt: { seconds: 2 },
      status: 'completed',
    },
    {
      id: 'review',
      studentUid: 'a',
      eventId: 'day_afternoon',
      checkedInAt: { seconds: 3 },
      arrivalStatus: 'late',
    },
    { id: 'legacy', studentUid: 'a', eventId: 'day', attendedAt: { seconds: 1 } },
    {
      id: 'partial',
      studentUid: 'a',
      eventId: 'day',
      checkedOutAt: { seconds: 2 },
      status: 'checkout-only',
    },
    { id: 'absent', studentUid: 'a', eventId: 'day', status: 'absent' },
    { id: 'pending', studentUid: 'a', eventId: 'day', status: 'pending' },
    { id: 'deleted', studentUid: 'missing', eventId: 'day', checkedInAt: { seconds: 1 } },
  ];
  controller.applied = { event: 'day', session: 'both', status: 'checked-in' };
  assert.equal(
    controller
      .filtered()
      .map((record) => record.id)
      .join(','),
    'completed,review,legacy,deleted'
  );
  controller.applied.session = 'afternoon';
  assert.equal(
    controller
      .filtered()
      .map((record) => record.id)
      .join(','),
    'review'
  );
  controller.applied.session = 'both';
  controller.applied.status = 'completed';
  assert.equal(
    controller
      .filtered()
      .map((record) => record.id)
      .join(','),
    'completed,partial'
  );
});

test('attendance history sorts arrivals before pagination and redraws when sorting changes', async () => {
  const browser = fakeBrowser();
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js',
    {},
    browser
  );
  let shown;
  const controller = new AttendanceHistoryController({
    repository: {},
    getStudents: () => [],
    getEvents: () => [],
    summary: { needsReview: () => false },
    render: (records) => {
      shown = records;
    },
    notify() {},
    pageSize: 2,
    prepareRecords: (records) => controller.sortForDisplay(records),
  });
  controller.initialize();
  controller.more = false;
  controller.records = [
    { id: 'early', studentId: 'Z', checkedInAt: { seconds: 1 } },
    { id: 'none', studentId: 'A' },
    { id: 'latest', studentId: 'B', checkedInAt: { seconds: 3 } },
  ];
  controller.draw();
  assert.deepEqual(
    Array.from(shown, (r) => r.id),
    ['latest', 'early']
  );
  await controller.onNext();
  assert.deepEqual(
    Array.from(shown, (r) => r.id),
    ['none']
  );
  const sort = browser.document.querySelector('#attendanceSort');
  sort.value = 'check-in-asc';
  await sort.emit('change');
  assert.equal(controller.page, 0);
  assert.deepEqual(
    Array.from(shown, (r) => r.id),
    ['early', 'latest']
  );
  sort.value = 'no-check-in';
  await sort.emit('change');
  assert.deepEqual(
    Array.from(shown, (r) => r.id),
    ['none', 'latest']
  );
  controller.records.push({ id: 'new', studentId: 'C', checkedInAt: { seconds: 4 } });
  sort.value = 'check-in-desc';
  await sort.emit('change');
  assert.deepEqual(
    Array.from(shown, (r) => r.id),
    ['new', 'latest']
  );
  controller.records[0].checkedOutAt = { seconds: 999 };
  controller.draw();
  assert.deepEqual(
    Array.from(shown, (r) => r.id),
    ['new', 'latest']
  );
  controller.dispose();
});

test('course dropdown filters immediately, recognizes legacy spelling and keeps sorting independent', async () => {
  const browser = fakeBrowser();
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js',
    {},
    browser
  );
  let shown;
  const controller = new AttendanceHistoryController({
    repository: {},
    getStudents: () => [
      { uid: 'a', course: 'BSInfo Tech' },
      { uid: 'b', course: 'BSA' },
    ],
    getEvents: () => [],
    summary: { needsReview: () => false },
    render: (rows) => {
      shown = rows;
    },
    notify() {},
  });
  controller.initialize();
  controller.more = false;
  controller.records = [
    { id: 'a', studentUid: 'a' },
    { id: 'b', studentUid: 'b' },
    { id: 'deleted', studentUid: 'missing', studentCourse: 'BS Info Tech' },
  ];
  const course = browser.document.querySelector('#attendanceCourse');
  course.value = 'BS Info Tech';
  await course.emit('change');
  assert.deepEqual(
    Array.from(shown, (r) => r.id),
    ['a', 'deleted']
  );
  assert.equal(controller.filters().sort, '');
  course.value = 'BSFI';
  await course.emit('change');
  assert.equal(shown.length, 0);
  course.value = '';
  await course.emit('change');
  assert.equal(shown.length, 3);
  controller.dispose();
});

test('attendance views keep each student session pair on one page and filter each period independently', async () => {
  const browser = fakeBrowser();
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js',
    {},
    browser
  );
  const sessions = [
    {
      id: 'morning',
      sessionGroupId: 'day',
      sessionPeriod: 'morning',
      date: '2026-10-22',
      timeIn: '07:00',
    },
    {
      id: 'afternoon',
      sessionGroupId: 'day',
      sessionPeriod: 'afternoon',
      date: '2026-10-22',
      timeIn: '13:00',
    },
  ];
  let shown;
  const controller = new AttendanceHistoryController({
    repository: {},
    getStudents: () => [
      { uid: 'a', firstName: 'Ana' },
      { uid: 'b', firstName: 'Ben' },
    ],
    getEvents: () => sessions,
    summary: { needsReview: () => false },
    notify() {},
    pageSize: 1,
    render: (rows) => {
      shown = rows;
    },
    prepareRecords: (rows) => controller.sortForDisplay(rows),
  });
  controller.initialize();
  controller.more = false;
  controller.records = [
    { id: 'a_m', studentUid: 'a', eventId: 'morning', checkedInAt: 100 },
    { id: 'b_a', studentUid: 'b', eventId: 'afternoon', checkedInAt: 400 },
    { id: 'a_a', studentUid: 'a', eventId: 'afternoon', checkedInAt: 300 },
    { id: 'b_m', studentUid: 'b', eventId: 'morning', checkedInAt: 200 },
  ];
  browser.document.querySelector('#adminAttendanceEventFilter').value = 'morning';
  const session = browser.document.querySelector('#attendanceSession');
  session.value = 'both';
  await session.emit('change');
  assert.deepEqual(
    Array.from(shown, (r) => r.id),
    ['b_m', 'b_a']
  );
  await controller.onNext();
  assert.deepEqual(
    Array.from(shown, (r) => r.id),
    ['a_m', 'a_a']
  );
  session.value = 'morning';
  await session.emit('change');
  assert.deepEqual(
    Array.from(shown, (r) => r.id),
    ['b_m']
  );
  assert.equal(controller.page, 0);
  session.value = 'afternoon';
  await session.emit('change');
  assert.deepEqual(
    Array.from(shown, (r) => r.id),
    ['b_a']
  );
  controller.dispose();
});

test('unified student card routes actions to the live session and blocks buttons in the gap', async () => {
  const browser = fakeBrowser();
  let now = +new Date('2026-10-22T08:00:00+08:00');
  class Clock extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  }
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  Object.assign(shared, {
    escapeHtml: String,
    currentUser: { uid: 'a' },
    formatEventTime: String,
    formatEventDate: String,
    getEventStatus: () => 'open',
    eventStatusBadge: () => '<span>Status</span>',
    isCheckoutAvailable: () => false,
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    { ...browser, Date: Clock }
  );
  const pair = [
    {
      id: 'day',
      sessionGroupId: 'day',
      sessionPeriod: 'morning',
      sessionBaseName: 'Day 4',
      name: 'Day 4 — Morning',
      date: '2026-10-22',
      timeIn: '07:00',
      checkOutCutoff: '12:30',
      audience: 'All students',
    },
    {
      id: 'day_afternoon',
      sessionGroupId: 'day',
      sessionPeriod: 'afternoon',
      sessionBaseName: 'Day 4',
      name: 'Day 4 — Afternoon',
      date: '2026-10-22',
      timeIn: '13:25',
      checkOutCutoff: '17:25',
      audience: 'All students',
    },
  ];
  const state = {
    document: browser.document,
    view: 'events',
    events: pair,
    attendance: [],
    studentProfile: { section: '2A' },
    attendanceCheckInController: {
      policy: { evaluateCheckIn: () => ({ available: true, arrivalStatus: 'present' }) },
    },
    attendanceController: { syncLoadingButtons() {} },
    schedulePresenter: { render: () => 'schedules' },
    renderAttendanceSummary() {},
    updateMarkup(target, html) {
      target.innerHTML = html;
    },
  };
  state.currentEventsForStudent = () =>
    StudentDashboard.prototype.currentEventsForStudent.call(state);
  const draw = () => {
    StudentDashboard.prototype.renderEvents.call(state);
    return browser.document.querySelector('#studentEventGrid').innerHTML;
  };
  let html = draw();
  assert.equal((html.match(/class="event-card"/g) || []).length, 1);
  assert.match(html, /data-attend-event="day"/);
  assert.match(html, /<h3>Day 4<\/h3>/);
  now = +new Date('2026-10-22T12:45:00+08:00');
  html = draw();
  assert.match(html, /Afternoon not open yet/);
  assert.doesNotMatch(html, /data-attend-event|data-check-out-event/);
  now = +new Date('2026-10-22T14:00:00+08:00');
  html = draw();
  assert.match(html, /data-attend-event="day_afternoon"/);
  assert.doesNotMatch(html, /data-attend-event="day"/);
  now = +new Date('2026-10-22T18:00:00+08:00');
  assert.match(draw(), /No open or upcoming events/);
});

test('event-required history waits for a selection before fetching records', async () => {
  const browser = fakeBrowser();
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js',
    {},
    browser
  );
  let reads = 0,
    state;
  const controller = new AttendanceHistoryController({
    requireEvent: true,
    repository: {
      page: async () => {
        reads++;
        return { records: [], more: false };
      },
    },
    getStudents: () => [],
    getEvents: () => [],
    summary: { needsReview: () => false },
    render: (_, next) => {
      state = next;
    },
    notify() {},
  });
  controller.initialize();
  await controller.reload();
  assert.equal(reads, 0);
  assert.equal(state.chooseEvent, true);
  browser.document.querySelector('#adminAttendanceEventFilter').value = 'event';
  await controller.reload();
  assert.equal(reads, 1);
  assert.equal(state.verified, true);
  browser.document.querySelector('#adminAttendanceEventFilter').value = '';
  await controller.reload();
  assert.equal(state.chooseEvent, true);
  assert.equal(reads, 1);
  controller.dispose();
});

test('seven-student pagination includes projected rows and clamps the final page', async () => {
  const browser = fakeBrowser();
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js',
    {},
    browser
  );
  const projected = Array.from({ length: 15 }, (_, index) => ({
    id: String(index),
    displayOnly: true,
  }));
  let shown;
  const controller = new AttendanceHistoryController({
    repository: {},
    getStudents: () => [],
    getEvents: () => [],
    summary: { needsReview: () => false },
    notify() {},
    pageSize: 7,
    prepareRecords: () => projected,
    render: (records) => {
      shown = records;
    },
  });
  controller.initialize();
  controller.more = false;
  controller.draw();
  assert.equal(shown.length, 7);
  assert.equal(shown[0].id, '0');
  await controller.onNext();
  assert.equal(shown.length, 7);
  assert.equal(shown[0].id, '7');
  await controller.onNext();
  assert.equal(shown.length, 1);
  assert.equal(shown[0].id, '14');
  assert.equal(controller.next.disabled, true);
  controller.onPrevious();
  assert.equal(shown[0].id, '7');
  controller.dispose();
});

test('analytics separates late check-ins, completed attendance, partial checkout and true absence', async () => {
  const { AttendanceAnalyticsController } = await isolatedModule(
    'assets/js/controllers/reports/AttendanceAnalyticsController.js'
  );
  const event = {
    id: 'event',
    date: '2026-10-14',
    audience: 'All students',
    attendanceRoster: { late: '2A', missed: '2A', out: '2A', absent: '3A' },
  };
  const controller = new AttendanceAnalyticsController({
    getEvents: () => [event],
    getStudents: () => [],
    closeDate: () => new Date(1000),
    now: () => new Date(2000),
  });
  controller.records = [
    {
      studentUid: 'late',
      eventId: 'event',
      checkedInAt: true,
      checkedOutAt: true,
      arrivalStatus: 'late',
    },
    { studentUid: 'missed', eventId: 'event', checkedInAt: true },
    { studentUid: 'out', eventId: 'event', checkedOutAt: true },
  ];
  const rows = controller.rows('2026-10-14');
  assert.equal(rows.filter((row) => row.present).length, 2);
  assert.equal(rows.filter((row) => row.late).length, 1);
  assert.equal(rows.filter((row) => row.completed).length, 1);
  assert.equal(rows.filter((row) => row.missed).length, 1);
  assert.equal(rows.filter((row) => row.checkout).length, 1);
  assert.equal(rows.filter((row) => row.absent).length, 1);
  assert.equal(controller.rows('2026-10-14', 'event', '3A').length, 1);
  controller.now = () => new Date(500);
  assert.equal(controller.rows('2026-10-14').filter((row) => row.absent || row.missed).length, 0);
});

test('daily attendance resets at Philippine midnight and catches up after a sleeping tab', async () => {
  const { DailyAttendanceClock } = await isolatedModule(
    'assets/js/controllers/attendance/DailyAttendanceClock.js'
  );
  let now = new Date('2026-10-14T15:59:59Z'),
    callback,
    delay,
    changes = 0;
  const handlers = new Map();
  const target = {
    addEventListener: (type, handler) => handlers.set(type, handler),
    removeEventListener: (type) => handlers.delete(type),
    clearTimeout() {},
    setTimeout(handler, ms) {
      callback = handler;
      delay = ms;
      return 1;
    },
  };
  const clock = new DailyAttendanceClock({
    window: target,
    document: target,
    now: () => now,
    onDayChange: () => changes++,
  });
  clock.initialize();
  clock.initialize();
  assert.equal(delay, 1000);
  assert.equal(clock.day, '2026-10-14');
  now = new Date('2026-10-14T16:00:00Z');
  callback();
  assert.equal(clock.day, '2026-10-15');
  assert.equal(changes, 1);
  handlers.get('focus')();
  assert.equal(changes, 1);
  now = new Date('2026-10-16T01:00:00Z');
  handlers.get('visibilitychange')();
  assert.equal(clock.day, '2026-10-16');
  assert.equal(changes, 2);
  clock.dispose();
  assert.equal(handlers.size, 0);
});

test('attendance verification times out and a server retry restores confirmed status', async () => {
  const { AttendanceSyncService } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceController.js',
    {
      currentUser: { getIdTokenResult: async () => ({ claims: {} }) },
      currentUserRole: 'head_admin',
      formatEventTime: (value) => value,
    }
  );
  const states = [],
    timers = new Map();
  let sequence = 0;
  const service = new AttendanceSyncService({
    reference: {},
    onRecords() {},
    onStatus: (status) => states.push(status),
    schedule: (callback) => {
      timers.set(++sequence, callback);
      return sequence;
    },
    cancel: (timer) => timers.delete(timer),
  });
  service.start();
  assert.equal(states.at(-1).state, 'connecting');
  timers.get(1)();
  assert.equal(states.at(-1).state, 'error');
  assert.match(states.at(-1).error.message, /timed out/);
  await service.syncNow();
  assert.equal(states.at(-1).state, 'live');
  service.stop();
  assert.equal(timers.size, 0);
});

test('attendance verification invokes browser timers with their global receiver', async () => {
  let scheduled = 0;
  const { AttendanceSyncService } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceController.js',
    { currentUser: {}, currentUserRole: 'head_admin', formatEventTime: (value) => value },
    {
      timerHost: true,
      setTimeout: function () {
        assert.equal(this.timerHost, true);
        scheduled++;
        return 1;
      },
      clearTimeout: function () {
        assert.equal(this.timerHost, true);
      },
    }
  );
  const service = new AttendanceSyncService({ reference: {}, onRecords() {}, onStatus() {} });
  service.start();
  assert.equal(scheduled, 1);
  service.stop();
});

test('native location uses precise permission and shares an in-flight request', async () => {
  const { DeviceLocationService } = await isolatedModule(
    'assets/js/controllers/location/DeviceLocationService.js'
  );
  let requests = 0,
    permissions = 0,
    resolvePosition;
  const plugin = {
    checkPermissions: async () => ({ location: 'prompt' }),
    requestPermissions: async () => {
      permissions++;
      return { location: 'granted' };
    },
    getCurrentPosition: () => {
      requests++;
      return new Promise((resolve) => {
        resolvePosition = resolve;
      });
    },
  };
  const service = new DeviceLocationService({
    native: () => ({ isNative: true, geolocation: plugin }),
    document: {},
  });
  const first = service.read(),
    second = service.read();
  assert.equal(first, second);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(permissions, 1);
  assert.equal(requests, 1);
  const position = { coords: { latitude: 10, longitude: 124, accuracy: 5 } };
  resolvePosition(position);
  assert.equal(await first, position);
  assert.equal(service.pending, null);
});

test('native location denial does not request GPS and background results are rejected', async () => {
  const { DeviceLocationService } = await isolatedModule(
    'assets/js/controllers/location/DeviceLocationService.js'
  );
  let requests = 0,
    onVisibility,
    resolvePosition;
  const document = {
    visibilityState: 'visible',
    addEventListener: (_, listener) => {
      onVisibility = listener;
    },
    removeEventListener() {},
  };
  const plugin = {
    checkPermissions: async () => ({ location: 'denied' }),
    requestPermissions: async () => ({ location: 'denied' }),
    getCurrentPosition: () => {
      requests++;
      return new Promise((resolve) => {
        resolvePosition = resolve;
      });
    },
  };
  const service = new DeviceLocationService({
    native: () => ({ isNative: true, geolocation: plugin }),
    document,
  });
  await assert.rejects(service.read(), (error) => error.locationErrorCode === 1);
  assert.equal(requests, 0);
  plugin.checkPermissions = async () => ({ location: 'granted' });
  const pending = service.read();
  await new Promise((resolve) => setTimeout(resolve, 0));
  document.visibilityState = 'hidden';
  onVisibility();
  document.visibilityState = 'visible';
  resolvePosition({ coords: {} });
  await assert.rejects(pending, /paused/);
});

test('student attendance pages retain filters and clamp after records change', async () => {
  const browser = fakeBrowser();
  const { StudentAttendanceListController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceListController.js',
    {},
    browser
  );
  const controller = new StudentAttendanceListController({
    summary: { needsReview: (record) => record.review },
    getEvents: () => [],
    render() {},
    pageSize: 1,
  });
  controller.initialize();
  browser.document.querySelector('#studentAttendanceStatus').value = 'review';
  const records = [
    { id: '1', review: true },
    { id: '2', review: false },
    { id: '3', review: true },
  ];
  assert.equal(controller.select(records)[0].id, '1');
  controller.page++;
  assert.equal(controller.select(records)[0].id, '3');
  assert.equal(controller.select([records[0]])[0].id, '1');
  assert.equal(controller.page, 0);
  controller.dispose();
  controller.dispose();
});

test('unknown network outcomes do not falsely claim a save was accepted', async () => {
  const { AttendanceSubmissionService } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceSubmissionService.js'
  );
  let reads = 0;
  const service = new AttendanceSubmissionService({
    read: async () => {
      if (++reads === 1) return { exists: () => false };
      throw new Error('Offline');
    },
    write: async () => {
      throw Object.assign(new Error('Connection lost'), { code: 'unavailable' });
    },
  });
  assert.equal(
    (await service.submit({ reference: { id: 'a_event' }, matches: () => true, payload: {} }))
      .state,
    'unknown'
  );
});

test('loading sparse matches fills the current page before advancing and live watch is disposed', async () => {
  const browser = fakeBrowser();
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js',
    {},
    browser
  );
  let calls = 0,
    stops = 0,
    receive;
  const repository = {
    page: async () => ({
      records: ++calls === 1 ? [{ id: '1' }] : [{ id: '2' }, { id: '3' }],
      more: true,
    }),
    watch: (_, callback) => {
      receive = callback;
      return () => stops++;
    },
  };
  const controller = new AttendanceHistoryController({
    repository,
    getStudents: () => [],
    getEvents: () => [],
    summary: { needsReview: () => false },
    render() {},
    notify() {},
    pageSize: 2,
  });
  controller.initialize();
  await controller.reload();
  await controller.onNext();
  assert.equal(controller.page, 0);
  assert.equal(controller.records.length, 3);
  await controller.onNext();
  assert.equal(controller.page, 1);
  controller.suspend();
  assert.equal(stops, 1);
  receive([{ id: 'stale' }]);
  assert.equal(controller.records.length, 3);
  controller.dispose();
});

test('new attendance controllers reference controls that exist in their dashboard HTML', () => {
  const cases = [
    ['AttendanceHistoryController.js', 'admin'],
    ['StudentAttendanceListController.js', 'student'],
  ];
  for (const [filename, role] of cases) {
    const source = fs.readFileSync(
      path.join(root, 'assets/js/controllers/attendance', filename),
      'utf8'
    );
    const html = fs.readFileSync(path.join(root, `pages/${role}-dashboard.html`), 'utf8');
    for (const match of source.matchAll(/(?:querySelector|value)\('(#\w+)'\)/g))
      assert.ok(html.includes(`id="${match[1].slice(1)}"`), match[1]);
  }
});

test('shared attendance toolbar resets filters, expands accessibly, and cleans up once', async () => {
  const browser = fakeBrowser();
  const { AttendanceToolbarController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceToolbarController.js',
    {},
    browser
  );
  const form = browser.document.querySelector('#attendanceFilters');
  let added = 0,
    removed = 0,
    resets = 0,
    clears = 0,
    focused = 0,
    expanded;
  form.reset = () => resets++;
  form.classList.toggle = (_, value) => {
    expanded = value;
  };
  for (const target of [
    browser.document,
    browser.document.querySelector('#attendanceClearFilters'),
    browser.document.querySelector('#attendanceToggleFilters'),
  ]) {
    target.addEventListener = () => added++;
    target.removeEventListener = () => removed++;
  }
  const toolbar = new AttendanceToolbarController({
    form,
    prefix: 'attendance',
    onClear: () => clears++,
  });
  toolbar.initialize();
  toolbar.initialize();
  assert.equal(added, 3);
  assert.equal(expanded, false);
  let aria;
  toolbar.toggle.setAttribute = (name, value) => {
    if (name === 'aria-expanded') aria = value;
  };
  toolbar.onToggle();
  assert.equal(expanded, true);
  assert.equal(aria, 'true');
  toolbar.onReset();
  assert.equal(resets, 1);
  assert.equal(clears, 1);
  toolbar.help.open = true;
  toolbar.help.querySelector('summary').focus = () => focused++;
  toolbar.onEscape({ key: 'Escape' });
  assert.equal(toolbar.help.open, false);
  assert.equal(focused, 1);
  toolbar.dispose();
  toolbar.dispose();
  assert.equal(removed, 3);
});

test('admin empty results keep Load more available when server records remain', async () => {
  const browser = fakeBrowser();
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js',
    {},
    browser
  );
  let state;
  const controller = new AttendanceHistoryController({
    repository: {},
    getStudents: () => [],
    getEvents: () => [],
    summary: { needsReview: () => false },
    render: (_, next) => {
      state = next;
    },
    notify() {},
  });
  controller.initialize();
  controller.records = [];
  controller.more = false;
  controller.draw();
  assert.equal(browser.document.querySelector('#attendancePagination').hidden, true);
  controller.more = true;
  controller.draw();
  assert.equal(browser.document.querySelector('#attendancePagination').hidden, false);
  assert.equal(controller.next.disabled, false);
  assert.equal(controller.next.textContent, 'Load more');
  assert.equal(state.partial, true);
  controller.dispose();
});

test('student pagination hides unnecessary controls and shows accurate ranges', async () => {
  const browser = fakeBrowser();
  const { StudentAttendanceListController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceListController.js',
    {},
    browser
  );
  const controller = new StudentAttendanceListController({
    summary: { needsReview: () => false },
    getEvents: () => [],
    render() {},
    pageSize: 2,
  });
  controller.initialize();
  controller.select([]);
  assert.equal(browser.document.querySelector('#studentAttendancePagination').hidden, true);
  const records = [{ id: '1' }, { id: '2' }, { id: '3' }];
  controller.select(records.slice(0, 2));
  assert.equal(browser.document.querySelector('#studentAttendancePaginationControls').hidden, true);
  controller.select(records);
  controller.page = 1;
  controller.select(records);
  assert.equal(
    browser.document.querySelector('#studentAttendancePaginationControls').hidden,
    false
  );
  assert.equal(
    browser.document.querySelector('#studentAttendancePageInfo').textContent,
    '3–3 of 3 records'
  );
  controller.toolbar.onReset();
  assert.equal(controller.page, 0);
  controller.dispose();
});

test('attendance toolbars have matching HTML controls and honest partial empty states', async () => {
  for (const [role, prefix] of [
    ['admin', 'attendance'],
    ['student', 'studentAttendance'],
  ]) {
    const html = fs.readFileSync(path.join(root, `pages/${role}-dashboard.html`), 'utf8');
    for (const suffix of [
      'ClearFilters',
      'ToggleFilters',
      'Help',
      'CurrentPage',
      'Pagination',
      'PaginationControls',
    ])
      assert.ok(html.includes(`id="${prefix}${suffix}"`));
    assert.ok(html.includes('aria-expanded="false"'));
  }
  const { AttendanceToolbarController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceToolbarController.js'
  );
  assert.match(
    AttendanceToolbarController.emptyState({ partial: true }),
    /Load more to continue searching/
  );
  assert.match(
    AttendanceToolbarController.emptyState({ filtered: true }),
    /Try clearing your filters/
  );
  assert.match(AttendanceToolbarController.emptyState({ busy: true }), /Loading attendance/);
});

function birthdayOnboardingShared(overrides = {}) {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  return {
    ...Object.fromEntries(names.map((name) => [name, () => ''])),
    db: {},
    currentUser: { uid: 'student-1' },
    currentUserProfile: { accountId: '12345678', birthday: '2005-01-02' },
    ...overrides,
  };
}

test('fine attendance reads only the selected student, clears stale coverage and avoids duplicate reads on search', async () => {
  const browser = fakeBrowser(),
    queries = [],
    states = [];
  const shared = birthdayOnboardingShared({
    activeView: 'assign-fine',
    collection: (_, name) => name,
    where: (...args) => args,
    query: (...args) => args,
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  const dashboard = new AdminDashboard(browser);
  Object.assign(dashboard, {
    fines: [],
    students: [{ uid: 'one' }, { uid: 'two' }],
    fineStudent: browser.document.querySelector('#fineStudent'),
    fineAttendanceActive: false,
    attendance: [{ studentUid: 'previous' }],
    attendanceConfirmed: true,
    attendanceSyncService: { start: (ref) => queries.push(ref), stop() {} },
    updateAttendanceSyncStatus: (state) => states.push(state),
  });
  dashboard.fineStudent.value = 'one';
  dashboard.refreshFineAttendance();
  assert.equal(queries.length, 0, 'inactive views never start attendance reads');
  dashboard.fineAttendanceActive = true;
  dashboard.refreshFineAttendance();
  assert.deepEqual(JSON.parse(JSON.stringify(queries)), [
    ['attendance', ['studentUid', '==', 'one']],
  ]);
  assert.equal(dashboard.attendanceConfirmed, false);
  assert.deepEqual(Array.from(dashboard.attendance), []);
  dashboard.refreshFineAttendance();
  dashboard.refreshFineAttendance('one');
  assert.equal(queries.length, 1);
  dashboard.attendance = [{ studentUid: 'one' }];
  dashboard.attendanceConfirmed = true;
  dashboard.fineStudent.value = 'two';
  dashboard.refreshFineAttendance();
  assert.equal(queries.length, 2);
  assert.equal(queries[1][1][2], 'two');
  assert.equal(dashboard.attendanceConfirmed, false);
  assert.equal(dashboard.attendance.length, 0);
  dashboard.refreshFineAttendance('two', true);
  assert.equal(queries.length, 3, 'explicit retry refreshes the same student');
  dashboard.fineStudent.value = '';
  dashboard.refreshFineAttendance();
  assert.equal(queries.length, 3);
  assert.equal(states.at(-1).state, 'idle');
  dashboard.fines = [{ id: 'locked', studentUid: 'one' }];
  browser.document.querySelector('#editingFineId').value = 'locked';
  dashboard.refreshFineAttendance();
  assert.equal(queries.at(-1)[1][2], 'one');
});

test('switching student attendance ignores old snapshots and errors without cancelling the new verification deadline', async () => {
  const subscriptions = [],
    states = [],
    records = [],
    timers = new Map();
  let timer = 0;
  const { AttendanceSyncService } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceController.js',
    {
      currentUser: {},
      currentUserRole: 'head_admin',
      formatEventTime: String,
      onSnapshot: (reference, _options, receive, fail) => {
        const entry = { reference, receive, fail, stopped: false };
        subscriptions.push(entry);
        return () => {
          entry.stopped = true;
        };
      },
    }
  );
  const service = new AttendanceSyncService({
    reference: 'one',
    onRecords: (rows) => records.push(rows),
    onStatus: (state) => states.push(state),
    schedule: (callback) => {
      timers.set(++timer, callback);
      return timer;
    },
    cancel: (id) => timers.delete(id),
  });
  service.start();
  service.start('two');
  assert.equal(subscriptions[0].stopped, true);
  assert.equal(timers.size, 1);
  subscriptions[0].receive({
    metadata: { fromCache: false },
    docs: [{ id: 'old', data: () => ({ studentUid: 'one' }) }],
  });
  subscriptions[0].fail(Error('old failure'));
  assert.equal(records.length, 0);
  assert.equal(states.at(-1).state, 'connecting');
  assert.equal(timers.size, 1);
  [...timers.values()][0]();
  assert.equal(states.at(-1).state, 'error');
  subscriptions[1].receive({
    metadata: { fromCache: false },
    docs: [{ id: 'new', data: () => ({ studentUid: 'two' }) }],
  });
  assert.equal(records.at(-1)[0].studentUid, 'two');
  assert.equal(states.at(-1).state, 'live');
  service.stop();
  assert.equal(subscriptions[1].stopped, true);
  assert.equal(timers.size, 0);
});

test('fine selection survives native dropdown resets when a new scoped query immediately reports connecting', async () => {
  const browser = fakeBrowser(),
    queries = [];
  const shared = birthdayOnboardingShared({
    activeView: 'assign-fine',
    escapeHtml: String,
    collection: (_, name) => name,
    where: (...args) => args,
    query: (...args) => args,
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  const dashboard = new AdminDashboard(browser);
  for (const name of ['fineStudent', 'fineEvent', 'fineStudentSearch', 'fineStudentSearchResults'])
    dashboard[name] = browser.document.querySelector('#' + name);
  let html = '';
  Object.defineProperty(dashboard.fineStudent, 'innerHTML', {
    get: () => html,
    set: (value) => {
      html = value;
      dashboard.fineStudent.value = '';
    },
  });
  Object.assign(dashboard, {
    fines: [],
    students: [{ uid: 'one', accountId: '1' }],
    events: [],
    attendance: [],
    fineAttendanceActive: true,
    fineEligibility: { candidates: () => [] },
    scheduleStudentsRender() {},
    attendanceSyncStatus: browser.document.querySelector('#attendanceSyncStatus'),
    attendanceSyncService: {
      stop() {},
      start: (ref) => {
        queries.push(ref);
        dashboard.updateAttendanceSyncStatus({ state: 'connecting' });
      },
    },
  });
  dashboard.fineStudent.value = 'one';
  dashboard.renderFineOptions();
  assert.equal(queries.length, 1);
  assert.equal(queries[0][1][2], 'one');
  assert.equal(dashboard.fineStudent.value, 'one');
  dashboard.updateAttendanceSyncStatus({ state: 'error' });
  assert.equal(browser.document.querySelector('#retryFineAttendance').hidden, false);
  assert.match(dashboard.fineEvent.innerHTML, /Unable to verify attendance/);
});

test('admin event/profile navigation no longer starts full attendance listeners and fine listeners stop on exit', async () => {
  const browser = fakeBrowser(),
    shared = birthdayOnboardingShared({ activeView: 'assign-fine' });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  const { ScopedSubscriptions } = await isolatedModule(
    'assets/js/core/shared/ScopedSubscriptions.js'
  );
  const dashboard = new AdminDashboard(browser),
    opened = [];
  Object.assign(dashboard, {
    can: () => false,
    listen() {},
    resetStudentForm() {},
    resetEventForm() {},
    refreshFineAttendance: (...args) => opened.push(args),
    subscriptions: new ScopedSubscriptions(),
  });
  dashboard.startSubscriptions();
  let stopped = 0;
  dashboard.attendanceSyncService.stop = () => stopped++;
  for (const view of ['modify-events', 'past-events', 'profile'])
    dashboard.subscriptions.setView(view);
  assert.equal(opened.length, 0);
  dashboard.subscriptions.setView('assign-fine');
  assert.equal(opened.length, 1);
  assert.equal(dashboard.fineAttendanceActive, true);
  dashboard.subscriptions.setView('profile');
  assert.equal(stopped, 1);
  assert.equal(dashboard.fineAttendanceActive, false);
  dashboard.subscriptions.setView('assign-fine');
  assert.equal(opened.length, 2);
  dashboard.subscriptions.pause();
  assert.equal(stopped, 2);
  assert.equal(dashboard.fineAttendanceActive, false);
  dashboard.subscriptions.resume();
  assert.equal(opened.length, 3);
  dashboard.subscriptions.stop();
  assert.equal(stopped, 3);
});

test('cleanup counts aggregate on demand and stale or failed results never enable cleanup', async () => {
  const browser = fakeBrowser(),
    reads = [],
    pending = [];
  const shared = birthdayOnboardingShared({
    collection: (_, name) => name,
    getCountFromServer: (ref) => {
      reads.push(ref);
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    },
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  const dashboard = new AdminDashboard(browser);
  dashboard.scope.initialize();
  for (const name of [
    'dataCleanupModal',
    'clearEventData',
    'clearFineData',
    'dataCleanupConfirm',
    'confirmDataCleanup',
  ])
    dashboard[name] = browser.document.querySelector('#' + name);
  dashboard.clearEventData.checked = true;
  dashboard.dataCleanupConfirm.value = 'RESET DATA';
  dashboard.dataCleanupModal.hidden = false;
  assert.equal(reads.length, 0);
  const first = dashboard.renderDataCleanupCounts();
  assert.equal(dashboard.confirmDataCleanup.disabled, true);
  assert.deepEqual(reads, ['events', 'attendance', 'fines']);
  [2, 53, 4].forEach((count, index) => pending[index].resolve({ data: () => ({ count }) }));
  await first;
  assert.match(browser.document.querySelector('#dataCleanupCounts').innerHTML, />53</);
  assert.equal(dashboard.confirmDataCleanup.disabled, false);
  const closed = dashboard.renderDataCleanupCounts();
  dashboard.closeDataCleanupModal();
  pending.slice(3).forEach((item) => item.resolve({ data: () => ({ count: 999 }) }));
  await closed;
  assert.equal(dashboard.cleanupCountsReady, false);
  assert.equal(dashboard.confirmDataCleanup.disabled, true);
  assert.doesNotMatch(browser.document.querySelector('#dataCleanupCounts').innerHTML, /999/);
  dashboard.dataCleanupModal.hidden = false;
  const failed = dashboard.renderDataCleanupCounts();
  pending.slice(6).forEach((item) => item.reject(Error('offline')));
  await failed;
  assert.equal(dashboard.cleanupCountsReady, false);
  assert.equal(dashboard.confirmDataCleanup.disabled, true);
  assert.match(browser.document.querySelector('#dataCleanupCounts').innerHTML, /Unable to verify/);
});

test('event removal counts only its event and ignores a closed or replaced confirmation', async () => {
  const browser = fakeBrowser(),
    requests = [],
    pending = [];
  const shared = birthdayOnboardingShared({
    collection: (_, name) => name,
    where: (...args) => args,
    query: (...args) => args,
    getCountFromServer: (ref) => {
      requests.push(ref);
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    },
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  const dashboard = new AdminDashboard(browser);
  dashboard.scope.initialize();
  Object.assign(dashboard, {
    can: () => true,
    events: [
      { id: 'one', name: 'First' },
      { id: 'two', name: 'Second' },
    ],
    attendance: [],
    pastEventRemovalModal: browser.document.querySelector('#pastEventRemovalModal'),
  });
  const first = dashboard.openPastEventRemovalModal('one'),
    second = dashboard.openPastEventRemovalModal('two');
  assert.equal(dashboard.pastEventCountReady, false);
  assert.equal(browser.document.querySelector('#confirmPastEventRemoval').disabled, true);
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [
    ['attendance', ['eventId', '==', 'one']],
    ['attendance', ['eventId', '==', 'two']],
  ]);
  pending[1].resolve({ data: () => ({ count: 7 }) });
  await second;
  pending[0].resolve({ data: () => ({ count: 100 }) });
  await first;
  assert.match(
    browser.document.querySelector('#pastEventRemovalMessage').textContent,
    /Second.*7 student/
  );
  assert.equal(dashboard.pastEventCountReady, true);
  const closed = dashboard.openPastEventRemovalModal('one');
  dashboard.closePastEventRemovalModal();
  pending[2].resolve({ data: () => ({ count: 123 }) });
  await closed;
  assert.equal(dashboard.pastEventCountReady, false);
  const failed = dashboard.openPastEventRemovalModal('one');
  pending[3].reject(Error('offline'));
  await failed;
  assert.match(
    browser.document.querySelector('#pastEventRemovalMessage').textContent,
    /Unable to verify/
  );
  assert.equal(browser.document.querySelector('#confirmPastEventRemoval').disabled, true);
  assert.equal(dashboard.pastEventCountReady, false);
});

function historyRemovalFixture(browser, confirmation) {
  const button = {
    dataset: { dismissHistory: 'event-1' },
    textContent: 'Remove from history',
    disabled: false,
  };
  const state = {
    document: browser.document,
    scope: { initialized: true },
    view: 'history',
    events: [{ id: 'event-1', name: 'School event' }],
    dismissedIds: new Set(),
    historyRemovalConfirmation: confirmation,
    scheduleEventRender() {
      this.rendered = (this.rendered || 0) + 1;
    },
  };
  return { state, button, click: { target: { closest: () => button } } };
}

test('student history removal waits five seconds AND an explicit click, and only writes a dismissal', async () => {
  const browser = fakeBrowser(),
    writes = [],
    toasts = [];
  const shared = birthdayOnboardingShared({
    isEventFinished: () => true,
    doc: (_, collection, id) => ({ collection, id }),
    setDoc: async (ref, data) => writes.push({ ref, data }),
    showDashboardToast: (...args) => toasts.push(args),
    serverTimestamp: () => 'server',
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  const { SurveyConfirmationController } = await isolatedModule(
    'assets/js/controllers/surveys/SurveyConfirmationController.js'
  );
  let now = 0,
    tick;
  const nodes = new Map(),
    get = (selector) => {
      if (!nodes.has(selector))
        nodes.set(selector, {
          disabled: false,
          textContent: '',
          addEventListener() {},
          focus() {},
          classList: { toggle() {} },
        });
      return nodes.get(selector);
    };
  const attrs = {};
  const dialog = {
    setAttribute: (key, value) => (attrs[key] = value),
    querySelector: get,
    addEventListener() {},
    showModal() {},
    close() {},
    remove() {},
  };
  const confirmation = new SurveyConfirmationController({
    document: { createElement: () => dialog, body: { append() {} } },
    titleId: 'studentHistoryRemovalTitle',
    now: () => now,
    schedule: (fn) => {
      tick = fn;
      return 1;
    },
    cancelTimer() {},
  });
  const { state, button, click } = historyRemovalFixture(browser, confirmation);
  const pending = StudentDashboard.prototype.handleStudentEventHistoryClick.call(state, click);
  assert.equal(attrs['aria-labelledby'], 'studentHistoryRemovalTitle');
  assert.equal(get('h2').id, 'studentHistoryRemovalTitle');
  assert.equal(button.disabled, true);
  assert.equal(get('[data-confirm]').textContent, 'Wait 5s');
  await StudentDashboard.prototype.handleStudentEventHistoryClick.call(state, click);
  assert.equal(writes.length, 0);
  confirmation.finish(true);
  assert.equal(writes.length, 0);
  now = 4999;
  tick();
  assert.equal(get('[data-confirm]').disabled, true);
  confirmation.finish(true);
  assert.equal(writes.length, 0);
  now = 5000;
  tick();
  assert.equal(get('[data-confirm]').disabled, false);
  assert.equal(writes.length, 0);
  confirmation.finish(true);
  await pending;
  assert.equal(writes.length, 1);
  assert.equal(writes[0].ref.collection, 'dismissedHistory');
  assert.equal(writes[0].ref.id, 'student-1_event-1');
  assert.equal(writes[0].data.studentUid, 'student-1');
  assert.equal(writes[0].data.eventId, 'event-1');
  assert.equal(state.dismissedIds.has('event-1'), true);
  assert.equal(state.rendered, 1);
  assert.equal(button.disabled, false);
  assert.equal(state.historyRemovalBusy, false);
  assert.match(toasts.at(-1)[1], /attendance record is unchanged/);
  confirmation.dispose();
});

test('history cancellation, disposal, navigation and stale event state never save a dismissal', async () => {
  for (const reason of ['cancel', 'dispose', 'navigate', 'missing', 'dismissed', 'not-finished']) {
    const browser = fakeBrowser();
    let settle,
      writes = 0,
      finished = true;
    const shared = birthdayOnboardingShared({
      isEventFinished: () => finished,
      setDoc: async () => writes++,
    });
    const { StudentDashboard } = await isolatedModule(
      'assets/js/student/StudentDashboard.js',
      shared,
      browser
    );
    const { state, button, click } = historyRemovalFixture(browser, {
      open: () => new Promise((resolve) => (settle = resolve)),
    });
    const pending = StudentDashboard.prototype.handleStudentEventHistoryClick.call(state, click);
    if (reason === 'dispose') state.scope.initialized = false;
    if (reason === 'navigate') state.view = 'events';
    if (reason === 'missing') state.events = [];
    if (reason === 'dismissed') state.dismissedIds.add('event-1');
    if (reason === 'not-finished') finished = false;
    settle(reason !== 'cancel');
    await pending;
    assert.equal(writes, 0, reason);
    assert.equal(button.disabled, false);
    assert.equal(state.historyRemovalBusy, false);
  }
});

test('failed history save keeps the entry visible and permits retry without claiming success', async () => {
  const browser = fakeBrowser(),
    toasts = [];
  const shared = birthdayOnboardingShared({
    isEventFinished: () => true,
    setDoc: async () => {
      throw Error('offline');
    },
    showDashboardToast: (...args) => toasts.push(args),
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  const { state, button, click } = historyRemovalFixture(browser, { open: async () => true });
  await StudentDashboard.prototype.handleStudentEventHistoryClick.call(state, click);
  assert.equal(state.dismissedIds.size, 0);
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Remove from history');
  assert.equal(toasts.at(-1)[0], 'Unable to remove history entry');
  assert.equal(state.historyRemovalBusy, false);
});

test('leaving the history view cancels its pending confirmation', async () => {
  const browser = fakeBrowser(),
    shared = birthdayOnboardingShared();
  let cancelled;
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  const state = {
    historyRemovalConfirmation: { finish: (value) => (cancelled = value) },
    subscriptions: { setView() {} },
    refreshEventSource() {},
    scheduleEventRender() {},
    renderMyAttendances() {},
  };
  StudentDashboard.prototype.changeSubscriptions.call(state, { detail: { viewName: 'events' } });
  assert.equal(cancelled, false);
});

test('Add Student derives birthday password and marks only the new profile for first-login change', async () => {
  const browser = fakeBrowser(),
    writes = [],
    credentials = [],
    toasts = [];
  const shared = birthdayOnboardingShared({
    studentIdToEmail: (id) => `${id}@students.test`,
    getDoc: async () => ({ exists: () => false }),
    doc: (_, collection, id) => ({ collection, id }),
    createUserWithEmailAndPassword: async (_, email, password) => {
      credentials.push({ email, password });
      return { user: { uid: 'new-student' } };
    },
    updateProfile: async () => {},
    signOut: async () => {},
    showDashboardToast: (...args) => toasts.push(args),
    writeBatch: () => ({ set: (ref, data) => writes.push({ ref, data }), commit: async () => {} }),
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  for (const [id, value] of Object.entries({
    managedStudentId: '12345678',
    managedFirstName: 'Anne',
    managedLastName: 'Test',
    managedBirthday: '2005-01-02',
    managedSection: '2A',
    managedCourse: 'BSA',
    managedPassword: 'ignored input',
    managedHometownBarangay: ' San Juan ',
    managedHometownCity: 'Bontoc',
    managedHometownProvince: 'Southern Leyte',
  }))
    browser.document.querySelector('#' + id).value = value;
  let resets = 0;
  const state = {
    document: browser.document,
    can: () => true,
    students: [],
    resetStudentForm: () => resets++,
  };
  await AdminDashboard.prototype.handleStudentFormSubmit.call(state, { preventDefault() {} });
  assert.equal(credentials[0].password, '01022005');
  assert.equal(credentials[0].email, '12345678@students.test');
  const saved = writes.find((w) => w.ref.collection === 'students').data;
  assert.equal(saved.hometownBarangay, 'San Juan');
  assert.equal(saved.hometownCity, 'Bontoc');
  assert.equal(saved.hometownProvince, 'Southern Leyte');
  assert.equal(Object.hasOwn(saved, 'age'), false);
  assert.equal(saved.mustChangePassword, true);
  assert.equal(saved.birthday, '2005-01-02');
  assert.equal('password' in saved, false);
  assert.equal(resets, 1);
  assert.equal(state.studentAccountBusy, false);
  assert.equal(browser.document.querySelector('#studentSubmitButton').disabled, false);
  browser.document.querySelector('#managedBirthday').value = '';
  await AdminDashboard.prototype.handleStudentFormSubmit.call(state, { preventDefault() {} });
  assert.equal(credentials.length, 1);
  assert.equal(toasts.at(-1)[0], 'Birthday required');
});

test('editing an existing student never changes Auth password or resets the first-login flag', async () => {
  const browser = fakeBrowser(),
    writes = [];
  let authChanges = 0;
  const shared = birthdayOnboardingShared({
    doc: (_, collection, id) => ({ collection, id }),
    createUserWithEmailAndPassword: () => authChanges++,
    writeBatch: () => ({ set: (ref, data) => writes.push({ ref, data }), commit: async () => {} }),
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  browser.document.querySelector('#originalStudentId').value = 'existing';
  browser.document.querySelector('#managedStudentId').value = '12345678';
  const state = {
    document: browser.document,
    can: () => true,
    students: [{ uid: 'existing', accountId: '12345678' }],
    resetStudentForm() {},
  };
  await AdminDashboard.prototype.handleStudentFormSubmit.call(state, { preventDefault() {} });
  assert.equal(authChanges, 0);
  assert.equal('mustChangePassword' in writes[0].data, false);
  assert.equal('password' in writes[0].data, false);
});

test('admin reset reauthenticates the admin, blocks duplicate submits and shows a one-time temporary password', async () => {
  const browser = fakeBrowser();
  let verified,
    finish,
    calls = 0,
    studentAuthChanges = 0;
  const actor = { uid: 'head', email: 'head@example.test' };
  const shared = birthdayOnboardingShared({
    auth: { currentUser: actor },
    reauthenticateWithCredential: async (user, credential) => {
      verified = { user, credential };
    },
    updatePassword: async () => studentAuthChanges++,
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  browser.document.querySelector('#currentStudentPassword').value = 'AdminTestSecret!';
  browser.document.querySelector('#studentPasswordResetReason').value = 'Student forgot password';
  browser.document.querySelector('#temporaryPasswordResult').hidden = true;
  const state = {
    document: browser.document,
    scope: { initialized: true },
    can: () => true,
    selectedPasswordStudent: { uid: 'student-1' },
    passwordResetApi: {
      reset: async (user, uid, reason) => {
        calls++;
        assert.equal(user, actor);
        assert.equal(uid, 'student-1');
        assert.equal(reason, 'Student forgot password');
        return new Promise((resolve) => (finish = resolve));
      },
    },
  };
  const pending = AdminDashboard.prototype.handlePasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  await AdminDashboard.prototype.handlePasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(verified.user, actor);
  assert.equal(verified.credential.password, 'AdminTestSecret!');
  finish({ temporaryPassword: 'Temporary!test-password' });
  await pending;
  assert.equal(
    browser.document.querySelector('#temporaryStudentPassword').value,
    'Temporary!test-password'
  );
  assert.equal(browser.document.querySelector('#temporaryPasswordResult').hidden, false);
  assert.equal(browser.document.querySelector('#currentStudentPassword').value, '');
  assert.equal(studentAuthChanges, 0);
  await AdminDashboard.prototype.handlePasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  assert.equal(calls, 1);
});

test('reset-locked students keep only profile sync and skip presence writes until unlocked', async () => {
  const { ScopedSubscriptions } = await import(
    pathToFileURL(path.join(root, 'assets/js/core/shared/ScopedSubscriptions.js'))
  );
  let locked = true;
  const started = [],
    stopped = [],
    callbacks = [];
  const subscriptions = new ScopedSubscriptions({
    isEnabled: (key) => key === 'profile' || !locked,
  });
  for (const key of ['profile', 'events', 'attendance', 'fines'])
    subscriptions.register(key, ['*'], (guard) => {
      started.push(key);
      callbacks.push(guard(() => started.push('stale-' + key)));
      return () => stopped.push(key);
    });
  subscriptions.setView('dashboard');
  assert.deepEqual(started, ['profile']);
  locked = false;
  subscriptions.setView('dashboard');
  assert.deepEqual(started, ['profile', 'events', 'attendance', 'fines']);
  locked = true;
  subscriptions.setView('dashboard');
  assert.deepEqual(stopped, ['events', 'attendance', 'fines']);
  callbacks[1]();
  assert.ok(!started.includes('stale-events'));
  const browser = fakeBrowser();
  let writes = 0;
  const shared = birthdayOnboardingShared({
    currentUserProfile: { passwordResetRequired: true },
    setDoc: async () => writes++,
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  await StudentDashboard.prototype.updatePresence.call({});
  await StudentDashboard.prototype.updatePresence.call(
    { studentProfile: { passwordResetRequired: true } },
    'offline'
  );
  await StudentDashboard.prototype.initializeCorrectionRequests.call({
    studentProfile: { passwordResetRequired: true },
  });
  assert.equal(writes, 0);
  subscriptions.stop();
});

test('protected student completion uses the Worker and fresh sign-in instead of clearing server flags directly', async () => {
  const browser = fakeBrowser();
  let authChanges = 0,
    profileWrites = 0,
    signedIn,
    reloaded = 0;
  const actor = { uid: 'student-1', email: 'student-1@students.presence.local' };
  const shared = birthdayOnboardingShared({
    auth: { currentUser: actor },
    updatePassword: async () => authChanges++,
    setDoc: async () => profileWrites++,
    signInWithEmailAndPassword: async (...args) => {
      signedIn = args;
    },
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  browser.document.querySelector('#requiredNewPassword').value = 'Personal!test-password';
  browser.document.querySelector('#requiredConfirmPassword').value = 'Personal!test-password';
  const state = {
    document: browser.document,
    window: {
      setTimeout: (callback) => callback(),
      location: {
        reload() {
          reloaded++;
        },
      },
    },
    studentProfile: { ...shared.currentUserProfile, passwordResetRequired: true },
    completeRequiredPasswordChange: browser.document.querySelector(
      '#completeRequiredPasswordChange'
    ),
    passwordResetApi: {
      complete: async (user, password) => {
        assert.equal(user, actor);
        assert.equal(password, 'Personal!test-password');
        return { signInAfter: 0 };
      },
    },
    closeRequiredPasswordChangeModal() {},
  };
  await StudentDashboard.prototype.handleRequiredPasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  assert.equal(authChanges, 0);
  assert.equal(profileWrites, 0);
  assert.equal(signedIn[1], actor.email);
  assert.equal(signedIn[2], 'Personal!test-password');
  assert.equal(reloaded, 1);
});

test('first-login password change rejects reuse and duplicate submits, then signs in after server completion', async () => {
  const browser = fakeBrowser(),
    steps = [],
    toasts = [];
  let finish;
  const shared = birthdayOnboardingShared({
    showDashboardToast: (...args) => toasts.push(args),
    updatePassword: async () => {
      throw Error('Client must not change Auth');
    },
    setDoc: async () => {
      throw Error('Client must not clear flags');
    },
    signInWithEmailAndPassword: async () => steps.push('signin'),
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  const state = {
    document: browser.document,
    window: { setTimeout: (fn) => fn(), location: { reload: () => steps.push('reload') } },
    studentProfile: shared.currentUserProfile,
    completeRequiredPasswordChange: browser.document.querySelector(
      '#completeRequiredPasswordChange'
    ),
    passwordResetApi: {
      completeFirstLogin: async () => {
        steps.push('server');
        return new Promise((resolve) => (finish = resolve));
      },
    },
  };
  const set = (a, b = a) => {
    browser.document.querySelector('#requiredNewPassword').value = a;
    browser.document.querySelector('#requiredConfirmPassword').value = b;
  };
  set('01022005');
  await StudentDashboard.prototype.handleRequiredPasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  assert.equal(steps.length, 0);
  assert.match(toasts.at(-1)[1], /birthday/);
  set('Student!42', 'different');
  await StudentDashboard.prototype.handleRequiredPasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  assert.equal(steps.length, 0);
  set('Student!42');
  const pending = StudentDashboard.prototype.handleRequiredPasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  await StudentDashboard.prototype.handleRequiredPasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  assert.deepEqual(steps, ['server']);
  finish({ signInAfter: 0 });
  await pending;
  assert.deepEqual(steps, ['server', 'signin', 'reload']);
  assert.equal(state.requiredPasswordChangeBusy, false);
});

test('failed server first-login completion keeps the modal open and never writes a profile flag', async () => {
  const browser = fakeBrowser(),
    toasts = [];
  let writes = 0;
  const shared = birthdayOnboardingShared({
    showDashboardToast: (...args) => toasts.push(args),
    setDoc: async () => writes++,
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  browser.document.querySelector('#requiredNewPassword').value = 'Student!42';
  browser.document.querySelector('#requiredConfirmPassword').value = 'Student!42';
  const state = {
    document: browser.document,
    studentProfile: shared.currentUserProfile,
    completeRequiredPasswordChange: browser.document.querySelector(
      '#completeRequiredPasswordChange'
    ),
    passwordResetApi: {
      completeFirstLogin: async () => {
        throw Error('Password change is unconfirmed. Sign in again and retry.');
      },
    },
    closeRequiredPasswordChangeModal() {
      throw Error('Must remain open');
    },
  };
  await StudentDashboard.prototype.handleRequiredPasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  assert.equal(writes, 0);
  assert.equal(state.completeRequiredPasswordChange.disabled, true);
  assert.equal(state.passwordRecovery.saved, false);
  assert.match(toasts.at(-1)[1], /could not be confirmed/);
});

test('presence logout drains an in-flight heartbeat and closes only the current user device', async () => {
  const { endPresenceSession } = await import(
    pathToFileURL(path.join(root, 'assets/js/core/accounts/PresenceSession.js'))
  );
  let finish;
  const writes = [],
    cleared = [];
  const state = {
    presenceHeartbeatTimer: 7,
    presenceWrite: new Promise((resolve) => {
      finish = resolve;
    }),
  };
  const pending = endPresenceSession({
    presence: null,
    user: { uid: 'student-1' },
    state,
    window: { clearInterval: (id) => cleared.push(id) },
    storage: { getItem: () => 'student-1_device' },
    write: async (...args) => writes.push(args),
  });
  assert.equal(state.studentLoggedOut, true);
  assert.deepEqual(cleared, [7]);
  assert.equal(writes.length, 0);
  finish();
  await pending;
  assert.deepEqual(
    writes.map((row) => row.slice(0, 2)),
    [
      ['presenceSessions', 'student-1_device'],
      ['presence', 'student-1'],
    ]
  );
  writes.length = 0;
  await endPresenceSession({
    user: { uid: 'other-user' },
    state,
    window: { clearInterval() {} },
    storage: { getItem: () => 'student-1_device' },
    write: async (...args) => writes.push(args),
  });
  assert.equal(writes.length, 0);
});

test('older push targets resolve through history after the current event query completes', async () => {
  const browser = fakeBrowser(),
    opened = [];
  const shared = birthdayOnboardingShared({ openView: (view) => opened.push(view) });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  const state = {
    pushEventId: 'yesterday',
    eventsById: new Map(),
    view: 'events',
    eventsConfirmed: false,
  };
  StudentDashboard.prototype.openPushEvent.call(state);
  assert.equal(opened.length, 0);
  state.eventsConfirmed = true;
  StudentDashboard.prototype.openPushEvent.call(state);
  assert.deepEqual(opened, ['attendances']);
  assert.equal(state.pushEventId, 'yesterday');
  state.view = 'attendances';
  StudentDashboard.prototype.openPushEvent.call(state);
  assert.equal(opened.length, 1);
});

test('student focus cannot resurrect presence after logout, auth loss or disposal', async () => {
  const browser = fakeBrowser();
  const user = { uid: 'student-1' };
  const shared = birthdayOnboardingShared({ currentUser: user, auth: { currentUser: user } });
  shared.sessionState.studentLoggedOut = true;
  shared.sessionState.presenceSessionId = 'student-1_device';
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  let writes = 0;
  const dashboard = { writePresence: async () => writes++ };
  await StudentDashboard.prototype.updatePresence.call(dashboard);
  assert.equal(writes, 0);
  shared.sessionState.studentLoggedOut = false;
  await StudentDashboard.prototype.updatePresence.call(dashboard);
  assert.equal(writes, 1);
  shared.auth.currentUser = null;
  await StudentDashboard.prototype.updatePresence.call(dashboard);
  assert.equal(writes, 1);
  shared.auth.currentUser = user;
  dashboard.presenceDisposed = true;
  await StudentDashboard.prototype.updatePresence.call(dashboard);
  assert.equal(writes, 1);
});

test('D1 live status refreshes after device changes without overlapping requests or polling after leaving', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  const { AdminDashboard } = await isolatedModule('assets/js/admin/AdminDashboard.js', shared);
  const timers = new Map();
  let next = 0,
    reads = 0,
    finish;
  const state = {
    document: { hidden: false },
    window: {
      setTimeout(callback, delay) {
        timers.set(++next, { callback, delay });
        return next;
      },
      clearTimeout(id) {
        timers.delete(id);
      },
    },
    refreshD1Presence: async () => {
      reads++;
    },
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const tick = async () => {
    const [id, timer] = timers.entries().next().value;
    timers.delete(id);
    await timer.callback();
  };
  const stop = AdminDashboard.prototype.watchD1Presence.call(
    state,
    (callback) => callback,
    (error) => assert.fail(error)
  );
  await flush();
  assert.equal(reads, 1);
  assert.equal([...timers.values()][0].delay, 60000);
  state.refreshPresenceOnAuthorityChange();
  state.refreshPresenceOnAuthorityChange();
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].delay, 2000);
  await tick();
  assert.equal(reads, 2);
  assert.equal([...timers.values()][0].delay, 2000);
  await tick();
  assert.equal(reads, 3);
  assert.equal([...timers.values()][0].delay, 60000);
  state.refreshD1Presence = () => {
    reads++;
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  const pending = tick();
  state.refreshPresenceOnAuthorityChange();
  assert.equal(reads, 4);
  assert.equal(timers.size, 0);
  stop();
  finish();
  await pending;
  assert.equal(timers.size, 0);
  assert.equal(state.refreshPresenceOnAuthorityChange, undefined);
  const source = fs.readFileSync(path.join(root, 'assets/js/admin/AdminDashboard.js'), 'utf8');
  assert.match(
    source,
    /presenceAuthorityByUid = new Map\(\s*snapshot.docs.map\(\(item\) => \[item.id, item.data\(\)\]\)\s*\);\s+dashboard.refreshPresenceOnAuthorityChange\?\.\(\)/
  );
});

test('presence expires without another write while another recent device remains online', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  const { AdminDashboard } = await isolatedModule('assets/js/admin/AdminDashboard.js', shared);
  const stamp = (milliseconds) => ({
    toMillis: () => milliseconds,
    toDate: () => new Date(milliseconds),
  });
  const state = {
    presenceAuthorityByUid: new Map(),
    presenceByUid: new Map([['s', [{ online: true, lastSeen: stamp(Date.now() - 150000) }]]]),
    legacyPresenceByUid: new Map(),
  };
  assert.equal(AdminDashboard.prototype.getStudentPresence.call(state, 's').isOnline, false);
  state.presenceByUid.get('s').push({ online: true, lastSeen: stamp(Date.now()) });
  state.presenceByUid
    .get('s')
    .push({ online: false, status: 'logged-out', lastSeen: stamp(Date.now()) });
  assert.equal(AdminDashboard.prototype.getStudentPresence.call(state, 's').isOnline, true);
  state.presenceAuthorityByUid.set('s', { sessionId: 'current' });
  state.presenceByUid.set(
    's',
    [1, 2].map(() => ({ online: true, accountSessionId: 'current', lastSeen: stamp(Date.now()) }))
  );
  assert.equal(
    AdminDashboard.prototype.getStudentPresence.call(state, 's').detail,
    'Active on the current device'
  );
  state.presenceAuthorityByUid.set('s', { sessionId: null });
  assert.equal(AdminDashboard.prototype.getStudentPresence.call(state, 's').label, 'Logged out');
  state.presenceAuthorityByUid.set('s', { sessionId: 'new', startedAt: stamp(Date.now() + 1000) });
  assert.equal(AdminDashboard.prototype.getStudentPresence.call(state, 's').isOnline, false);
  state.presenceByUid
    .get('s')
    .push({ online: true, accountSessionId: 'new', lastSeen: stamp(Date.now()) });
  assert.equal(AdminDashboard.prototype.getStudentPresence.call(state, 's').isOnline, true);
});

test('rejecting student access to admin ends local presence before signing out', async () => {
  const browser = fakeBrowser();
  const events = [];
  browser.window.sessionStorage = { getItem: () => 'student-1_device' };
  browser.window.location = { replace: () => events.push('redirect') };
  const shared = {
    waitForUser: async () => ({ uid: 'student-1' }),
    verifyRole: async () => false,
    auth: {},
    signOut: async () => events.push('signOut'),
    wireCommonNavigation() {},
    wireNotificationCenter() {},
    applyRoleNavigation() {},
    dashboardRole: 'admin',
    currentUserProfile: {},
    currentUserRole: 'student',
    updateDashboardGreeting() {},
    sessionState: {},
    db: {},
    escapeHtml: String,
    openView() {},
    showDashboardToast() {},
    initializeDashboardHistory() {},
    doc: (_, name, id) => `${name}/${id}`,
    setDoc: async (ref, fields) => {
      assert.equal(fields.online, false);
      assert.equal(fields.status, 'logged-out');
      events.push(ref);
    },
    serverTimestamp: () => 'now',
  };
  const { DashboardApplication } = await isolatedModule(
    'assets/js/controllers/dashboard/DashboardApplication.js',
    shared,
    browser
  );
  const app = new DashboardApplication({
    ...browser,
    loadDashboard: async () => {
      throw Error('must not initialize');
    },
  });
  await app.initialize();
  // D1 rollout must not reintroduce direct Firestore status writes on denial.
  assert.deepEqual(events, ['signOut', 'redirect']);
  app.dispose();
});

test('student directory refreshes expiring presence without snapshots and cleans its timer', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  shared.activeView = 'modify-students';
  const { AdminDashboard } = await isolatedModule('assets/js/admin/AdminDashboard.js', shared);
  let tick,
    cleanup,
    renders = 0,
    cleared,
    cancelled;
  const listeners = new Map();
  const state = {
    window: {
      setInterval: (callback, delay) => {
        tick = callback;
        assert.equal(delay, 15000);
        return 42;
      },
      clearInterval: (id) => {
        cleared = id;
      },
      cancelAnimationFrame(id) {
        cancelled = id;
      },
      requestAnimationFrame() {
        throw Error('background animation frames are suspended');
      },
    },
    scope: {
      listen: (_, event, callback) => listeners.set(event, callback),
      addCleanup: (callback) => {
        cleanup = callback;
      },
    },
    renderStudents: () => renders++,
  };
  AdminDashboard.prototype.initializePresenceExpiry.call(state);
  tick();
  tick();
  assert.equal(renders, 2);
  state.studentRenderFrame = 99;
  listeners.get('focus')();
  assert.equal(cancelled, 99);
  assert.equal(state.studentRenderFrame, undefined);
  listeners.get('visibilitychange')();
  assert.equal(renders, 4);
  cleanup();
  assert.equal(cleared, 42);
});

test('correction times reject equality and wrong event days while preserving second precision', async () => {
  const { correctionValues } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceCorrectionController.js'
  );
  const values = {
    checkIn: '2020-10-01T10:13:00',
    checkOut: '2020-10-01T10:13:30',
    eventDate: '2020-10-01',
    arrival: 'present',
    reason: 'Verified staff register',
  };
  assert.equal(correctionValues(values).end - correctionValues(values).start, 30000);
  assert.throws(() => correctionValues({ ...values, checkOut: values.checkIn }), /later than/);
  assert.throws(
    () => correctionValues({ ...values, eventDate: '2020-10-02' }),
    /selected event date/
  );
  assert.equal(correctionValues({ ...values, checkOut: '' }).end, null);
});

test('attendance duration displays sub-minute values honestly and flags invalid ordering', async () => {
  const { attendanceDuration } = await isolatedModule(
    'assets/js/core/dashboard/DashboardPresentation.js'
  );
  const start = new Date('2020-10-01T10:13:00+08:00');
  assert.equal(attendanceDuration(start, new Date(+start + 30000)), 'Less than 1 minute');
  assert.equal(attendanceDuration(start, start), 'Needs review — invalid duration');
  assert.equal(attendanceDuration(start, new Date(+start - 1)), 'Needs review — invalid duration');
  assert.equal(attendanceDuration(start, null), 'In progress');
});

test('correction modal preserves seconds, previews verified duration and disables invalid times', async () => {
  const browser = fakeBrowser();
  const { AttendanceCorrectionController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceCorrectionController.js',
    {},
    browser
  );
  const controller = new AttendanceCorrectionController({
    role: 'attendance_admin',
    escapeHtml: String,
    getStudents: () => [{ uid: 's', accountId: '123', firstName: 'Test', lastName: 'Student' }],
    getEvents: () => [
      {
        id: 'e',
        name: 'Event',
        date: '2020-10-01',
        timeIn: '07:00',
        checkInCutoff: '09:00',
        timeOut: '11:00',
        checkOutCutoff: '12:00',
      },
    ],
  });
  controller.modal = browser.document.querySelector('#attendanceCorrectionModal');
  const start = { toMillis: () => Date.parse('2020-10-01T10:13:10+08:00') };
  controller.open({ studentUid: 's', eventId: 'e', checkedInAt: start, checkedOutAt: start });
  assert.equal(browser.document.querySelector('#correctionCheckIn').value, '2020-10-01T10:13:10');
  assert.equal(browser.document.querySelector('#saveAttendanceCorrection').disabled, true);
  assert.match(browser.document.querySelector('#correctionTimeError').textContent, /later than/);
  browser.document.querySelector('#correctionCheckOut').value = '2020-10-01T10:13:40';
  controller.refreshValidation();
  assert.equal(browser.document.querySelector('#saveAttendanceCorrection').disabled, false);
  assert.match(
    browser.document.querySelector('#correctionAfter').textContent,
    /Less than 1 minute/
  );
  assert.match(browser.document.querySelector('#correctionSchedule').textContent, /2020-10-01/);
  browser.document.querySelector('#correctionCheckOut').value = '2020-10-02T10:13:40';
  controller.refreshValidation();
  assert.equal(browser.document.querySelector('#saveAttendanceCorrection').disabled, true);
  assert.match(
    browser.document.querySelector('#correctionTimeError').textContent,
    /selected event date/
  );
});

test('revocation requires confirmation and atomically archives exact attendance before removing active record', async () => {
  const { AttendanceRevocationController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceRevocationController.js'
  );
  const before = {
    studentUid: 's',
    studentId: '123',
    eventId: 'e',
    eventName: 'Event',
    status: 'completed',
    checkedInAt: new Date(1000),
    checkedOutAt: new Date(1000),
  };
  let active = before;
  const committed = [];
  const controller = new AttendanceRevocationController({
    db: {},
    user: { uid: 'admin' },
    role: 'attendance_admin',
    getStudents: () => [],
    requireRecentLogin: async () => {},
    transaction: async (_, run) => {
      const pending = [];
      await run({
        get: async () => ({ exists: () => Boolean(active), data: () => active }),
        set: (ref, data) => pending.push(['set', ref, data]),
        delete: (ref) => pending.push(['delete', ref]),
      });
      committed.push(...pending);
      active = null;
    },
  });
  const selected = { ...before, id: 's_e' };
  await assert.rejects(
    controller.revoke(selected, 'Verified erroneous manual entry', ''),
    /Type REVOKE/
  );
  assert.equal(committed.length, 0);
  await controller.revoke(selected, 'Verified erroneous manual entry', 'REVOKE');
  assert.equal(committed.length, 4);
  assert.equal(committed[0][2].original, before);
  assert.equal(committed[0][2].status, 'revoked');
  assert.equal(committed[0][2].revokedBy, 'admin');
  assert.equal(committed[1][2], committed[0][2]);
  assert.equal(committed[2][2].action, 'attendance-revoked');
  assert.equal(committed[2][2].after, null);
  assert.equal(committed[3][0], 'delete');
  assert.equal(before.checkedOutAt.getTime(), 1000);
  await assert.rejects(
    controller.revoke(selected, 'Verified erroneous manual entry', 'REVOKE'),
    /no longer active/
  );
  assert.equal(committed.length, 4);
});

test('revocation rejects stale, synthesized and unauthorized records without writes', async () => {
  const { AttendanceRevocationController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceRevocationController.js'
  );
  const before = { studentUid: 's', studentId: '123', eventId: 'e', status: 'completed' };
  let writes = 0;
  const options = {
    db: {},
    user: { uid: 'admin' },
    getStudents: () => [],
    requireRecentLogin: async () => {},
    transaction: async (_, run) =>
      run({
        get: async () => ({
          exists: () => true,
          data: () => ({ ...before, status: 'checked-in' }),
        }),
        set: () => writes++,
        delete: () => writes++,
      }),
  };
  const controller = new AttendanceRevocationController({ ...options, role: 'head_admin' });
  await assert.rejects(
    controller.revoke({ ...before, id: 's_e' }, 'Verified error in register', 'REVOKE'),
    /changed since/
  );
  await assert.rejects(
    controller.revoke(
      { ...before, id: 's_e', displayOnly: true },
      'Verified error in register',
      'REVOKE'
    ),
    /saved attendance/
  );
  for (const role of ['student', 'student_manager'])
    await assert.rejects(
      new AttendanceRevocationController({ ...options, role }).revoke(
        { ...before, id: 's_e' },
        'Verified error in register',
        'REVOKE'
      ),
      /role cannot/
    );
  assert.equal(writes, 0);
});

test('revocation modal shows selected student and event and cancel leaves attendance unchanged', async () => {
  const browser = fakeBrowser();
  const { AttendanceRevocationController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceRevocationController.js',
    {},
    browser
  );
  const controller = new AttendanceRevocationController({
    role: 'attendance_admin',
    document: browser.document,
    getStudents: () => [{ uid: 's', firstName: 'Test', lastName: 'Student' }],
  });
  controller.initialize();
  let focused = false;
  controller.open(
    { id: 's_e', studentUid: 's', eventId: 'e', eventName: 'Event', eventDate: '2020-10-01' },
    {
      focus: () => {
        focused = true;
      },
    }
  );
  assert.equal(controller.modal.hidden, false);
  assert.equal(browser.document.querySelector('#revocationStudent').textContent, 'Test Student');
  assert.match(browser.document.querySelector('#revocationEvent').textContent, /2020-10-01/);
  controller.close();
  assert.equal(controller.modal.hidden, true);
  assert.equal(focused, true);
  assert.equal(controller.record, null);
  controller.dispose();
});

test('cancelled readiness never starts check-in or writes attendance', async () => {
  let writes = 0,
    reads = 0,
    starts = 0;
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({
      setDoc: async () => writes++,
      getDocFromServer: async () => {
        reads++;
        throw Error('should not read');
      },
    }),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({
    getState: () => ({ events: [{ id: 'event' }], attendance: [] }),
    readiness: { require: async () => false },
    checkIn: {
      begin: async () => {
        starts++;
      },
    },
  });
  const button = { dataset: { attendEvent: 'event' }, disabled: false };
  await controller.handleEventClick({
    target: { closest: (selector) => (selector === '[data-attend-event]' ? button : null) },
  });
  assert.equal(writes, 0);
  assert.equal(reads, 0);
  assert.equal(starts, 0);
  controller.dispose();
});

test('authentication success feedback survives one redirect and is consumed once', async () => {
  const { SessionToastFeedback: Feedback } =
    await import('../../assets/js/controllers/ui/DashboardToastController.js');
  const data = new Map();
  const storage = {
    getItem: (key) => data.get(key),
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };
  Feedback.save(storage, 'login', 'student', 1000);
  assert.equal(Feedback.take(storage, 'login', 'student', 1001)[0], 'Logged in successfully');
  assert.equal(Feedback.take(storage, 'login', 'student', 1002), null);
  Feedback.save(storage, 'logout', '', 1000);
  assert.equal(Feedback.take(storage, 'logout', '', 1001)[0], 'Logged out successfully');
  for (const [uid, time] of [
    ['other', 1001],
    ['student', 62000],
    ['student', 999],
  ]) {
    Feedback.save(storage, 'login', 'student', 1000);
    assert.equal(Feedback.take(storage, 'login', uid, time), null);
  }
  Feedback.save(storage, 'unknown', '', 1000);
  assert.equal(data.size, 0);
});

test('unavailable session storage never breaks authentication feedback', async () => {
  const { SessionToastFeedback: Feedback } =
    await import('../../assets/js/controllers/ui/DashboardToastController.js');
  const storage = {
    getItem() {
      throw Error('blocked');
    },
    setItem() {
      throw Error('blocked');
    },
  };
  assert.doesNotThrow(() => Feedback.save(storage, 'login', 'student'));
  assert.equal(Feedback.take(storage, 'login', 'student'), null);
});

test('first-login setup completes on the server then restores the device session and reloads', async () => {
  const browser = fakeBrowser(),
    steps = [];
  browser.document.body.hasAttribute = () => true;
  const shared = birthdayOnboardingShared({
    setDoc: async () => {
      throw Error('No direct flag writes');
    },
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  browser.document.querySelector('#requiredNewPassword').value = 'Personal!new42';
  browser.document.querySelector('#requiredConfirmPassword').value = 'Personal!new42';
  const state = {
    document: browser.document,
    subscriptions: { pause: () => steps.push('pause'), resume: () => steps.push('resume') },
    window: { setTimeout: (fn) => fn(), location: { reload: () => steps.push('reload') } },
    studentProfile: shared.currentUserProfile,
    completeRequiredPasswordChange: browser.document.querySelector(
      '#completeRequiredPasswordChange'
    ),
    passwordResetApi: {
      completeFirstLogin: async () => {
        steps.push('server');
        return { signInAfter: 0 };
      },
    },
    restorePasswordSession: async () => steps.push('rebind'),
  };
  await StudentDashboard.prototype.handleRequiredPasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  assert.deepEqual(steps, ['pause', 'server', 'rebind', 'reload']);
});

test('password transitions invalidate late sync callbacks, resume only on verified success, and allow recovery after failed renewal', async () => {
  const { DeviceSessionController } = await isolatedModule(
    'assets/js/controllers/accounts/DeviceSessionController.js'
  );
  const { ScopedSubscriptions } =
    await import('../../assets/js/core/shared/ScopedSubscriptions.js');
  let data = 0,
    errors = 0,
    callback,
    failure;
  const subscriptions = new ScopedSubscriptions({ onError: () => errors++ });
  subscriptions.register('data', ['*'], (guard, onError) => {
    callback = guard(() => data++);
    failure = onError;
    return () => {};
  });
  subscriptions.setView('profile');
  const staleData = callback,
    staleError = failure;
  const finish = DeviceSessionController.pausePasswordSync(subscriptions, {});
  staleData();
  staleError(Error('session temporarily missing'));
  subscriptions.setView('dashboard');
  assert.equal(data, 0);
  assert.equal(errors, 0);
  finish(false);
  assert.equal(subscriptions.paused, true);
  const retry = DeviceSessionController.pausePasswordSync(subscriptions, {});
  retry(true);
  assert.equal(subscriptions.paused, false);
  callback();
  failure(Error('actual access failure'));
  assert.equal(data, 1);
  assert.equal(errors, 1);
  subscriptions.pause();
  DeviceSessionController.pausePasswordSync(subscriptions, {})(true);
  assert.equal(subscriptions.paused, true, 'must preserve an unrelated existing pause');
});

test('admin reset pauses syncing before password confirmation and resumes after a failed password check', async () => {
  const browser = fakeBrowser(),
    steps = [];
  const shared = birthdayOnboardingShared({
    auth: { currentUser: { uid: 'head', email: 'head@example.test' } },
    reauthenticateWithCredential: async () => {
      steps.push('verify');
      throw Error('wrong password');
    },
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  browser.document.querySelector('#temporaryPasswordResult').hidden = true;
  browser.document.querySelector('#currentStudentPassword').value = 'WrongPassword!';
  browser.document.querySelector('#studentPasswordResetReason').value = 'Student forgot password';
  const state = {
    document: browser.document,
    can: () => true,
    selectedPasswordStudent: { uid: 'student' },
    subscriptions: { pause: () => steps.push('pause'), resume: () => steps.push('resume') },
  };
  await AdminDashboard.prototype.handlePasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  assert.deepEqual(steps, ['pause', 'verify', 'resume']);
  steps.length = 0;
  state.subscriptions.passwordSyncPaused = true;
  await AdminDashboard.prototype.handlePasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  assert.deepEqual(
    steps,
    ['pause', 'verify'],
    'failed verification must not resume an earlier unconfirmed session'
  );
});

test('admin presence refresh rejects the stale password user and uses the current bound session', async () => {
  const oldUser = {
      uid: 'head',
      getIdToken: async () => {
        throw Error('Your session was transferred or ended. Sign in again.');
      },
    },
    renewed = { uid: 'head', getIdToken: async () => 'device-token' };
  const auth = { currentUser: renewed },
    browser = fakeBrowser();
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    birthdayOnboardingShared({ auth, currentUser: oldUser }),
    browser
  );
  let calls = 0;
  const state = {
    presenceClient: {
      list: async (user) => {
        calls++;
        assert.equal(await user.getIdToken(), 'device-token');
        return [];
      },
    },
    scheduleStudentsRender() {},
  };
  await AdminDashboard.prototype.refreshD1Presence.call(state);
  assert.equal(calls, 1);
  assert.equal(state.d1PresenceByUid.size, 0);
  auth.currentUser = { uid: 'different' };
  await assert.rejects(AdminDashboard.prototype.refreshD1Presence.call(state), /Sign in again/);
  assert.equal(calls, 1);
});

test('shared admin password confirmation updates dashboard session state through the existing restoration path', async () => {
  const browser = fakeBrowser(),
    oldUser = { uid: 'head' },
    renewed = { uid: 'head' },
    calls = [];
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    birthdayOnboardingShared({ auth: { currentUser: oldUser }, currentUser: oldUser }),
    browser
  );
  const dashboard = new AdminDashboard(browser);
  dashboard.restoreAdminPasswordSession = async (user) => {
    calls.push(user);
    return renewed;
  };
  assert.equal(await dashboard.recentLogin.rebind(oldUser), renewed);
  assert.deepEqual(calls, [oldUser]);
});

test('admin password renewal replaces the shared user and directory reads use the current bound session', async () => {
  const oldUser = {
      uid: 'head',
      getIdToken: () => {
        throw Error('stale password token');
      },
    },
    renewed = { uid: 'head', getIdToken: async () => 'device-token' };
  const auth = { currentUser: renewed },
    saved = [];
  const shared = birthdayOnboardingShared({
    auth,
    currentUser: oldUser,
    sessionState: { setSession: (session) => saved.push(session.user) },
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    fakeBrowser()
  );
  const result = await AdminDashboard.prototype.restoreAdminPasswordSession.call({}, oldUser, {
    rebind: async (user) => {
      assert.equal(user, oldUser);
      return renewed;
    },
  });
  assert.equal(result, renewed);
  assert.deepEqual(saved, [renewed]);
  let reads = 0;
  const state = {
    directoryClient: {
      list: async (user) => {
        reads++;
        assert.equal(user, renewed);
        assert.equal(await user.getIdToken(), 'device-token');
        return { students: [] };
      },
    },
    scheduleStudentsRender() {},
  };
  await AdminDashboard.prototype.refreshDirectory.call(state);
  assert.equal(reads, 1);
  auth.currentUser = { uid: 'other' };
  await assert.rejects(AdminDashboard.prototype.refreshDirectory.call(state), /Sign in again/);
  await assert.rejects(
    AdminDashboard.prototype.restoreAdminPasswordSession.call({}, oldUser, {
      rebind: async () => auth.currentUser,
    }),
    /account changed/
  );
  assert.equal(reads, 1);
  assert.equal(saved.length, 1);
});

test('successful admin password reset renews shared authority before directory syncing resumes', async () => {
  const browser = fakeBrowser(),
    steps = [],
    oldUser = { uid: 'head', email: 'admin@example.test' },
    renewed = { ...oldUser };
  const auth = { currentUser: oldUser },
    sessionState = {
      setSession: ({ user }) => {
        assert.equal(user, renewed);
        steps.push('shared-session');
      },
    };
  const shared = birthdayOnboardingShared({
    auth,
    currentUser: oldUser,
    sessionState,
    reauthenticateWithCredential: async () => steps.push('verify'),
  });
  const { AdminDashboard } = await isolatedModule(
    'assets/js/admin/AdminDashboard.js',
    shared,
    browser
  );
  browser.document.body.hasAttribute = () => true;
  browser.document.querySelector('#temporaryPasswordResult').hidden = true;
  browser.document.querySelector('#currentStudentPassword').value = 'TestOnlyPassword';
  browser.document.querySelector('#studentPasswordResetReason').value = 'Student requested reset';
  const state = {
    document: browser.document,
    can: () => true,
    scope: { initialized: true },
    selectedPasswordStudent: { uid: 'student' },
    subscriptions: { pause: () => steps.push('pause'), resume: () => steps.push('resume') },
    restoreAdminPasswordSession: (user) =>
      AdminDashboard.prototype.restoreAdminPasswordSession.call({}, user, {
        rebind: async () => {
          steps.push('rebind');
          auth.currentUser = renewed;
          return renewed;
        },
      }),
    passwordResetApi: {
      reset: async (user) => {
        assert.equal(user, renewed);
        steps.push('reset');
        return { temporaryPassword: 'TEST-ONLY' };
      },
    },
  };
  await AdminDashboard.prototype.handlePasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  assert.deepEqual(steps, ['pause', 'verify', 'rebind', 'shared-session', 'reset', 'resume']);
  assert.equal(browser.document.querySelector('#temporaryPasswordResult').hidden, false);
});

test('failed first-login session restoration offers recovery with the new password and never writes flags', async () => {
  const browser = fakeBrowser(),
    toasts = [];
  let writes = 0;
  browser.document.body.hasAttribute = () => true;
  const shared = birthdayOnboardingShared({
    setDoc: async () => writes++,
    showDashboardToast: (...args) => toasts.push(args),
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  browser.document.querySelector('#requiredNewPassword').value = 'Personal!new42';
  browser.document.querySelector('#requiredConfirmPassword').value = 'Personal!new42';
  const state = {
    document: browser.document,
    window: { setTimeout: (fn) => fn() },
    studentProfile: shared.currentUserProfile,
    completeRequiredPasswordChange: browser.document.querySelector(
      '#completeRequiredPasswordChange'
    ),
    passwordResetApi: { completeFirstLogin: async () => ({ signInAfter: 0 }) },
    restorePasswordSession: async () => {
      throw Error('device transferred');
    },
  };
  await StudentDashboard.prototype.handleRequiredPasswordChangeFormSubmit.call(state, {
    preventDefault() {},
  });
  assert.equal(writes, 0);
  assert.equal(state.requiredPasswordChangeBusy, false);
  assert.match(toasts.at(-1)[1], /Sign in with the new password/);
});

test('saved password recovery retries sign-in without changing the password again for both setup paths', async () => {
  for (const reset of [true, false]) {
    const browser = fakeBrowser(),
      actor = { uid: 'student-1', email: 'student@example.test' },
      notices = [];
    let saves = 0,
      signins = 0,
      reloads = 0;
    const shared = birthdayOnboardingShared({
      auth: { currentUser: actor },
      showDashboardToast: (...args) => notices.push(args),
      signInWithEmailAndPassword: async (_auth, email, password) => {
        signins++;
        assert.equal(email, actor.email);
        assert.equal(password, 'Personal!new42');
        if (signins === 1)
          throw Object.assign(Error('Offline'), { code: 'auth/network-request-failed' });
        return { user: actor };
      },
    });
    const { StudentDashboard } = await isolatedModule(
      'assets/js/student/StudentDashboard.js',
      shared,
      browser
    );
    browser.document.querySelector('#requiredNewPassword').value = 'Personal!new42';
    browser.document.querySelector('#requiredConfirmPassword').value = 'Personal!new42';
    const save = async () => {
      saves++;
      return { signInAfter: 0 };
    };
    const state = {
      document: browser.document,
      window: { setTimeout: (fn) => fn(), location: { reload: () => reloads++ } },
      studentProfile: { ...shared.currentUserProfile, passwordResetRequired: reset },
      completeRequiredPasswordChange: browser.document.querySelector(
        '#completeRequiredPasswordChange'
      ),
      passwordResetApi: { complete: save, completeFirstLogin: save },
    };
    const submit = () =>
      StudentDashboard.prototype.handleRequiredPasswordChangeFormSubmit.call(state, {
        preventDefault() {},
      });
    await submit();
    assert.equal(saves, 1);
    assert.equal(state.passwordRecovery.saved, true);
    assert.equal(state.completeRequiredPasswordChange.disabled, true);
    assert.equal(state.completeRequiredPasswordChange.hidden, true);
    assert.match(
      browser.document.querySelector('#requiredPasswordChangeTitle').textContent,
      /successfully/
    );
    await submit();
    assert.equal(saves, 1);
    assert.equal(signins, 1);
    await state.passwordRecovery.retry();
    assert.equal(saves, 1);
    assert.equal(signins, 2);
    assert.equal(reloads, 1);
    state.passwordRecovery.dispose();
    assert.equal(browser.document.querySelector('#requiredNewPassword').value, '');
  }
});

test('uncertain password save offers sign-in recovery while definitive validation failures retain the password form', async () => {
  for (const status of [undefined, 503, 400]) {
    const browser = fakeBrowser(),
      actor = { uid: 'student-1', email: 'student@example.test' };
    let saves = 0,
      signins = 0,
      resumed = 0;
    const shared = birthdayOnboardingShared({
      auth: { currentUser: actor },
      signInWithEmailAndPassword: async () => {
        signins++;
        return { user: actor };
      },
    });
    const { StudentDashboard } = await isolatedModule(
      'assets/js/student/StudentDashboard.js',
      shared,
      browser
    );
    browser.document.querySelector('#requiredNewPassword').value = 'Personal!new42';
    browser.document.querySelector('#requiredConfirmPassword').value = 'Personal!new42';
    const state = {
      document: browser.document,
      window: { setTimeout: (fn) => fn(), location: { reload() {} } },
      studentProfile: shared.currentUserProfile,
      completeRequiredPasswordChange: browser.document.querySelector(
        '#completeRequiredPasswordChange'
      ),
      subscriptions: { pause() {}, resume: () => resumed++ },
      passwordResetApi: {
        completeFirstLogin: async () => {
          saves++;
          throw Object.assign(Error('Request failed'), { status });
        },
        call: async () => ({ current: true }),
      },
    };
    await StudentDashboard.prototype.handleRequiredPasswordChangeFormSubmit.call(state, {
      preventDefault() {},
    });
    if (status === 400) {
      assert.equal(state.passwordRecovery, undefined);
      assert.equal(state.completeRequiredPasswordChange.disabled, false);
      assert.equal(resumed, 1);
    } else {
      assert.equal(state.passwordRecovery.saved, false);
      assert.equal(state.completeRequiredPasswordChange.disabled, true);
      assert.equal(resumed, 0);
      await state.passwordRecovery.retry();
      assert.equal(signins, 1);
      assert.equal(saves, 1);
      state.passwordRecovery.dispose();
    }
  }
});

test('password recovery prevents duplicate sign-ins, observes throttling, and clears its timer and callback on disposal', async () => {
  const browser = fakeBrowser(),
    timers = new Map();
  let now = 1000,
    calls = 0,
    finish;
  browser.window.setTimeout = (fn, delay) => {
    timers.set(1, { fn, delay });
    return 1;
  };
  browser.window.clearTimeout = (id) => timers.delete(id);
  const { PasswordRecoveryController } = await isolatedModule(
    'assets/js/controllers/accounts/PasswordRecoveryController.js',
    {},
    browser
  );
  const controller = new PasswordRecoveryController({ ...browser, notify() {}, now: () => now });
  controller.enter({
    saved: true,
    retry: async () => {
      calls++;
      return new Promise((resolve) => (finish = resolve));
    },
  });
  const first = controller.retry();
  await controller.retry();
  assert.equal(calls, 1);
  finish();
  await first;
  controller.failed({ code: 'auth/too-many-requests' });
  await controller.retry();
  assert.equal(calls, 1);
  assert.equal(controller.button.disabled, true);
  assert.equal(timers.get(1).delay, 60000);
  assert.match(
    browser.document.querySelector('#requiredPasswordRecoveryStatus').textContent,
    /does not guarantee/
  );
  now += 60000;
  timers.get(1).fn();
  assert.equal(controller.button.disabled, false);
  controller.failed({ code: 'auth/too-many-requests' });
  controller.dispose();
  assert.equal(timers.size, 0);
  assert.equal(controller.restore, null);
  assert.equal(controller.button.onclick, null);
});

test('password session restoration signs in with the new credential before binding and rejects account substitution', async () => {
  const browser = fakeBrowser(),
    steps = [],
    auth = { currentUser: { uid: 'student-1' } };
  let returnedUid = 'student-1';
  const shared = birthdayOnboardingShared({
    auth,
    signInWithEmailAndPassword: async (instance, email, password) => {
      assert.equal(instance, auth);
      assert.equal(email, 'student@example.test');
      assert.equal(password, 'Personal!new42');
      steps.push('signin');
      return { user: { uid: returnedUid } };
    },
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  const rebind = async (user) => {
    steps.push('bind');
    return { ...user, presenceSession: 'same-installation' };
  };
  const user = await StudentDashboard.prototype.restorePasswordSession.call(
    {},
    'student@example.test',
    'Personal!new42',
    { rebind }
  );
  assert.equal(user.uid, 'student-1');
  assert.deepEqual(steps, ['signin', 'bind']);
  returnedUid = 'another-account';
  steps.length = 0;
  await assert.rejects(
    StudentDashboard.prototype.restorePasswordSession.call(
      {},
      'student@example.test',
      'Personal!new42',
      { rebind }
    ),
    /account changed/
  );
  assert.deepEqual(steps, ['signin']);
});

test('student attendance search filters on the first typed letter and clears without submitting', async () => {
  const browser = fakeBrowser();
  const { StudentAttendanceListController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceListController.js',
    {},
    browser
  );
  const records = [
    { id: 'bits', eventName: 'BITS CLEANUP', eventDate: '2026-10-28', checkedOutAt: 'saved' },
    { id: 'day2', eventName: 'Day 2 Intramurals', eventDate: '2026-10-20', checkedOutAt: 'saved' },
  ];
  let shown = [],
    renders = 0;
  const controller = new StudentAttendanceListController({
    summary: { needsReview: () => false },
    getEvents: () => [],
    render: () => {
      renders++;
      shown = controller.select(records);
    },
    pageSize: 1,
  });
  controller.initialize();
  controller.page = 1;
  const search = browser.document.querySelector('#studentAttendanceSearch');
  search.value = 'b';
  await search.emit('input', { preventDefault() {} });
  assert.deepEqual(
    Array.from(shown, (row) => row.id),
    ['bits']
  );
  assert.equal(controller.page, 0);
  search.value = 'NO MATCH';
  await search.emit('input', { preventDefault() {} });
  assert.equal(shown.length, 0);
  search.value = '';
  await search.emit('input', { preventDefault() {} });
  assert.equal(
    browser.document.querySelector('#studentAttendancePageInfo').textContent,
    '1–1 of 2 records'
  );
  const before = renders;
  controller.dispose();
  await search.emit('input', { preventDefault() {} });
  assert.equal(renders, before);
});

test('paused subscriptions reject late data/errors and stay stopped across visibility and navigation until resumed', async () => {
  const { ScopedSubscriptions } = await import(
    pathToFileURL(path.join(root, 'assets/js/core/shared/ScopedSubscriptions.js'))
  );
  let starts = 0,
    stops = 0,
    received = 0,
    errors = 0;
  const callbacks = [];
  const subscriptions = new ScopedSubscriptions({ onError: () => errors++ });
  subscriptions.register('profile', ['*'], (guard, onError) => {
    starts++;
    callbacks.push({ data: guard(() => received++), error: onError });
    return () => stops++;
  });
  subscriptions.setView('dashboard');
  callbacks[0].data();
  subscriptions.pause();
  subscriptions.pause();
  callbacks[0].data();
  callbacks[0].error(Error('Permission removed during logout'));
  subscriptions.setVisible(false);
  subscriptions.setView('profile');
  subscriptions.setVisible(true);
  assert.equal(starts, 1);
  assert.equal(stops, 1);
  assert.equal(received, 1);
  assert.equal(errors, 0);
  subscriptions.resume();
  subscriptions.resume();
  assert.equal(starts, 2);
  assert.equal(subscriptions.view, 'profile');
  callbacks[0].error(Error('Old listener'));
  assert.equal(errors, 0);
  callbacks[1].error(Error('Genuine sync failure'));
  assert.equal(errors, 1);
  subscriptions.stop();
});

for (const role of ['admin', 'student'])
  for (const fails of [false, true]) {
    test(
      role +
        ' logout stops data listeners before release and ' +
        (fails ? 'restores them on failure' : 'ignores revoked-access callbacks'),
      async () => {
        const browser = fakeBrowser(),
          errors = [],
          calls = [],
          callbacks = [];
        browser.window.dispatchEvent = () => {};
        browser.window.location = { replace: () => calls.push('redirect') };
        browser.sessionStorage.removeItem = () => {};
        const { ScopedSubscriptions } = await import(
          pathToFileURL(path.join(root, 'assets/js/core/shared/ScopedSubscriptions.js'))
        );
        const subscriptions = new ScopedSubscriptions({ onError: (error) => errors.push(error) });
        subscriptions.register('profile', ['*'], (guard, onError) => {
          callbacks.push(onError);
          calls.push('subscribe');
          return () => calls.push('stop');
        });
        subscriptions.setView('dashboard');
        const user = { uid: 'test-user', getIdToken: async () => 'test-token' },
          auth = { currentUser: user };
        const shared = {
          dashboardRole: role,
          currentUser: user,
          currentUserRole: role,
          currentUserProfile: {},
          activeView: 'dashboard',
          previousView: 'dashboard',
          pageCopy: {},
          ROLE_VIEWS: {},
          ROLE_ACCESS_LABELS: {},
          roleLabel: () => role,
          renderView() {},
          openView() {},
          setDashboardViewState() {},
          db: {},
          auth,
          sessionState: {
            dashboard: {
              dashboard: { subscriptions, updatePresence() {} },
              dispose: () => {
                calls.push('dispose');
                subscriptions.stop();
              },
            },
          },
          signOut: async () => {
            calls.push('signOut');
            callbacks[0](Error('Auth removed'));
            auth.currentUser = null;
          },
          setDoc: async () => {},
          doc() {},
          serverTimestamp() {},
          showDashboardToast: (title) => calls.push(title),
        };
        const fetch = async () => {
          calls.push('release');
          assert.equal(subscriptions.paused, true);
          callbacks[0](Error('Session released'));
          return {
            ok: !fails,
            json: async () => (fails ? { error: 'Release unavailable' } : { released: true }),
          };
        };
        const { DashboardNavigationController } = await isolatedModule(
          'assets/js/controllers/dashboard/DashboardNavigationController.js',
          shared,
          { ...browser, fetch, AbortSignal, Event, console: { ...console, error() {} } }
        );
        const navigation = new DashboardNavigationController({ ...browser, history: {} });
        navigation.initialize();
        navigation.logoutAction.run = async ({ action }) => action();
        await browser.document.querySelector('#confirmLogout').emit('click');
        assert.ok(calls.indexOf('stop') < calls.indexOf('release'));
        assert.equal(errors.length, 0);
        if (fails) {
          assert.equal(subscriptions.paused, false);
          assert.equal(callbacks.length, 2);
          assert.equal(auth.currentUser, user);
          assert.ok(!calls.includes('redirect'));
          callbacks[1](Error('Real error'));
          assert.equal(errors.length, 1);
        } else {
          assert.equal(auth.currentUser, null);
          assert.ok(calls.indexOf('release') < calls.indexOf('signOut'));
          assert.ok(calls.includes('redirect'));
        }
        navigation.dispose();
        subscriptions.stop();
      }
    );
  }

test('correction arrival follows the Philippine cutoff, including the exact boundary', async () => {
  const { correctionValues } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceCorrectionController.js'
  );
  const event = { date: '2020-10-01', timeOut: '11:00', checkInCutoff: '09:00' };
  const input = {
    event,
    eventDate: event.date,
    checkIn: '2020-10-01T08:59:59',
    arrival: 'late',
    reason: 'Verified with event staff',
  };
  assert.equal(correctionValues(input).arrival, 'present');
  assert.equal(
    correctionValues({ ...input, checkIn: '2020-10-01T09:00:00', arrival: 'present' }).arrival,
    'late'
  );
  assert.equal(
    correctionValues({
      ...input,
      event: { ...event, lateAfterAt: new Date('2020-10-01T10:00:00+08:00') },
      checkIn: '2020-10-01T09:30:00',
    }).arrival,
    'present'
  );
  const absent = correctionValues({ ...input, arrival: 'absent', checkIn: '', checkOut: '' });
  assert.equal(absent.start, null);
  assert.equal(absent.end, null);
  assert.throws(() => correctionValues({ ...input, arrival: 'absent', reason: '' }), /reason/);
});

test('absent correction preserves exact original attendance in its immutable audit and clears active times', async () => {
  const { AttendanceCorrectionController, correctionVersion } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceCorrectionController.js'
  );
  const before = {
    studentUid: 's',
    eventId: 'e',
    checkedInAt: new Date('2020-10-01T07:00:00+08:00'),
    checkedOutAt: new Date('2020-10-01T11:00:00+08:00'),
    attendedAt: new Date('2020-10-01T07:00:00+08:00'),
    status: 'completed',
    arrivalStatus: 'present',
    duringAttendance: { checkpointId: 'old' },
    checkInLocation: { latitude: 1 },
    checkOutLocation: { latitude: 1 },
  };
  const writes = [];
  const controller = new AttendanceCorrectionController({
    db: {},
    user: { uid: 'admin' },
    role: 'attendance_admin',
    getStudents: () => [{ uid: 's', accountId: '123', active: true, section: '2A' }],
    getEvents: () => [
      {
        id: 'e',
        date: '2020-10-01',
        name: 'Event',
        audience: 'All students',
        timeIn: '07:00',
        timeOut: '11:00',
      },
    ],
    transaction: async (_, run) =>
      run({
        get: async () => ({ exists: () => true, data: () => before }),
        set: (ref, data) => writes.push(data),
      }),
  });
  const input = {
    studentUid: 's',
    eventId: 'e',
    arrival: 'absent',
    reason: 'Verified absence with event staff',
    expectedVersion: correctionVersion(before),
  };
  await controller.save(input);
  assert.equal(writes[0].status, 'absent');
  assert.equal(writes[0].arrivalStatus, 'absent');
  for (const field of [
    'attendedAt',
    'checkedInAt',
    'checkedOutAt',
    'checkInLocation',
    'checkOutLocation',
  ])
    assert.equal(field in writes[0], false);
  assert.equal(writes[1].before, before);
  assert.equal(writes[1].after, writes[0]);
  assert.equal(writes[0].duringAttendance, before.duringAttendance);
  assert.equal(writes[2].action, 'attendance-corrected');
  assert.equal(writes.length, 3);
  await assert.rejects(controller.save({ ...input, expectedVersion: 'stale' }), /changed since/);
  assert.equal(writes.length, 3);
  await assert.rejects(controller.save({ ...input, requestId: 'pending' }), /Decline/);
  assert.equal(writes.length, 3);
});

test('review and cancel write nothing; only explicit confirmation saves an absent correction', async () => {
  const browser = fakeBrowser(),
    { AttendanceCorrectionController } = await isolatedModule(
      'assets/js/controllers/attendance/AttendanceCorrectionController.js',
      {},
      browser
    );
  const controller = new AttendanceCorrectionController({
    db: {},
    user: { uid: 'admin' },
    role: 'attendance_admin',
    escapeHtml: String,
    getStudents: () => [{ uid: 's', accountId: '123' }],
    getEvents: () => [
      {
        id: 'e',
        date: '2020-10-01',
        name: 'Event',
        timeIn: '07:00',
        checkInCutoff: '09:00',
        timeOut: '11:00',
        audience: 'All students',
      },
    ],
    notify: () => {},
  });
  controller.initialize();
  controller.open({ studentUid: 's', eventId: 'e', status: 'absent' });
  const field = (id) => browser.document.querySelector('#' + id);
  field('correctionReason').value = 'Verified absence with event staff';
  let saves = 0;
  controller.save = async () => {
    saves++;
  };
  await controller.submit();
  assert.ok(controller.review);
  assert.equal(saves, 0);
  assert.equal(field('correctionReview').hidden, false);
  await controller.submit();
  assert.equal(saves, 0);
  assert.match(field('correctionSubmitError').textContent, /Confirm/);
  field('correctionAbsentConfirm').checked = true;
  controller.onChange({ target: { id: 'correctionAbsentConfirm' } });
  assert.ok(controller.review);
  await controller.submit();
  assert.equal(saves, 1);
  assert.equal(controller.modal.hidden, true);
  controller.open({ studentUid: 's', eventId: 'e', status: 'absent' });
  controller.close();
  assert.equal(saves, 1);
  controller.dispose();
});

test('failed correction saves retain the reviewed proposal for retry and duplicate submits are blocked', async () => {
  const browser = fakeBrowser(),
    { AttendanceCorrectionController } = await isolatedModule(
      'assets/js/controllers/attendance/AttendanceCorrectionController.js',
      {},
      browser
    );
  const event = {
    id: 'e',
    date: '2020-10-01',
    timeIn: '07:00',
    checkInCutoff: '09:00',
    timeOut: '11:00',
  };
  const controller = new AttendanceCorrectionController({
    db: {},
    user: { uid: 'admin' },
    role: 'attendance_admin',
    escapeHtml: String,
    getStudents: () => [],
    getEvents: () => [event],
    notify: () => {},
  });
  controller.modal = browser.document.querySelector('#attendanceCorrectionModal');
  controller.modal.hidden = false;
  const input = {
    studentUid: 's',
    eventId: 'e',
    arrival: 'present',
    reason: 'Verified with staff',
  };
  controller.showReview(null, input, {
    start: new Date('2020-10-01T08:00:00+08:00'),
    end: null,
    arrival: 'present',
    reason: input.reason,
  });
  let rejectSave,
    calls = 0;
  controller.save = () => {
    calls++;
    return new Promise((resolve, reject) => {
      rejectSave = reject;
    });
  };
  const pending = controller.submit();
  await controller.submit();
  assert.equal(calls, 1);
  rejectSave(Error('Connection unavailable'));
  await pending;
  assert.ok(controller.review);
  assert.equal(controller.modal.hidden, false);
  assert.match(browser.document.querySelector('#correctionSubmitError').textContent, /Connection/);
  assert.equal(browser.document.querySelector('#saveAttendanceCorrection').disabled, false);
});

test('explicit absent corrections are excluded from attended totals and preserved in student summary', async () => {
  const { AttendanceSummaryService } = await isolatedModule(
    'assets/js/controllers/reports/AttendanceSummaryService.js'
  );
  const { StudentAttendanceSummaryService } = await isolatedModule(
    'assets/js/controllers/reports/StudentAttendanceSummaryService.js'
  );
  const student = { uid: 's', section: '2A', active: true },
    event = {
      id: 'e',
      date: '2020-10-01',
      name: 'Event',
      timeIn: '07:00',
      timeOut: '11:00',
      checkOutCutoff: '12:00',
      attendanceRoster: { s: '2A' },
      audience: 'All students',
    };
  const record = {
    studentUid: 's',
    eventId: 'e',
    eventDate: event.date,
    status: 'absent',
    arrivalStatus: 'absent',
    recordSource: 'admin-corrected',
  };
  const summary = new AttendanceSummaryService({
    closeDate: () => new Date(1),
    checkoutCloseDate: () => new Date(2),
    now: () => new Date(3),
  }).summarize(student, [event], [record]);
  assert.equal(summary.attendedCount, 0);
  assert.equal(summary.presentDays, 0);
  assert.equal(summary.absences.length, 1);
  const projection = new StudentAttendanceSummaryService().project(
    { student, events: [event], attendance: [record], verified: true },
    {},
    Date.parse('2020-10-01T10:00:00+08:00')
  );
  assert.equal(projection.rows[0].status, 'absent');
  assert.equal(projection.counts.absent, 1);
  assert.equal(projection.counts.present, 0);
});

test('Present selection cannot silently ignore a late check-in while the reason is edited', async () => {
  const browser = fakeBrowser(),
    { AttendanceCorrectionController } = await isolatedModule(
      'assets/js/controllers/attendance/AttendanceCorrectionController.js',
      {},
      browser
    );
  const controller = new AttendanceCorrectionController({
    role: 'attendance_admin',
    escapeHtml: String,
    getStudents: () => [{ uid: 's', accountId: '123' }],
    getEvents: () => [
      {
        id: 'e',
        name: 'Event',
        date: '2020-10-01',
        timeIn: '07:00',
        checkInCutoff: '09:00',
        timeOut: '11:00',
      },
    ],
  });
  controller.initialize();
  controller.open({
    studentUid: 's',
    eventId: 'e',
    arrivalStatus: 'late',
    checkedInAt: new Date('2020-10-01T10:00:00+08:00'),
  });
  const choice = { dataset: { correctionStatus: 'present' } };
  controller.onClose({
    target: { closest: (s) => (s === '[data-correction-status]' ? choice : null) },
  });
  const field = (id) => browser.document.querySelector('#' + id);
  assert.equal(field('saveAttendanceCorrection').disabled, true);
  assert.match(field('correctionTimeError').textContent, /For Present, set check-in before/);
  field('correctionReason').value = 'Verified with event staff';
  controller.onChange({ target: { id: 'correctionReason' } });
  assert.equal(field('saveAttendanceCorrection').disabled, true);
  field('correctionCheckIn').value = '2020-10-01T08:55:00';
  controller.onChange({ target: { id: 'correctionCheckIn' } });
  assert.equal(field('saveAttendanceCorrection').disabled, false);
  assert.equal(field('correctionArrival').value, 'present');
  controller.dispose();
});

test('correction validation leaves unchanged native time constraints alone while typing', async () => {
  const browser = fakeBrowser(),
    { AttendanceCorrectionController } = await isolatedModule(
      'assets/js/controllers/attendance/AttendanceCorrectionController.js',
      {},
      browser
    );
  const event = {
    id: 'e',
    date: '2020-10-01',
    name: 'Event',
    timeIn: '07:00',
    checkInCutoff: '09:00',
    timeOut: '11:00',
  };
  const counts = {},
    field = (id) => browser.document.querySelector('#' + id);
  for (const id of ['correctionCheckIn', 'correctionCheckOut'])
    for (const property of ['min', 'max', 'disabled', 'required']) {
      let value = ['disabled', 'required'].includes(property) ? false : '';
      const key = id + ':' + property;
      counts[key] = 0;
      Object.defineProperty(field(id), property, {
        configurable: true,
        get: () => value,
        set: (next) => {
          value = next;
          counts[key]++;
        },
      });
    }
  const controller = new AttendanceCorrectionController({
    role: 'attendance_admin',
    escapeHtml: String,
    getStudents: () => [{ uid: 's', accountId: '123' }],
    getEvents: () => [event],
  });
  controller.initialize();
  controller.open({
    studentUid: 's',
    eventId: 'e',
    checkedInAt: new Date('2020-10-01T08:42:06+08:00'),
  });
  const initial = { ...counts };
  for (const minute of ['03', '37']) {
    field('correctionCheckIn').value = '2020-10-01T08:' + minute + ':06';
    controller.onChange({ target: { id: 'correctionCheckIn' } });
  }
  field('correctionCheckOut').value = '2020-10-01T11:37:06';
  controller.onChange({ target: { id: 'correctionCheckOut' } });
  assert.deepEqual(counts, initial);
  assert.equal(field('correctionCheckIn').value, '2020-10-01T08:37:06');
  event.date = '2020-10-02';
  controller.refreshValidation();
  assert.equal(field('correctionCheckIn').min, '2020-10-02T00:00:00');
  assert.equal(field('correctionCheckOut').max, '2020-10-02T23:59:59');
  assert.equal(counts['correctionCheckIn:min'], initial['correctionCheckIn:min'] + 1);
  field('correctionArrival').value = 'absent';
  controller.refreshValidation();
  assert.equal(field('correctionCheckIn').disabled, true);
  assert.equal(field('correctionCheckIn').required, false);
  field('correctionArrival').value = 'present';
  controller.refreshValidation();
  assert.equal(field('correctionCheckIn').disabled, false);
  assert.equal(field('correctionCheckIn').required, true);
  controller.dispose();
});

test('correction review uses the current administrator profile name instead of login email or UID', async () => {
  const browser = fakeBrowser(),
    { AttendanceCorrectionController } = await isolatedModule(
      'assets/js/controllers/attendance/AttendanceCorrectionController.js',
      {},
      browser
    );
  let name = 'School Administrator';
  const controller = new AttendanceCorrectionController({
    user: { uid: 'admin-uid', email: 'login@example.test', displayName: 'Old name' },
    getActorName: () => name,
    escapeHtml: String,
    getStudents: () => [],
    getEvents: () => [],
  });
  const values = {
    arrival: 'absent',
    start: null,
    end: null,
    reason: 'Verified absence with staff',
  };
  controller.showReview(null, { studentUid: 's', eventId: 'e' }, values);
  const actor = browser.document.querySelector('#correctionReviewActor');
  assert.equal(actor.textContent, 'School Administrator');
  name = '  Updated Admin Name  ';
  controller.showReview(null, { studentUid: 's', eventId: 'e' }, values);
  assert.equal(actor.textContent, 'Updated Admin Name');
  name = '';
  controller.showReview(null, { studentUid: 's', eventId: 'e' }, values);
  assert.equal(actor.textContent, 'Administrator');
  const fallback = new AttendanceCorrectionController({
    user: { uid: 'private-uid', email: 'private@example.test' },
    escapeHtml: String,
    getStudents: () => [],
    getEvents: () => [],
  });
  fallback.showReview(null, { studentUid: 's', eventId: 'e' }, values);
  assert.equal(actor.textContent, 'Administrator');
});

test('correction history pages immutable audits newest first with a bounded cursor query', async () => {
  const { AttendanceCorrectionHistoryRepository, correctionHistoryRows } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceCorrectionHistoryController.js'
  );
  const requests = [];
  const docs = Array.from({ length: 20 }, (_, i) => ({
    id: String(i),
    data: () => ({ by: 'admin', reason: 'Verified' }),
  }));
  const repo = new AttendanceCorrectionHistoryRepository('db', async (request) => {
    requests.push(request);
    return { docs };
  });
  const page = await repo.page({ attendanceId: 's_e' });
  assert.equal(page.records.length, 20);
  assert.equal(page.more, true);
  assert.equal(page.cursor, docs[19]);
  assert.equal(requests[0][0].path, 'db/attendance/s_e/corrections');
  assert.equal(requests[0][1][0], 'at');
  assert.equal(requests[0][1][1], 'desc');
  assert.equal(requests[0][2].limit, 20);
  await repo.page({ attendanceId: 's_e', cursor: page.cursor });
  assert.equal(requests[1][2].cursor, docs[19]);
  await assert.rejects(repo.page({ attendanceId: '../other' }));
  await assert.rejects(repo.page({ attendanceId: 's_e', size: 100 }));
  assert.equal(requests.length, 2);
  const audit = {
    before: { arrivalStatus: 'present', status: 'checked-in', checkedInAt: '2026-11-25T01:00:00Z' },
    after: { status: 'absent' },
  };
  const original = JSON.stringify(audit),
    rows = correctionHistoryRows(audit);
  assert.equal(rows[0][1], 'Present');
  assert.equal(rows[0][2], 'Absent');
  assert.match(rows[1][1], /9:00:00/);
  assert.equal(rows[1][2], 'Not recorded');
  assert.equal(JSON.stringify(audit), original);
});

test('history is on demand, escapes content, preserves pages on failure and ignores closed requests', async () => {
  const browser = fakeBrowser();
  let calls = 0,
    fail = false,
    resolve;
  let role = 'attendance_admin';
  const { AttendanceCorrectionHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceCorrectionHistoryController.js',
    {},
    browser
  );
  const controller = new AttendanceCorrectionHistoryController({
    ...browser,
    getRole: () => role,
    getStudents: () => [],
    getActorName: () => '<Admin>',
    escapeHtml: (value) => String(value).replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
    repository: {
      page: async () => {
        calls++;
        if (fail) throw Error('offline');
        return {
          records: [
            {
              id: 'a',
              by: 'admin',
              reason: '<script>bad</script>',
              before: null,
              after: { status: 'absent' },
              at: '2026-11-25T01:00:00Z',
            },
          ],
          cursor: 'cursor',
          more: true,
        };
      },
    },
  });
  controller.initialize();
  assert.equal(calls, 0);
  const record = { id: 's_e', studentUid: 's', eventId: 'e' };
  role = 'student';
  await controller.open(record);
  assert.equal(calls, 0);
  role = 'attendance_admin';
  await controller.open({ ...record, id: 'forged' });
  assert.equal(calls, 0);
  await controller.open(record);
  assert.equal(calls, 1);
  const entries = browser.document.querySelector('#correctionHistoryEntries');
  assert.match(entries.innerHTML, /&lt;Admin&gt;/);
  assert.doesNotMatch(entries.innerHTML, /<script>/);
  fail = true;
  await controller.load();
  assert.equal(controller.records.length, 1);
  assert.equal(controller.cursor, 'cursor');
  assert.equal(browser.document.querySelector('#correctionHistoryMore').textContent, 'Retry');
  controller.repository.page = () => new Promise((done) => (resolve = done));
  const pending = controller.load();
  controller.close();
  resolve({ records: [{ id: 'late' }], more: false });
  await pending;
  assert.equal(entries.innerHTML, '');
  assert.equal(controller.records.length, 0);
  controller.dispose();
  assert.equal(controller.scope.cleanups.length, 0);
});

test('quick attendance statuses filter loaded sessions without reads and preserve search context', async () => {
  const browser = fakeBrowser();
  let reads = 0;
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js',
    {},
    browser
  );
  const controller = new AttendanceHistoryController({
    repository: {
      page: () => {
        reads++;
      },
    },
    getStudents: () => [
      { uid: 's', firstName: 'Alex' },
      { uid: 'other', firstName: 'Other' },
    ],
    getEvents: () => [{ id: 'e', date: '2026-11-25' }],
    summary: { needsReview: (r) => r.review },
    render() {},
    notify() {},
  });
  controller.applied = { event: 'e', session: 'both', search: 'alex', status: '' };
  controller.records = [
    {
      id: '1',
      studentUid: 's',
      eventId: 'e',
      checkedInAt: 1,
      arrivalStatus: 'present',
      review: true,
    },
    {
      id: '2',
      studentUid: 's',
      eventId: 'e',
      checkedInAt: 2,
      checkedOutAt: 3,
      arrivalStatus: 'late',
    },
    { id: '3', studentUid: 's', eventId: 'e', status: 'absent' },
    { id: '4', studentUid: 'other', eventId: 'e', checkedInAt: 1, arrivalStatus: 'present' },
  ];
  for (const [status, ids] of [
    ['', ['1', '2', '3']],
    ['present', ['1']],
    ['late', ['2']],
    ['absent', ['3']],
    ['review', ['1']],
  ])
    assert.deepEqual(
      Array.from(controller.displayRecords({ ...controller.applied, status }), (r) => r.id),
      ids
    );
  controller.initialize();
  const button = { disabled: false, dataset: { attendanceQuickStatus: 'present' } };
  browser.document.querySelector('#attendanceStudentSearch').value = 'alex';
  browser.document.querySelector('#adminAttendanceEventFilter').value = 'e';
  controller.onQuickFilter({ target: { closest: () => button } });
  assert.equal(reads, 0);
  assert.equal(controller.applied.search, 'alex');
  assert.equal(controller.applied.status, 'present');
  assert.equal(controller.records.length, 4);
  controller.dispose();
});

test('quick status counts include verified projected absences, overlap review, and exclude unloaded roster guesses', async () => {
  const browser = fakeBrowser();
  const { AttendanceHistoryController } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceHistoryController.js',
    {},
    browser
  );
  const projected = {
    id: 'absent:s:e',
    studentUid: 's',
    eventId: 'e',
    status: 'absent',
    displayOnly: true,
  };
  const controller = new AttendanceHistoryController({
    getStudents: () => [{ uid: 's' }],
    getEvents: () => [{ id: 'e' }],
    summary: { needsReview: (r) => r.review },
    prepareRecords: (rows, state) =>
      state.verified && !state.partial && !state.busy ? [...rows, projected] : rows,
  });
  controller.applied = { event: 'e', status: 'present' };
  controller.verified = true;
  controller.more = false;
  controller.records = [
    {
      id: 'saved',
      studentUid: 's',
      eventId: 'e',
      arrivalStatus: 'present',
      checkedInAt: 1,
      review: true,
    },
  ];
  const buttons = ['', 'present', 'late', 'absent', 'review'].map((status) => {
    const count = {};
    return {
      dataset: { attendanceQuickStatus: status },
      setAttribute: (name, value) => {
        count[name] = value;
      },
      querySelector: () => count,
      count,
    };
  });
  browser.document.querySelector('#attendanceQuickFilters').querySelectorAll = () => buttons;
  controller.updateQuickFilters();
  assert.deepEqual(
    buttons.map((button) => button.count.textContent),
    [2, 1, 0, 1, 1]
  );
  assert.equal(buttons[1].count['aria-pressed'], 'true');
  assert.equal(controller.displayRecords().length, 1);
  assert.equal(controller.applied.status, 'present');
  controller.more = true;
  controller.updateQuickFilters();
  assert.equal(buttons[3].count.textContent, 0);
  assert.match(
    browser.document.querySelector('#attendanceQuickFilterNote').textContent,
    /More records available/
  );
  controller.busy = true;
  controller.updateQuickFilters();
  assert.ok(buttons.every((button) => button.disabled));
});

test('profile saves skip unchanged fields and photos, write real changes once, and retry failed saves for both roles', async () => {
  for (const kind of ['student', 'admin']) {
    const browser = fakeBrowser(),
      writes = [],
      messages = [];
    let syncs = 0,
      fail = false,
      resolve;
    const user = {
      uid: 'profile-user',
      email: 'admin@example.test',
      getIdToken: async () => 'test-token',
    };
    const shared = birthdayOnboardingShared({
      currentUser: user,
      auth: { currentUser: user },
      doc: (_, collection, id) => ({ collection, id }),
      setDoc: async (ref, data) => {
        if (fail) throw Error('offline');
        writes.push({ ref, data });
        if (resolve) await new Promise((done) => resolve(done));
      },
      serverTimestamp: () => 'server',
      showDashboardToast: (...args) => messages.push(args),
    });
    const globals = {
      ...browser,
      fetch: async () => {
        syncs++;
        return { ok: true, json: async () => ({}) };
      },
      AbortSignal: { timeout: () => undefined },
    };
    const name = kind === 'student' ? 'StudentDashboard' : 'AdminDashboard';
    const mod = await isolatedModule('assets/js/' + kind + '/' + name + '.js', shared, globals);
    const { profileFormState } = await import('../../assets/js/core/students/ProfileFormState.js');
    browser.document.querySelector('#profileAccountId').value = 'ID-1';
    const state = {
      document: browser.document,
      studentProfile: { accountId: 'ID-1' },
      can: () => true,
      pendingProfilePhoto: 'photo-a',
      pendingAdminProfilePhoto: 'photo-a',
      closeStudentProfileModal() {},
    };
    state[kind + 'ProfileBaseline'] = profileFormState(browser.document, kind, 'photo-a');
    const method =
      mod[name].prototype[
        kind === 'student' ? 'handleStudentProfileFormSubmit' : 'handleAdminProfileFormSubmit'
      ];
    await method.call(state, { preventDefault() {} });
    assert.equal(writes.length, 0);
    assert.equal(syncs, 0);
    assert.equal(messages.at(-1)[0], 'No changes to save');
    const field = browser.document.querySelector(
      kind === 'student' ? '#profilePhone' : '#adminProfilePhone'
    );
    field.value = ' 09123456789 ';
    await method.call(state, { preventDefault() {} });
    await new Promise((done) => setImmediate(done));
    assert.equal(writes.length, 1);
    assert.equal(writes[0].data.phone, '09123456789');
    assert.equal(syncs, kind === 'student' ? 1 : 0);
    await method.call(state, { preventDefault() {} });
    assert.equal(writes.length, 1);
    state[kind === 'student' ? 'pendingProfilePhoto' : 'pendingAdminProfilePhoto'] = '';
    fail = true;
    await method.call(state, { preventDefault() {} });
    assert.equal(writes.length, 1);
    assert.equal(state.profileSaveBusy, false);
    fail = false;
    await method.call(state, { preventDefault() {} });
    assert.equal(writes.length, 2);
    assert.equal(writes[1].data.photoDataUrl, '');
    field.value = 'another';
    let unblock;
    resolve = (done) => {
      unblock = done;
    };
    const first = method.call(state, { preventDefault() {} });
    await method.call(state, { preventDefault() {} });
    assert.equal(writes.length, 3);
    unblock();
    await first;
    assert.equal(state.profileSaveBusy, false);
  }
});

test('request correction refreshes its context before saving and refuses a changed event without writes', async () => {
  const browser = fakeBrowser();
  const { AttendanceCorrectionController, correctionVersion } = await isolatedModule(
    'assets/js/controllers/attendance/AttendanceCorrectionController.js',
    {},
    browser
  );
  const original = { id: 'e', name: 'Before', date: '2026-11-26' };
  let event = original,
    writes = 0,
    checks = 0;
  const state = {
    record: { correctionRequestId: 'request' },
    review: { arrival: 'present', eventId: 'e', eventVersion: correctionVersion(original) },
    getEvents: () => [event],
    beforeReview: async (record) => {
      assert.equal(record.correctionRequestId, 'request');
      checks++;
      event = { ...original, name: 'Changed elsewhere' };
    },
    save: async () => {
      writes++;
    },
  };
  await AttendanceCorrectionController.prototype.submit.call(state);
  assert.equal(checks, 1);
  assert.equal(writes, 0);
  assert.match(
    browser.document.querySelector('#correctionSubmitError').textContent,
    /schedule changed/
  );
  assert.equal(state.saving, false);
});

test('fast check-in waits for GPS proof and server acknowledgement, then succeeds without a server attendance read', async () => {
  const order = [],
    messages = [],
    publications = [];
  let resolveProof, resolveWrite;
  const { StudentAttendanceController } = await isolatedModule(
    'assets/js/controllers/attendance/StudentAttendanceController.js',
    attendanceMocks({
      getDocFromServer: async (reference) => {
        assert.equal(
          reference.collection,
          'faceRegistrations',
          'No normal-path server attendance read'
        );
        return { exists: () => true, data: () => ({ registered: true }) };
      },
      writeBatch: () => {
        let writes = 0;
        return {
          set: () => writes++,
          commit: () => {
            assert.equal(writes, 2, 'Attendance and receipt share one acknowledgement');
            order.push('write');
            return new Promise((resolve) => {
              resolveWrite = resolve;
            });
          },
        };
      },
      showDashboardToast: (title, message, options) => {
        if (options?.attendanceSuccess) messages.push(title);
      },
    }),
    { document: gridDocument }
  );
  const controller = new StudentAttendanceController({
    getState: () => ({ events: [{ id: 'event', requiresGeofence: true }], attendance: [] }),
    setFaceRegistration() {},
    checkIn: { begin: async () => ({ available: true, arrivalStatus: 'present' }) },
    bridge: { publish: (...args) => publications.push(args) },
  });
  controller.verifiedGeofenceLocation = async () => {
    order.push('gps');
    return { latitude: 14, longitude: 121 };
  };
  controller.securityApi = {
    call: (route) => {
      assert.equal(route, '/v1/student/attendance-location');
      order.push('proof');
      return new Promise((resolve) => {
        resolveProof = resolve;
      });
    },
  };
  const button = { dataset: { attendEvent: 'event' }, disabled: false };
  const pending = controller.handleEventClick({
    target: { closest: (selector) => (selector === '[data-attend-event]' ? button : null) },
  });
  while (!resolveProof) await Promise.resolve();
  assert.equal(order.join(','), 'gps,proof');
  assert.equal(messages.length, 0);
  resolveProof();
  while (!resolveWrite) await Promise.resolve();
  assert.equal(order.join(','), 'gps,proof,write');
  assert.equal(messages.length, 0);
  resolveWrite();
  await pending;
  assert.equal(messages.at(-1), 'Attendance recorded');
  assert.equal(
    publications.length,
    0,
    'Never broadcast fabricated server timestamps when cache is missing'
  );
  assert.equal(button.disabled, true);
  assert.match(button.innerHTML, /Checked in/);
  controller.dispose();
});

test('student attendance subscription hides pending new check-ins and updates cards after server confirmation', async () => {
  const names = fs
    .readFileSync(path.join(root, 'assets/js/dashboard.js'), 'utf8')
    .match(/export\s*\{([^}]+)\}/)[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const shared = Object.fromEntries(names.map((name) => [name, () => '']));
  Object.assign(shared, {
    escapeHtml: String,
    currentUser: { uid: 'student-1' },
    currentUserRole: 'student',
    ROLE_VIEWS: { student: ['dashboard', 'events', 'history'] },
    getEventStatus: () => 'open',
    eventStatusBadge: () => '<span>Open</span>',
  });
  const browser = fakeBrowser();
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    browser
  );
  let next;
  const event = { id: 'event', name: 'Test', date: '2026-12-09' };
  const state = {
    view: 'dashboard',
    events: [event],
    attendance: [],
    document: browser.document,
    currentEventsForStudent: () => [event],
    updateMarkup: (node, html) => {
      node.innerHTML = html;
    },
    renderAttendanceSummary() {},
    renderMyAttendances() {},
    listen: (key, views, reference, receive) => {
      if (key === 'attendance') next = receive;
    },
  };
  state.scheduleEventRender = () => StudentDashboard.prototype.renderEvents.call(state);
  state.receiveAttendance = (snapshot) =>
    StudentDashboard.prototype.receiveAttendance.call(state, snapshot);
  StudentDashboard.prototype.startSubscriptions.call(state);
  const exactTime = new Date('2026-12-09T01:23:45Z');
  const row = (time) => ({
    studentUid: 'student-1',
    eventId: 'event',
    checkedInAt: time,
    attendedAt: time,
    status: 'checked-in',
    arrivalStatus: 'present',
  });
  const emit = (pending, data) =>
    next({
      metadata: { fromCache: pending, hasPendingWrites: pending },
      docs: [{ id: 'student-1_event', metadata: { hasPendingWrites: pending }, data: () => data }],
    });
  emit(true, row(null));
  assert.equal(state.attendance.length, 0, 'A pending creation is not confirmed attendance');
  assert.doesNotMatch(
    browser.document.querySelector('#studentEventTimeline').innerHTML,
    />Attended<\/span>/
  );
  emit(false, row(exactTime));
  assert.equal(state.attendance[0].checkedInAt, exactTime);
  assert.match(
    browser.document.querySelector('#studentEventTimeline').innerHTML,
    />Attended<\/span>/
  );
  emit(true, row(null));
  assert.equal(
    state.attendance[0].checkedInAt,
    exactTime,
    'A competing pending retry preserves the confirmed original'
  );
  emit(true, { ...row(exactTime), status: 'completed', checkedOutAt: exactTime });
  assert.equal(
    state.attendance[0].status,
    'completed',
    'Existing checkout display semantics are unchanged'
  );
  next({ metadata: { fromCache: false, hasPendingWrites: false }, docs: [] });
  assert.equal(
    state.attendance.length,
    0,
    'A denied creation or server removal leaves no phantom record'
  );
});

test('compact My Attendances keeps filtering, summary refresh and exact checkout identity without extra requests', async () => {
  const now = new Date('2026-11-18T16:00:00+08:00');
  class AttendanceDate extends Date {
    static now() {
      return +now;
    }
  }
  let requests = 0,
    summaries = 0,
    synced = 0,
    selected;
  const shared = birthdayOnboardingShared({
    currentUser: { uid: 'student' },
    escapeHtml: String,
    formatEventTime: String,
    timePlusMinutes: () => '15:39',
    attendanceDuration: () => '104 min',
    isCheckoutAvailable: () => true,
    getDocFromServer: async () => {
      requests++;
      throw Error('Unexpected attendance read');
    },
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    { ...fakeBrowser(), Date: AttendanceDate }
  );
  const event = {
    id: 'event',
    date: '2026-11-18',
    timeIn: '13:00',
    checkInCutoff: '14:30',
    timeOut: '15:24',
    checkOutCutoff: '17:30',
    sessionPeriod: 'afternoon',
    name: 'Assembly',
  };
  const active = {
    id: 'student_event',
    studentUid: 'student',
    eventId: 'event',
    eventDate: event.date,
    eventName: 'Assembly',
    status: 'checked-in',
    arrivalStatus: 'present',
    checkedInAt: new Date('2026-11-18T14:00:00+08:00'),
  };
  const other = {
    ...active,
    id: 'student_other',
    eventId: 'other',
    status: 'completed',
    checkedOutAt: new Date('2026-11-18T15:44:00+08:00'),
  };
  const records = [active, other],
    before = JSON.stringify(records),
    nodes = new Map();
  const dashboard = {
    view: 'attendances',
    attendance: records,
    eventsById: new Map([
      ['event', event],
      ['other', { ...event, id: 'other' }],
    ]),
    document: {
      querySelector(selector) {
        if (!nodes.has(selector)) nodes.set(selector, { innerHTML: '', dataset: {} });
        return nodes.get(selector);
      },
    },
    studentSummary: {
      render() {
        summaries++;
      },
    },
    summaryService: { needsReview: () => false },
    attendanceList: {
      select(rows) {
        selected = rows;
        return [active];
      },
    },
    attendanceController: {
      syncLoadingButtons() {
        synced++;
      },
    },
  };
  StudentDashboard.prototype.renderMyAttendances.call(dashboard);
  const html = nodes.get('#studentAttendanceList').innerHTML;
  assert.match(html, /compact-attendance-card/);
  assert.match(html, /data-check-out-attendance="student_event"/);
  assert.doesNotMatch(
    html,
    /data-render-key="student_other"|data-attendance-step="during"|<details|<summary/
  );
  assert.equal(selected.length, 2);
  assert.equal(JSON.stringify(records), before);
  assert.equal(summaries, 1);
  assert.equal(synced, 1);
  assert.equal(requests, 0);
  dashboard.attendanceList.select = () => [];
  StudentDashboard.prototype.renderMyAttendances.call(dashboard);
  assert.doesNotMatch(nodes.get('#studentAttendanceList').innerHTML, /compact-attendance-card/);
  assert.equal(summaries, 2);
  assert.equal(requests, 0);
});

test('student history renders only loaded own records and preserves summary totals without extra requests', async () => {
  let requests = 0;
  const shared = birthdayOnboardingShared({
    escapeHtml: String,
    currentUser: { uid: 'student-1' },
    getDocsFromServer: async () => {
      requests++;
      throw Error('Unexpected history read');
    },
    getDocFromServer: async () => {
      requests++;
      throw Error('Unexpected history read');
    },
  });
  const { StudentDashboard } = await isolatedModule(
    'assets/js/student/StudentDashboard.js',
    shared,
    fakeBrowser()
  );
  const event = {
    id: 'old-event',
    name: 'Old event',
    date: '2020-01-01',
    timeIn: '13:00',
    timeOut: '15:00',
    checkOutCutoff: '15:15',
  };
  const own = {
    id: 'student-1_old-event',
    studentUid: 'student-1',
    eventId: event.id,
    checkedInAt: new Date('2020-01-01T13:05:00+08:00'),
  };
  const foreign = {
    ...own,
    id: 'foreign_old-event',
    studentUid: 'foreign',
    checkedOutAt: new Date('2020-01-01T15:05:00+08:00'),
  };
  const nodes = new Map();
  const dashboard = {
    view: 'history',
    studentProfile: {},
    events: [event],
    attendance: [own, foreign],
    attendanceConfirmed: true,
    dismissedIds: new Set(),
    document: {
      querySelector(selector) {
        if (!nodes.has(selector))
          nodes.set(selector, { textContent: '', innerHTML: '', setAttribute() {} });
        return nodes.get(selector);
      },
    },
    currentEventsForStudent: () => [],
    summaryService: {
      summarize: () => ({
        attendedIds: new Set([event.id]),
        attendedCount: 1,
        absences: [],
        presentDays: 1,
        review: [own],
        unverified: [],
      }),
      eligibility: () => 'eligible',
    },
  };
  StudentDashboard.prototype.renderAttendanceSummary.call(dashboard);
  assert.match(nodes.get('#studentEventHistory').innerHTML, /Missing check-out/);
  assert.doesNotMatch(
    nodes.get('#studentEventHistory').innerHTML,
    /data-history-step="during"|Completed/
  );
  assert.equal(nodes.get('#eventsAttendedCount').textContent, 1);
  assert.equal(nodes.get('#absenceCount').textContent, 0);
  assert.equal(requests, 0);
});
