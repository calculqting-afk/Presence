const test = require('node:test');
const assert = require('node:assert/strict');
const stamp = (ms) => ({ toDate: () => new Date(ms) });
const students = [
  { uid: 'a', section: '2A', active: true, createdAt: stamp(10) },
  { uid: 'b', section: '2B', active: true, createdAt: stamp(10) },
  { uid: 'c', section: '1A', active: true, createdAt: stamp(10) },
  { uid: 'inactive', section: '2B', active: false },
];
const original = {
  id: 'event',
  name: 'Assembly',
  date: '2026-10-20',
  audience: 'Section 2A',
  openAt: stamp(500),
  checkOutClosesAt: stamp(2000),
  attendanceRoster: { a: '2A' },
  rosterCapturedAt: stamp(100),
};
async function policy() {
  return (await import('../../assets/js/controllers/events/EventAudiencePolicy.js'))
    .EventAudiencePolicy;
}
test('multiple selected sections authorize assigned students but not view-only students', async () => {
  const Policy = await policy();
  const fields = Policy.assignment(students, ['2B', '2A'], original, {
    now: new Date(1000),
    timestamp: () => stamp(1000),
  });
  assert.deepEqual(fields.audienceSections, ['2A', '2B']);
  assert.equal(fields.audience, 'Selected sections');
  assert.deepEqual(fields.attendanceRoster, { a: '2A', b: '2B' });
  const event = { ...original, ...fields };
  assert.equal(Policy.canAttend(students[0], event), true);
  assert.equal(Policy.canAttend(students[1], event), true);
  assert.equal(Policy.canAttend(students[2], event), false);
  assert.equal(Policy.label(event), 'Sections 2A, 2B');
  assert.equal(fields.rosterVersion, 1);
  assert.deepEqual(original.attendanceRoster, { a: '2A' });
});
test('repairing a legacy All-students label with a 2A-only roster marks 2B as newly assigned', async () => {
  const Policy = await policy(),
    previous = { ...original, audience: 'All students' };
  const fields = Policy.assignment(students, [...Policy.sections], previous, {
      now: new Date(1000),
      timestamp: () => stamp(1000),
    }),
    event = { ...previous, ...fields };
  assert.deepEqual(fields.audienceSections, []);
  assert.equal(fields.audience, 'All students');
  assert.equal(Policy.canAttend(students[1], event), true);
  assert.equal(Policy.addedAfterOpening(students[0], event), false);
  assert.equal(Policy.addedAfterOpening(students[1], event), true);
});
test('retained sections keep their original assignment time; removed/readded sections get a new one', async () => {
  const Policy = await policy();
  const multi = {
    ...original,
    ...Policy.assignment(students, ['2A', '2B'], original, {
      now: new Date(1000),
      timestamp: () => stamp(1000),
    }),
  };
  const retained = {
    ...multi,
    ...Policy.assignment(students, ['2A', '2B'], multi, {
      now: new Date(1200),
      timestamp: () => stamp(1200),
    }),
  };
  assert.equal(+Policy.date(retained.sectionAssignedAt['2B']), 1000);
  const removed = {
    ...retained,
    ...Policy.assignment(students, ['2A'], retained, {
      now: new Date(1300),
      timestamp: () => stamp(1300),
    }),
  };
  assert.equal(Policy.canAttend(students[1], removed), false);
  const readded = {
    ...removed,
    ...Policy.assignment(students, ['2A', '2B'], removed, {
      now: new Date(1400),
      timestamp: () => stamp(1400),
    }),
  };
  assert.equal(+Policy.date(readded.sectionAssignedAt['2B']), 1400);
  assert.equal(readded.rosterVersion, 4);
});
test('empty/invalid groups and closed-event changes are rejected', async () => {
  const Policy = await policy(),
    options = { now: new Date(1000), timestamp: () => stamp(1000) };
  assert.throws(() => Policy.assignment(students, [], original, options), /at least one/);
  assert.throws(() => Policy.assignment(students, ['9Z'], original, options), /valid section/);
  assert.throws(
    () =>
      Policy.assignment(students, ['2A'], { ...original, checkOutClosesAt: stamp(999) }, options),
    /Closed/
  );
  const created = Policy.assignment(students, ['2A'], null, options);
  assert.equal(created.rosterVersion, 1);
});
test('late-added groups are unverified rather than absences in summaries and projections; real attendance survives removal', async () => {
  const Policy = await policy();
  const event = {
    ...original,
    ...Policy.assignment(students, ['2A', '2B'], original, {
      now: new Date(1000),
      timestamp: () => stamp(1000),
    }),
  };
  const { AttendanceSummaryService } =
    await import('../../assets/js/controllers/reports/AttendanceSummaryService.js');
  const { AttendanceRecordProjectionService } =
    await import('../../assets/js/controllers/reports/AttendanceRecordProjectionService.js');
  const summary = new AttendanceSummaryService({
    closeDate: () => new Date(1500),
    checkoutCloseDate: () => new Date(2000),
    now: () => new Date(3000),
  });
  assert.equal(summary.eligibility(students[0], event), 'eligible');
  assert.equal(summary.eligibility(students[1], event), 'provisional');
  assert.equal(summary.eligibility(students[2], event), 'excluded');
  const result = summary.summarize(students[1], [event], []);
  assert.equal(result.absences.length, 0);
  assert.equal(result.unverified.length, 1);
  const projection = new AttendanceRecordProjectionService({
    getEvents: () => [event],
    getStudents: () => students,
    checkoutCloseDate: () => new Date(2000),
    now: () => new Date(3000),
  });
  assert.deepEqual(
    projection.project([], { status: 'absent' }).map((row) => row.studentUid),
    ['a']
  );
  assert.deepEqual(
    projection.project([], { status: 'review' }).map((row) => row.studentUid),
    ['b']
  );
  const actual = { studentUid: 'b', eventId: 'event', checkedInAt: stamp(1100) };
  assert.equal(projection.project([actual]).filter((row) => row.studentUid === 'b').length, 1);
});
test('report and analytics policy mark late additions for review while excluding unassigned sections', async () => {
  const Policy = await policy();
  const event = {
    ...original,
    ...Policy.assignment(students, ['2A', '2B'], original, {
      now: new Date(1000),
      timestamp: () => stamp(1000),
    }),
  };
  const { AttendanceSummaryService } =
    await import('../../assets/js/controllers/reports/AttendanceSummaryService.js');
  const { AttendanceReportService } =
    await import('../../assets/js/controllers/reports/AttendanceReportService.js');
  const summary = new AttendanceSummaryService({
    closeDate: () => new Date(1500),
    checkoutCloseDate: () => new Date(2000),
    now: () => new Date(3000),
  });
  const report = new AttendanceReportService({
    summary,
    checkoutCloseDate: () => new Date(2000),
    now: () => new Date(3000),
  }).snapshot({ event, students, records: [], verifiedAt: new Date(3000) });
  assert.equal(report.rows.length, 2);
  assert.equal(report.totals.absent, 1);
  assert.equal(report.totals.review, 1);
  assert.equal(report.event.audience, 'Sections 2A, 2B');
  const { AttendanceAnalyticsController } =
    await import('../../assets/js/controllers/reports/AttendanceAnalyticsController.js');
  const analytics = new AttendanceAnalyticsController({
    getEvents: () => [event],
    getStudents: () => students,
    closeDate: () => new Date(2000),
    now: () => new Date(3000),
  });
  const rows = analytics.rows(event.date);
  assert.equal(rows.length, 2);
  assert.equal(rows.filter((row) => row.absent).length, 1);
  assert.equal(rows.filter((row) => row.review).length, 1);
});
test('multi-section surveys share the attendance eligibility policy', async () => {
  const Policy = await policy(),
    { SurveyPolicy } = await import('../../assets/js/controllers/surveys/SurveyPolicy.js');
  const event = {
    ...original,
    ...Policy.assignment(students, ['2A', '2B'], original, {
      now: new Date(1000),
      timestamp: () => stamp(1000),
    }),
  };
  const survey = new SurveyPolicy();
  assert.equal(survey.eligible(students[1], event), true);
  assert.equal(survey.eligible(students[2], event), false);
});
test('course editor preserves legacy audiences until confirmation and supports course-specific section shortcuts', async () => {
  const { EventAudienceController } =
    await import('../../assets/js/controllers/events/EventAudienceController.js');
  const Policy = await policy();
  const nodes = {
    '#eventAudience': { value: 'All students' },
    '#eventSectionChoices': { hidden: false },
    '[data-event-all-courses]': { checked: false },
    '[data-event-audience-summary]': {},
  };
  const courseBoxes = Policy.courses.map((value) => ({ value, checked: false }));
  const boxes = Policy.courses.flatMap((course) =>
    Policy.sections.map((value) => ({
      value,
      checked: false,
      dataset: { eventCourseSection: course },
    }))
  );
  const allSections = Policy.courses.map((course) => ({
    checked: false,
    dataset: { eventAllSections: course },
  }));
  const summaries = Policy.courses.map((course) => ({ dataset: { eventCourseSummary: course } }));
  const bodies = Policy.courses.map((course) => ({
    hidden: true,
    dataset: { eventCourseBody: course },
  }));
  const toggles = Policy.courses.map((course) => ({
    dataset: { eventToggleSections: course },
    setAttribute(name, value) {
      this[name] = value;
    },
  }));
  const lists = {
    '[data-event-course]': courseBoxes,
    '[data-event-section]': boxes,
    '[data-event-all-sections]': allSections,
    '[data-event-course-summary]': summaries,
    '[data-event-course-body]': bodies,
    '[data-event-toggle-sections]': toggles,
  };
  const editor = new EventAudienceController({
    document: { querySelector: (id) => nodes[id], querySelectorAll: (id) => lists[id] || [] },
    scope: {
      listen: (node, type, callback) => {
        if (node) node[type] = callback;
      },
    },
  });
  editor.set({ audience: 'Section 2A' });
  assert.equal(editor.readGroups(), undefined);
  assert.deepEqual(editor.read(), ['2A']);
  assert.equal(nodes['[data-event-audience-summary]'].textContent, 'Sections 2A');
  assert.equal(bodies[0].hidden, false);
  toggles[1].click();
  assert.equal(bodies[1].hidden, false);
  assert.equal(toggles[1]['aria-expanded'], 'true');
  assert.equal(editor.confirmed, false, 'Expanding a course must not confirm a legacy assignment');
  assert.equal(editor.readGroups(), undefined);
  assert.deepEqual(editor.read(), ['2A']);
  for (const box of courseBoxes) {
    box.checked = box.value === 'BS Info Tech';
  }
  courseBoxes[0].change();
  assert.deepEqual(editor.readGroups(), { 'BS Info Tech': ['2A'] });
  toggles[0].click();
  assert.equal(bodies[0].hidden, true);
  assert.deepEqual(
    editor.readGroups(),
    { 'BS Info Tech': ['2A'] },
    'Collapsing retains selected sections'
  );
  const second = boxes.find(
    (box) => box.dataset.eventCourseSection === 'BS Info Tech' && box.value === '2B'
  );
  second.checked = true;
  second.change();
  assert.deepEqual(editor.readGroups(), { 'BS Info Tech': ['2A', '2B'] });
  assert.equal(summaries[0].textContent, '2A, 2B');
  assert.equal(summaries[1].textContent, 'Not selected');
  assert.equal(boxes.find((box) => box.dataset.eventCourseSection === 'BSA').disabled, true);
  const all = allSections[0];
  all.checked = true;
  all.change();
  assert.equal(editor.readGroups()['BS Info Tech'].length, 8);
  assert.equal(summaries[0].textContent, 'All sections');
  nodes['[data-event-all-courses]'].checked = true;
  nodes['[data-event-all-courses]'].change();
  assert.equal(Object.keys(editor.readGroups()).length, 4);
  assert.deepEqual(
    editor.readGroups().BSA,
    ['2A'],
    'All courses retains each course section selection'
  );
  editor.set();
  assert.deepEqual(editor.readGroups(), {});
  assert.equal(editor.read().length, 8);
  editor.select.value = 'Selected sections';
  editor.select.change();
  for (const box of courseBoxes) box.checked = false;
  assert.throws(() => editor.readGroups(), /at least one course/);
});

