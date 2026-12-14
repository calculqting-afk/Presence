const test = require('node:test');
const assert = require('node:assert/strict');
const escapeHtml = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const options = {
  escapeHtml,
  formatDate: (date) => date,
  formatWindow: (event) => `${event.timeIn} – ${event.timeOut}`,
};

test('history shows each session schedule separately from saved attendance', async () => {
  const { StudentHistoryPresenter: Presenter } =
    await import('../../assets/js/controllers/students/StudentHistoryPresenter.js');
  const html = Presenter.render(
    [
      { event: { ...morning, checkInCutoff: '08:00', checkOutCutoff: '11:30' }, status: 'Absent' },
      {
        event: { ...afternoon, checkInCutoff: '14:30', checkOutCutoff: '17:45' },
        status: 'Absent',
      },
    ],
    options
  );
  const sessions = html.split('<section class="history-session">').slice(1);
  assert.equal(sessions.length, 2);
  for (const [index, times] of [
    ['7:00 AM', '8:00 AM', '11:00 AM', '11:30 AM'],
    ['1:00 PM', '2:30 PM', '5:00 PM', '5:45 PM'],
  ].entries()) {
    assert.match(sessions[index], /Attendance schedule/);
    assert.match(sessions[index], /Philippine time/);
    assert.match(sessions[index], /<th scope="row">Check-in<\/th>/);
    assert.match(sessions[index], /<th scope="row">Check-out<\/th>/);
    assert.match(sessions[index], /Late after/);
    for (const time of times) assert.ok(sessions[index].includes(time), time);
    assert.match(sessions[index], /Not recorded/);
  }
  assert.doesNotMatch(html, /<span>Time<\/span>|<details|<summary/);
});

test('history schedule shows During only when explicitly enabled', async () => {
  const { StudentHistoryPresenter: Presenter } =
    await import('../../assets/js/controllers/students/StudentHistoryPresenter.js');
  const checkpoint = {
    opensAt: new Date('2026-10-23T08:00:00+08:00'),
    closesAt: new Date('2026-10-23T08:10:00+08:00'),
  };
  for (const enabled of [true, false, undefined]) {
    const html = Presenter.render(
      [{ event: { ...morning, duringAttendance: { ...checkpoint, enabled } }, status: 'Absent' }],
      options
    );
    if (enabled === true) {
      assert.match(html, /During window/);
      assert.match(html, /8:00 AM.*8:10 AM/);
    } else assert.doesNotMatch(html, /During window|data-history-step="during"/);
  }
});

test('history schedule handles legacy defaults, timestamp-only schedules and unknown times', async () => {
  const { StudentHistoryPresenter: Presenter } =
    await import('../../assets/js/controllers/students/StudentHistoryPresenter.js');
  const render = (event) => Presenter.render([{ event, status: 'Absent' }], options);
  assert.match(render({ ...morning, date: '' }), /11:15 AM/);
  const stamp = (clock) => new Date(`2026-10-23T${clock}:00+08:00`);
  const html = render({
    ...afternoon,
    timeIn: '',
    timeOut: '',
    openAt: stamp('13:00'),
    checkInClosesAt: { toMillis: () => +stamp('14:30') },
    closeAt: { seconds: +stamp('17:00') / 1000 },
    checkOutClosesAt: stamp('17:45'),
  });
  for (const time of ['1:00 PM', '2:30 PM', '5:00 PM', '5:45 PM'])
    assert.ok(html.includes(time), time);
  const unknown = render({ id: 'unknown', timeIn: '<script>', timeOut: '99:99' });
  assert.match(unknown, /Not set/);
  assert.doesNotMatch(unknown, /Invalid Date|NaN|<script>/);
});

test('explicit legacy late cutoff timestamps take precedence over checkout opening clocks', async () => {
  const { StudentHistoryPresenter: Presenter } =
    await import('../../assets/js/controllers/students/StudentHistoryPresenter.js');
  for (const field of ['checkInClosesAt', 'lateAfterAt']) {
    const html = Presenter.render(
      [{ event: { ...morning, [field]: new Date('2026-10-23T08:00:00+08:00') }, status: 'Absent' }],
      options
    );
    assert.match(html, /<td><strong>8:00 AM<\/strong><span>Late after<\/span><\/td>/);
    assert.match(html, /<th scope="row">Check-out<\/th><td>11:00 AM<\/td>/);
  }
});
const morning = {
  id: 'day',
  sessionGroupId: 'day',
  sessionBaseName: 'Intramurals',
  name: 'Intramurals — Morning',
  date: '2026-10-23',
  type: 'Activity',
  description: 'School activities',
  sessionPeriod: 'morning',
  timeIn: '07:00',
  timeOut: '11:00',
  location: 'Stage',
  audience: 'Selected sections',
  audienceSections: ['2A', '2B'],
};
const afternoon = {
  ...morning,
  id: 'day_afternoon',
  name: 'Intramurals — Afternoon',
  sessionPeriod: 'afternoon',
  timeIn: '13:00',
  timeOut: '17:00',
};

