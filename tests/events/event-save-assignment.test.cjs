const test = require('node:test');
const assert = require('node:assert/strict');

function savedEvent() {
  return {
    rosterId: 'event',
    rosterPrivacy: true,
    rosterVersion: 3,
    rosterCapturedAt: new Date(100),
    checkOutClosesAt: new Date(2000),
    audience: 'Section 2A',
    audienceSections: ['2A'],
    sectionAssignedAt: { '2A': new Date(100) },
    audienceGroups: { 'BS Info Tech': ['2A'] },
    audienceGroupAssignedAt: { 'BS Info Tech': { '2A': new Date(100) } },
    attendanceRoster: { original: '2A' },
    rosterCourses: { original: 'BS Info Tech' },
  };
}

test('schedule saves preserve captured participants, course snapshots, assignment times and roster revision', async () => {
  const { EventAudiencePolicy: Policy } =
    await import('../../assets/js/controllers/events/EventAudiencePolicy.js');
  const before = savedEvent();
  const fields = Policy.assignmentForSave(
    [{ uid: 'new', section: '2A', course: 'BS Info Tech' }],
    ['2A'],
    before,
    {
      now: new Date(1000),
      groups: { 'BS Info Tech': ['2A'] },
      timestamp: () => assert.fail('unchanged groups must not get a new timestamp'),
    }
  );
  assert.equal(fields.attendanceRoster, before.attendanceRoster);
  assert.equal(fields.rosterCourses, before.rosterCourses);
  assert.equal(fields.sectionAssignedAt, before.sectionAssignedAt);
  assert.equal(fields.audienceGroupAssignedAt, before.audienceGroupAssignedAt);
  assert.equal(fields.rosterCapturedAt, before.rosterCapturedAt);
  assert.equal(fields.rosterVersion, 3);
  assert.equal(
    Policy.canAttend({ uid: 'original', section: '2B', course: 'BSA' }, { ...before, ...fields }),
    true
  );
  assert.equal(Object.hasOwn(fields.attendanceRoster, 'new'), false);
});

test('actual group changes still rebuild the private assignment and advance the revision', async () => {
  const { EventAudiencePolicy: Policy } =
    await import('../../assets/js/controllers/events/EventAudiencePolicy.js');
  const before = savedEvent();
  const fields = Policy.assignmentForSave(
    [{ uid: 'new', section: '2B', course: 'BSA' }],
    ['2B'],
    before,
    {
      now: new Date(1000),
      groups: { BSA: ['2B'] },
      timestamp: () => new Date(1000),
    }
  );
  assert.deepEqual(fields.attendanceRoster, { new: '2B' });
  assert.equal(fields.rosterVersion, 4);
  assert.deepEqual(fields.audienceGroups, { BSA: ['2B'] });
});

test('an unavailable captured roster fails closed rather than replacing members from current profiles', async () => {
  const { EventAudiencePolicy: Policy } =
    await import('../../assets/js/controllers/events/EventAudiencePolicy.js');
  const before = savedEvent();
  delete before.attendanceRoster;
  assert.throws(
    () =>
      Policy.assignmentForSave([], ['2A'], before, {
        groups: { 'BS Info Tech': ['2A'] },
        timestamp: () => new Date(1000),
      }),
    /participants|roster/i
  );
});

test('staging a preserved private assignment writes only the public event and never exposes its maps', async () => {
  const { stagePrivateEventRoster } =
    await import('../../assets/js/controllers/events/EventRosterRepository.js');
  const before = savedEvent(),
    writes = [];
  stagePrivateEventRoster(
    { set: (...args) => writes.push(args) },
    { id: 'event' },
    { ...before, name: 'Updated' },
    {
      previous: before,
      options: { merge: true },
      rosterReference: () => assert.fail('unchanged private roster must not be rewritten'),
      deleteField: () => 'DELETE',
    }
  );
  assert.equal(writes.length, 1);
  assert.equal(writes[0][1].rosterVersion, 3);
  assert.equal(writes[0][1].attendanceRoster, 'DELETE');
  assert.equal(Object.hasOwn(writes[0][1], 'rosterCourses'), false);
});
