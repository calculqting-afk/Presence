const test = require('node:test');
const assert = require('node:assert/strict');
const time = (clock) => new Date(`2026-12-12T${clock}:00+08:00`);
const now = +time('16:00');
const event = {
  id: 'event',
  name: 'Assembly',
  date: '2026-12-12',
  openAt: time('13:00'),
  closeAt: time('15:24'),
  checkOutClosesAt: time('15:45'),
};
const checkedIn = {
  id: 'student_event',
  studentUid: 'student',
  eventId: 'event',
  status: 'checked-in',
  arrivalStatus: 'present',
  checkedInAt: time('13:05'),
};
const completed = { ...checkedIn, status: 'completed', checkedOutAt: time('15:30') };
const checkpoint = {
  id: 'checkpoint',
  enabled: true,
  opensAt: time('14:00'),
  closesAt: time('14:20'),
};
const load = async () =>
  (await import('../../assets/js/controllers/students/StudentHistoryStatusPolicy.js'))
    .StudentHistoryStatusPolicy;

test('history indexes only the signed-in student and prefers the canonical attendance document', async () => {
  const Policy = await load();
  const records = [
    completed,
    { ...checkedIn, id: 'legacy' },
    { ...completed, studentUid: 'other', id: 'other_event' },
  ];
  assert.equal(Policy.index(records, 'student').get('event'), completed);
  assert.equal(Policy.index(records, '').size, 0);
});

test('history identifies missed checkout without changing the saved check-in or calling it absent', async () => {
  const Policy = await load(),
    before = JSON.stringify(checkedIn);
  const result = Policy.describe({ event, status: 'Needs review', attendance: checkedIn }, now);
  assert.equal(result.label, 'Missing check-out');
  assert.equal(result.steps.length, 2);
  assert.equal(result.steps[0].status, 'Recorded');
  assert.equal(result.steps[1].status, 'Missing');
  assert.equal(JSON.stringify(checkedIn), before);
  assert.equal(
    Policy.describe({ event, status: 'Attended', attendance: checkedIn }, +time('15:30')).label,
    'Awaiting check-out'
  );
});

test('checkout-only history identifies missing check-in and explains partial attendance', async () => {
  const Policy = await load();
  const result = Policy.describe(
    {
      event,
      status: 'Attended',
      attendance: {
        ...completed,
        checkedInAt: undefined,
        status: 'checkout-only',
        arrivalStatus: 'absent',
      },
    },
    now
  );
  assert.equal(result.label, 'Missing check-in');
  assert.equal(result.steps[0].status, 'Missing');
  assert.equal(result.steps[1].status, 'Recorded');
  assert.match(result.reason, /partial attendance/i);
});

test('During is completely hidden unless the event enables it, including old saved confirmations', async () => {
  const Policy = await load();
  for (const duringAttendance of [undefined, { ...checkpoint, enabled: false }]) {
    const result = Policy.describe(
      {
        event: { ...event, duringAttendance },
        status: 'Attended',
        attendance: {
          ...completed,
          duringAttendance: { checkpointId: 'checkpoint', confirmedAt: time('14:10') },
        },
      },
      now
    );
    assert.deepEqual(
      result.steps.map((step) => step.key),
      ['in', 'out']
    );
  }
});

test('missed During is supplementary and does not turn completed check-in/out into absence', async () => {
  const Policy = await load();
  const result = Policy.describe(
    {
      event: { ...event, duringAttendance: checkpoint },
      status: 'Attended',
      attendance: completed,
    },
    now
  );
  assert.equal(result.label, 'Attended');
  assert.deepEqual(
    result.steps.map((step) => step.status),
    ['Recorded', 'Missed', 'Recorded']
  );
  const confirmed = Policy.describe(
    {
      event: { ...event, duringAttendance: checkpoint },
      status: 'Attended',
      attendance: {
        ...completed,
        duringAttendance: { checkpointId: 'checkpoint', confirmedAt: time('14:10') },
      },
    },
    now
  );
  assert.equal(confirmed.label, 'Completed');
  assert.equal(confirmed.steps[1].status, 'Confirmed');
});

test('known absence has no attendance recorded; uncertain historical coverage never invents absence', async () => {
  const Policy = await load();
  const absent = Policy.describe(
    {
      event: { ...event, duringAttendance: checkpoint },
      status: 'Absent',
      coverageConfirmed: true,
    },
    now
  );
  assert.equal(absent.label, 'Absent');
  assert.deepEqual(
    absent.steps.map((step) => step.status),
    ['Not recorded', 'Not applicable', 'Not recorded']
  );
  const unknown = Policy.describe(
    {
      event: { ...event, duringAttendance: checkpoint },
      status: 'Eligibility unverified',
      coverageConfirmed: false,
    },
    now
  );
  assert.equal(unknown.label, 'Eligibility unverified');
  assert.ok(unknown.steps.every((step) => step.status === 'Unverified'));
});

test('invalid or mismatched timestamps identify the affected step rather than claiming it is missing', async () => {
  const Policy = await load();
  const malformed = Policy.describe(
    { event, status: 'Needs review', attendance: { ...completed, checkedOutAt: 'invalid' } },
    now
  );
  assert.match(malformed.label, /Needs review/);
  assert.equal(malformed.steps[1].status, 'Needs review');
  const reversed = Policy.describe(
    { event, status: 'Needs review', attendance: { ...completed, checkedOutAt: time('13:00') } },
    now
  );
  assert.match(reversed.reason, /before|order|duration/i);
  const wrongDate = Policy.describe(
    {
      event,
      status: 'Needs review',
      attendance: { ...completed, checkedOutAt: new Date('2026-12-13T15:30:00+08:00') },
    },
    now
  );
  assert.equal(wrongDate.steps[1].status, 'Needs review');
  assert.match(wrongDate.reason, /date/i);
});

test('During with no applicable check-in is not missed, and mismatched checkpoint confirmations need review', async () => {
  const Policy = await load();
  const ev = { ...event, duringAttendance: checkpoint };
  const absentIn = Policy.describe(
    {
      event: ev,
      status: 'Attended',
      attendance: { ...completed, checkedInAt: undefined, status: 'checkout-only' },
    },
    now
  );
  assert.equal(absentIn.steps[1].status, 'Not applicable');
  const mismatch = Policy.describe(
    {
      event: ev,
      status: 'Attended',
      attendance: {
        ...completed,
        duringAttendance: { checkpointId: 'other', confirmedAt: time('14:10') },
      },
    },
    now
  );
  assert.equal(mismatch.steps[1].status, 'Needs review');
  assert.notEqual(mismatch.label, 'Absent');
});
