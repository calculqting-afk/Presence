const test = require('node:test');
const assert = require('node:assert/strict');

async function fixture(overrides = {}) {
  const { PushAttendanceNotifications } =
    await import('../../assets/js/controllers/notifications/PushAttendanceNotifications.js');
  const notices = [],
    toasts = [];
  let uid = 'student';
  const controller = new PushAttendanceNotifications({
    getUser: () => ({ uid }),
    getStudent: () => ({ active: true }),
    notify: (...args) => toasts.push(args),
    onOpen() {},
    native: {
      isNative: true,
      attendanceConfirmation: { show: async (value) => notices.push(value) },
    },
    ...overrides,
  });
  const message = {
    title: 'Attendance confirmed',
    body: 'Your check-in was recorded. Status: Present.',
    data: {
      presenceAttendance: 'true',
      kind: 'checkin-confirmed',
      recipientUid: 'student',
      eventId: 'event',
      key: 'student_event_in',
      expiresAt: String(Date.now() + 60000),
    },
  };
  return {
    controller,
    notices,
    toasts,
    message,
    switchUser: (value) => {
      uid = value;
    },
  };
}

test('one confirmed check-in produces both the in-app popup and one Android display request without a network request', async () => {
  const f = await fixture({
    fetcher: () => assert.fail('Notification display must not access the network'),
  });
  f.controller.received(f.message);
  f.controller.received(f.message);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.toasts.length, 1);
  assert.equal(f.notices.length, 1);
  assert.deepEqual(f.notices[0], {
    title: f.message.title,
    body: f.message.body,
    ...f.message.data,
  });
});

test('reminders, expired messages, another account and stopped sessions never create a check-in Android alert', async () => {
  const f = await fixture();
  f.controller.received({ ...f.message, data: { ...f.message.data, kind: 'checkin-open' } });
  f.controller.received({
    ...f.message,
    data: { ...f.message.data, key: 'expired', expiresAt: '1' },
  });
  f.switchUser('other');
  f.controller.received(f.message);
  f.switchUser('student');
  f.controller.stopped = true;
  f.controller.received(f.message);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.notices.length, 0);
  assert.equal(f.toasts.length, 1, 'The existing reminder popup still works');
});

test('blocked native display and older clients retain the in-app confirmation', async () => {
  for (const native of [
    { isNative: true },
    { isNative: false },
    {
      isNative: true,
      attendanceConfirmation: {
        show: async () => {
          throw Error('Notifications blocked');
        },
      },
    },
  ]) {
    const f = await fixture({ native });
    f.controller.received(f.message);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.toasts.length, 1);
  }
});

test('a queued Android display is suppressed if the student signs out or changes accounts', async () => {
  for (const change of [
    (f) => f.switchUser('other'),
    (f) => {
      f.controller.stopped = true;
    },
  ]) {
    const f = await fixture();
    f.controller.received(f.message);
    change(f);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.notices.length, 0);
  }
});

test('Android uses the same displayed title and body even if data contains conflicting text', async () => {
  const f = await fixture();
  f.controller.received({
    ...f.message,
    data: { ...f.message.data, title: 'Ignored', body: 'Ignored' },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.notices[0].title, f.message.title);
  assert.equal(f.notices[0].body, f.message.body);
});

test('check-in, check-out and During each show one toast and Android notification, with repeated deliveries suppressed', async () => {
  const f = await fixture();
  for (const [kind, suffix, extra] of [
    ['checkin-confirmed', 'in', {}],
    ['checkout-confirmed', 'out', {}],
    ['during-confirmed', 'during_checkpoint', { checkpointId: 'checkpoint' }],
  ]) {
    const message = {
      ...f.message,
      data: { ...f.message.data, kind, key: 'student_event_' + suffix, ...extra },
    };
    f.controller.received(message);
    f.controller.received(message);
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.toasts.length, 3);
  assert.equal(f.notices.length, 3);
});