test('student history combines linked sessions into one card and keeps exact dismissal IDs', async () => {
  const { StudentHistoryPresenter: Presenter } =
    await import('../../assets/js/controllers/students/StudentHistoryPresenter.js');
  const rows = [
      { event: afternoon, status: 'Absent' },
      { event: morning, status: 'Absent' },
    ],
    before = JSON.stringify(rows);
  const html = Presenter.render(rows, options);
  assert.equal((html.match(/<article /g) || []).length, 1);
  assert.equal((html.match(/<h3>/g) || []).length, 1);
  assert.equal((html.match(/<span>Date<\/span>/g) || []).length, 1);
  assert.ok(html.indexOf('>Morning<') < html.indexOf('>Afternoon<'));
  assert.match(html, /data-dismiss-history="day"/);
  assert.match(html, /data-dismiss-history="day_afternoon"/);
  assert.match(html, /Sections 2A, 2B/);
  assert.doesNotMatch(html, /Selected sections/);
  assert.equal(JSON.stringify(rows), before);
});
test('different session outcomes remain separate and do not falsely mark the full event attended', async () => {
  const { StudentHistoryPresenter: Presenter } =
    await import('../../assets/js/controllers/students/StudentHistoryPresenter.js');
  const html = Presenter.render(
    [
      { event: morning, status: 'Attended' },
      { event: afternoon, status: 'Needs review' },
    ],
    options
  );
  assert.match(html, /Mixed attendance/);
  assert.match(html, /Needs review/);
  assert.match(html, />Attended</);
  const unverified = Presenter.render(
    [
      { event: morning, status: 'Eligibility unverified' },
      { event: afternoon, status: 'Absent' },
    ],
    options
  );
  assert.match(unverified, /Eligibility unverified/);
  assert.match(unverified, />Absent</);
});
test('single or already-filtered sessions remain compact and hidden sessions are not brought back', async () => {
  const { StudentHistoryPresenter: Presenter } =
    await import('../../assets/js/controllers/students/StudentHistoryPresenter.js');
  const html = Presenter.render([{ event: afternoon, status: 'Attended' }], options);
  assert.equal((html.match(/<article /g) || []).length, 1);
  assert.doesNotMatch(html, />Morning<|data-dismiss-history="day"/);
  assert.match(html, /data-dismiss-history="day_afternoon"/);
  assert.equal((html.match(/>Attended<|>Completed</g) || []).length, 1);
  assert.match(html, /class="history-event-date"/);
  assert.doesNotMatch(html, /class="event-detail-boxes"/);
});
test('unrelated events and different dates never merge and newest dates come first', async () => {
  const { StudentHistoryPresenter: Presenter } =
    await import('../../assets/js/controllers/students/StudentHistoryPresenter.js');
  const html = Presenter.render(
    [
      { event: morning, status: 'Absent' },
      { event: { ...afternoon, date: '2026-10-24' }, status: 'Absent' },
      { event: { ...morning, id: 'other', sessionGroupId: undefined }, status: 'Attended' },
    ],
    options
  );
  assert.equal((html.match(/<article /g) || []).length, 3);
  assert.ok(html.indexOf('2026-10-24') < html.indexOf('2026-10-23'));
});
test('history empty state and all saved content are safely rendered', async () => {
  const { StudentHistoryPresenter: Presenter } =
    await import('../../assets/js/controllers/students/StudentHistoryPresenter.js');
  assert.match(Presenter.render([], options), /No finished event history/);
  const html = Presenter.render(
    [
      {
        event: {
          ...morning,
          id: 'id" onclick="evil',
          sessionBaseName: '<img>',
          description: '<script>',
          location: '<b>',
          audienceSections: ['<u>'],
        },
        status: 'Absent',
      },
    ],
    options
  );
  assert.match(html, /&lt;img&gt;/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /Sections &lt;u&gt;/);
  assert.match(html, /id&quot; onclick=&quot;evil/);
  assert.doesNotMatch(html, /<script>|<img>|<u>|<b>/);
});

test('rendered history shows saved times and explicit missing actions; During follows each session setting', async () => {
  const { StudentHistoryPresenter } =
    await import('../../assets/js/controllers/students/StudentHistoryPresenter.js');
  const stamp = (clock) => new Date(`2026-10-23T${clock}:00+08:00`);
  const attendance = {
    studentUid: 'student',
    eventId: morning.id,
    checkedInAt: stamp('07:05'),
    arrivalStatus: 'late',
  };
  const rows = [
    { event: morning, status: 'Needs review', attendance },
    { event: afternoon, status: 'Absent', coverageConfirmed: true },
  ];
  const html = StudentHistoryPresenter.render(rows, { ...options, now: +stamp('19:00') });
  assert.match(html, /Missing check-out/);
  assert.match(html, /7:05/);
  assert.match(html, /Late arrival/);
  assert.equal((html.match(/data-history-step="in"/g) || []).length, 2);
  assert.equal((html.match(/data-history-step="out"/g) || []).length, 2);
  assert.doesNotMatch(html, /data-history-step="during"|undefined|Invalid Date/);
  const enabled = {
    ...morning,
    openAt: stamp('07:00'),
    closeAt: stamp('11:00'),
    duringAttendance: {
      id: 'checkpoint',
      enabled: true,
      opensAt: stamp('08:00'),
      closesAt: stamp('09:00'),
    },
  };
  const withDuring = StudentHistoryPresenter.render([{ ...rows[0], event: enabled }], {
    ...options,
    now: +stamp('19:00'),
  });
  assert.match(withDuring, /data-history-step="during"/);
  assert.match(withDuring, />Missed</);
  const disabled = StudentHistoryPresenter.render(
    [
      {
        ...rows[0],
        event: { ...enabled, duringAttendance: { ...enabled.duringAttendance, enabled: false } },
        attendance: {
          ...attendance,
          duringAttendance: { confirmedAt: stamp('08:05'), checkpointId: 'checkpoint' },
        },
      },
    ],
    { ...options, now: +stamp('19:00') }
  );
  assert.doesNotMatch(disabled, /data-history-step="during"/);
});