test('course-section pairs freeze captured courses and deny same-section students in other courses', async () => {
  const Policy = await policy();
  const profiles = [
    { ...students[0], course: 'BSInfo Tech' },
    { ...students[1], section: '2A', course: 'BSA' },
    { ...students[2], section: '2B', course: 'BSMB' },
  ];
  const fields = Policy.assignment(profiles, ['2A'], null, {
    now: new Date(100),
    timestamp: () => stamp(100),
    groups: { 'BS Info Tech': ['2A'], BSMB: ['2B'] },
  });
  const event = { ...original, ...fields };
  assert.deepEqual(fields.attendanceRoster, { a: '2A', c: '2B' });
  assert.deepEqual(fields.rosterCourses, { a: 'BS Info Tech', c: 'BSMB' });
  assert.equal(Policy.canAttend(profiles[0], event), true);
  assert.equal(Policy.canAttend(profiles[1], event), false);
  assert.equal(
    Policy.canAttend({ ...profiles[0], course: 'BSA', section: '4B' }, event),
    true,
    'captured course and section survive profile changes'
  );
  assert.equal(
    Policy.canAttend({ uid: 'new', course: 'BSA', section: '2A', createdAt: stamp(200) }, event),
    false
  );
  assert.equal(
    Policy.canAttend(
      { uid: 'new', course: 'BS Info Tech', section: '2A', createdAt: stamp(200) },
      event
    ),
    true
  );
  assert.deepEqual(Policy.participantLines(event), ['BSIT 2A', 'BSMB 2B']);
  const { SurveyPolicy } = await import('../../assets/js/controllers/surveys/SurveyPolicy.js');
  assert.equal(new SurveyPolicy().eligible(profiles[1], event), false);
  const { AttendanceSummaryService } =
    await import('../../assets/js/controllers/reports/AttendanceSummaryService.js');
  const summary = new AttendanceSummaryService({
    closeDate: () => new Date(2000),
    checkoutCloseDate: () => new Date(2000),
    now: () => new Date(3000),
  });
  assert.equal(summary.eligibility(profiles[1], event), 'excluded');
});

