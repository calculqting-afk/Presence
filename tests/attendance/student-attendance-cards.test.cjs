const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const t = (clock) => new Date(`2026-11-18T${clock}:00+08:00`);
const now = +t('18:00');
const event = {
  id: 'event',
  sessionGroupId: 'day',
  sessionBaseName: 'Mental Health & Suicide Prevention',
  sessionPeriod: 'afternoon',
  date: '2026-11-18',
  location: 'MPCC',
  timeIn: '13:00',
  checkInCutoff: '14:30',
  timeOut: '15:24',
  checkOutCutoff: '17:30',
  openAt: t('13:00'),
  closeAt: t('15:24'),
  checkOutClosesAt: t('17:30'),
};
const record = {
  id: 'student_event',
  studentUid: 'student',
  eventId: 'event',
  eventName: 'Mental Health & Suicide Prevention — Afternoon',
  eventType: 'School Activity',
  eventDate: event.date,
  status: 'completed',
  arrivalStatus: 'present',
  checkedInAt: t('14:00'),
  checkedOutAt: t('15:44'),
};
const options = {
  escapeHtml: (value) =>
    String(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;'),
  formatTime: (clock) =>
    ({
      '13:00': '1:00 PM',
      '14:30': '2:30 PM',
      '15:24': '3:24 PM',
      '17:30': '5:30 PM',
      '15:39': '3:39 PM',
    })[clock] || clock,
  addMinutes: () => '15:39',
  formatDuration: (start, end) => `${Math.round((+end - +start) / 60000)} min`,
};
const load = async () =>
  (await import('../../assets/js/controllers/students/StudentAttendancePresenter.js'))
    .StudentAttendancePresenter;
const describe = (changes = {}) => ({
  record,
  event,
  status: 'Completed',
  color: 'green',
  readyToCheckOut: false,
  ...changes,
});

test('compact My Attendances shows one date/session and recorded times with an always-visible schedule', async () => {
  const Presenter = await load(),
    before = JSON.stringify(record);
  const html = Presenter.render(describe(), options, now);
  assert.match(html, /compact-attendance-card/);
  assert.match(html, /data-attendance-step="in"/);
  assert.match(html, /data-attendance-step="out"/);
  assert.match(html, /Nov 18, 2026/);
  assert.match(html, /2:00 PM/);
  assert.match(html, /3:44 PM/);
  assert.match(html, /Present/);
  for (const text of [
    'Attendance schedule',
    'Check-in',
    'Check-out',
    'Late after',
    'Closes',
    '1:00 PM',
    '2:30 PM',
    '3:24 PM',
    '5:30 PM',
    '104 min',
  ])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /<details|<summary|event-detail-boxes|>Arrival</);
  assert.equal(JSON.stringify(record), before);
});

test('late arrival appears once and missing checkout has no fabricated time or elapsed duration after closure', async () => {
  const Presenter = await load();
  const late = Presenter.render(
    describe({ record: { ...record, arrivalStatus: 'late', checkedInAt: t('14:45') } }),
    options,
    now
  );
  assert.equal((late.match(/Late arrival/g) || []).length, 1);
  assert.match(late, /Completed/);
  const missing = Presenter.render(
    describe({
      record: { ...record, status: 'checked-in', checkedOutAt: undefined },
      status: 'Needs review — missed checkout',
      color: 'orange',
    }),
    options,
    now
  );
  assert.match(missing, /Missing check-out/);
  assert.match(missing, /Not recorded/);
  assert.match(missing, /Not available/);
  assert.doesNotMatch(missing, /In progress|104 min/);
});

test('active sessions retain checkout identity and in-progress duration; partial and absent records do not invent check-in', async () => {
  const Presenter = await load();
  const active = Presenter.render(
    describe({
      record: { ...record, status: 'checked-in', checkedOutAt: undefined },
      status: 'Ready to check out',
      color: 'orange',
      readyToCheckOut: true,
    }),
    options,
    +t('16:00')
  );
  assert.match(active, /data-check-out-attendance="student_event"/);
  assert.match(active, /In progress/);
  const partial = Presenter.render(
    describe({
      record: { ...record, status: 'checkout-only', checkedInAt: undefined },
      status: 'Partial attendance — check-in missed',
    }),
    options,
    now
  );
  assert.match(partial, /Missing check-in/);
  assert.match(partial, /3:44 PM/);
  assert.doesNotMatch(partial, /2:00 PM|Present · On time|In progress/);
  const absent = Presenter.render(
    describe({
      record: { ...record, status: 'absent', checkedInAt: undefined, checkedOutAt: undefined },
      status: 'Absent — admin correction',
    }),
    options,
    now
  );
  assert.match(absent, /Absent/);
  assert.doesNotMatch(
    absent,
    /2:00 PM|3:44 PM|Present · On time|In progress|data-check-out-attendance=/
  );
});