test('all-course shortcut includes all four courses and course additions get distinct review timestamps', async () => {
  const Policy = await policy();
  const profiles = Policy.courses.map((course, i) => ({
    uid: String(i),
    course,
    section: '2A',
    createdAt: stamp(1),
  }));
  const all = Policy.assignment(profiles, [], null, { timestamp: () => stamp(100), groups: {} });
  assert.equal(Object.keys(all.attendanceRoster).length, 4);
  assert.deepEqual(all.audienceSections, []);
  assert.equal(Policy.label(all), 'All students & courses');
  assert.deepEqual(Policy.courses, ['BS Info Tech', 'BSA', 'BSMB', 'BSFI']);
  const before = {
    ...original,
    ...Policy.assignment(profiles, [], null, {
      timestamp: () => stamp(100),
      groups: { 'BS Info Tech': ['2A'] },
    }),
  };
  const after = {
    ...before,
    ...Policy.assignment(profiles, [], before, {
      now: new Date(1000),
      timestamp: () => stamp(1000),
      groups: { 'BS Info Tech': ['2A'], BSA: ['2A'] },
    }),
  };
  assert.equal(Policy.addedAfterOpening(profiles[0], after), false);
  assert.equal(Policy.addedAfterOpening(profiles[1], after), true);
  assert.throws(
    () =>
      Policy.assignment(profiles, [], null, { timestamp: () => stamp(100), groups: { BSA: [] } }),
    /at least one valid section/
  );
  assert.throws(
    () =>
      Policy.assignment(profiles, [], null, {
        timestamp: () => stamp(100),
        groups: { Unknown: ['2A'] },
      }),
    /valid section/
  );
});