test('During rows and schedule appear only when explicitly enabled, even with an old confirmation', async () => {
  const Presenter = await load();
  const checkpoint = { id: 'cp', enabled: true, opensAt: t('14:50'), closesAt: t('15:00') };
  const saved = { ...record, duringAttendance: { checkpointId: 'cp', confirmedAt: t('14:55') } };
  for (const duringAttendance of [undefined, { ...checkpoint, enabled: false }]) {
    const html = Presenter.render(
      describe({ event: { ...event, duringAttendance }, record: saved }),
      options,
      now
    );
    assert.doesNotMatch(html, /data-attendance-step="during"|During window/);
  }
  const enabled = Presenter.render(
    describe({ event: { ...event, duringAttendance: checkpoint }, record: saved }),
    options,
    now
  );
  assert.match(enabled, /data-attendance-step="during"/);
  assert.match(enabled, /During window/);
  assert.match(enabled, /2:55 PM/);
  const missed = Presenter.render(
    describe({ event: { ...event, duringAttendance: checkpoint } }),
    options,
    now
  );
  assert.match(missed, /Missed/);
  assert.match(missed, /Completed/);
  assert.doesNotMatch(missed, />Absent</);
});

test('invalid timestamps are reviewable and never produce misleading duration or checkout controls', async () => {
  const Presenter = await load();
  for (const checkedOutAt of ['invalid', t('13:00'), new Date('2026-11-19T15:44:00+08:00')]) {
    const html = Presenter.render(
      describe({
        record: { ...record, checkedOutAt },
        status: 'Needs review',
        readyToCheckOut: true,
      }),
      options,
      now
    );
    assert.match(html, /Needs review/);
    assert.match(html, /Not available/);
    assert.doesNotMatch(html, /Invalid Date|NaN|104 min|data-check-out-attendance=/);
  }
});

test('QR and administrator provenance stay visible and all saved text is escaped', async () => {
  const Presenter = await load();
  const html = Presenter.render(
    describe({
      record: {
        ...record,
        id: '<id>',
        qrCheckedInBy: 'admin',
        recordSource: 'admin-corrected',
        correctedBy: '<admin>',
        correctionReason: '<script>reason</script>',
        correctedAt: t('16:00'),
      },
      event: { ...event, sessionBaseName: '<event>', location: '<location>' },
    }),
    options,
    now
  );
  assert.match(html, /Admin QR scan/);
  assert.match(html, /Manual correction/);
  assert.match(html, /&lt;admin&gt;/);
  assert.match(html, /&lt;script&gt;reason&lt;\/script&gt;/);
  assert.match(html, /&lt;event&gt;/);
  assert.match(html, /&lt;location&gt;/);
  assert.doesNotMatch(html, /<script>|<admin>|<event>|<location>/);
});

test('student page loads the compact attendance stylesheet without changing admin styles', () => {
  const html = fs.readFileSync(
    path.resolve(__dirname, '../../pages/student-dashboard.html'),
    'utf8'
  );
  assert.match(html, /href="\.\.\/assets\/css\/student-attendance-cards.css\?v=/);
});

test('unavailable events use saved eventDate for closure and unknown schedules never claim In progress', async () => {
  const Presenter = await load();
  const saved = {
    ...record,
    status: 'checked-in',
    checkedOutAt: undefined,
    timeIn: '13:00',
    timeOut: '15:24',
    checkOutCutoff: '17:30',
  };
  const old = Presenter.render(
    describe({ record: saved, event: saved, status: 'Checked in', color: 'blue' }),
    options,
    now
  );
  assert.match(old, /Missing check-out/);
  assert.doesNotMatch(old, /In progress|>Pending</);
  const unknown = {
    ...saved,
    eventDate: undefined,
    timeIn: undefined,
    timeOut: undefined,
    checkOutCutoff: undefined,
  };
  const html = Presenter.render(
    describe({ record: unknown, event: unknown, status: 'Checked in' }),
    options,
    now
  );
  assert.match(html, /Not available/);
  assert.doesNotMatch(html, /In progress|>Pending</);
});