test('one-time closed legacy course confirmation narrows existing members without adding newly registered students', async () => {
  const Policy = await policy();
  const old = {
    ...original,
    audience: 'Selected sections',
    audienceSections: ['2A', '2B'],
    checkOutClosesAt: stamp(900),
    attendanceRoster: { a: '2A', b: '2B' },
    rosterVersion: 1,
  };
  const profiles = [
    { ...students[0], course: 'BS Info Tech' },
    { ...students[1], course: 'BSA' },
    { uid: 'new', section: '2A', course: 'BS Info Tech' },
  ];
  const groups = { 'BS Info Tech': ['2A', '2B'] };
  assert.equal(Policy.canConfirmLegacyCourses(old, groups, ['2A', '2B']), true);
  const confirmed = Policy.assignment(profiles, ['2A', '2B'], old, {
    now: new Date(1000),
    timestamp: () => stamp(1000),
    groups,
  });
  assert.deepEqual(confirmed.attendanceRoster, { a: '2A' });
  assert.equal(confirmed.rosterVersion, 2);
  assert.throws(
    () =>
      Policy.assignment(profiles, ['2A'], old, {
        now: new Date(1000),
        timestamp: () => stamp(1000),
        groups: { 'BS Info Tech': ['2A'] },
      }),
    /Closed/
  );
  assert.throws(
    () =>
      Policy.assignment(
        profiles,
        ['2A', '2B'],
        { ...old, ...confirmed },
        { now: new Date(1000), timestamp: () => stamp(1000), groups }
      ),
    /Closed/
  );
});
