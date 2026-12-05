const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '../..');
const stamp = (value) => ({ toDate: () => new Date(value) });
const event = {
  id: 'event-1',
  name: 'Campus assembly',
  date: '2026-10-17',
  timeIn: '08:00',
  timeOut: '17:00',
  audience: 'All students',
  location: 'Campus hall',
  attendanceRoster: { a: '2A', b: '2A', c: '2B' },
};
const students = ['a', 'b', 'c'].map((uid, index) => ({
  uid,
  accountId: `2026-${index}`,
  firstName: ['Ana', 'Ben', 'José'][index],
  lastName: ['Zulu', 'Bravo', 'Peña'][index],
  section: '3A',
  course: 'BSInfo Tech',
  birthday: 'SECRET-BIRTHDAY',
  password: 'SECRET-PASSWORD',
}));
async function serviceAt(time = '2026-10-17T04:00:00Z') {
  const { AttendanceReportService } =
    await import('../../assets/js/controllers/reports/AttendanceReportService.js');
  const { AttendanceSummaryService } =
    await import('../../assets/js/controllers/reports/AttendanceSummaryService.js');
  const checkoutCloseDate = () => new Date('2026-10-17T09:00:00Z'),
    now = () => new Date(time);
  return new AttendanceReportService({
    summary: new AttendanceSummaryService({ closeDate: checkoutCloseDate, checkoutCloseDate, now }),
    checkoutCloseDate,
    now,
  });
}
const snapshot = (service, records = [], options = {}) =>
  service.snapshot({
    event,
    students,
    records,
    verifiedAt: new Date('2026-10-17T04:00:00Z'),
    ...options,
  });
const checkIn = {
  id: 'r1',
  studentUid: 'a',
  eventId: event.id,
  checkedInAt: stamp('2026-10-17T00:01:00Z'),
  arrivalStatus: 'late',
  gps: 'SECRET-GPS',
};

test('report follows arrival sort and puts missing check-ins first only when requested', async () => {
  const service = await serviceAt();
  const records = [
    checkIn,
    { id: 'r2', studentUid: 'b', eventId: event.id, checkedInAt: stamp('2026-10-17T00:02:00Z') },
  ];
  assert.deepEqual(
    snapshot(service, records).rows.map((r) => r.studentId),
    ['2026-1', '2026-0', '2026-2']
  );
  assert.deepEqual(
    snapshot(service, records, { filters: { sort: 'check-in-asc' } }).rows.map((r) => r.studentId),
    ['2026-0', '2026-1', '2026-2']
  );
  const missing = snapshot(service, records, { filters: { sort: 'no-check-in' } });
  assert.deepEqual(
    missing.rows.map((r) => r.studentId),
    ['2026-2', '2026-1', '2026-0']
  );
  assert.equal(missing.rows[0].status, 'pending');
  assert.equal('checkInMilliseconds' in missing.rows[0], false);
});

test('report filters the selected course including legacy course names and pending roster members', async () => {
  const service = await serviceAt();
  const mixed = students.map((student, i) => ({
    ...student,
    course: ['BSInfo Tech', 'BSA', 'BSMB'][i],
  }));
  const report = snapshot(service, [], { students: mixed, filters: { course: 'BS Info Tech' } });
  assert.deepEqual(
    report.rows.map((row) => row.studentId),
    ['2026-0']
  );
  assert.equal(report.totals.pending, 1);
  assert.equal(report.filters.course, 'BS Info Tech');
  assert.equal(report.filtered, true);
  assert.equal(
    snapshot(service, [], { students: mixed, filters: { course: 'BSFI' } }).rows.length,
    0
  );
  assert.equal(snapshot(service, [], { students: mixed }).rows.length, 3);
});

test('report uses saved gender for Excel and keeps missing or explicitly unspecified values blank', async () => {
  const profiles = students.map((student, index) => ({
    ...student,
    ...(index === 0 ? { gender: 'Female' } : index === 1 ? { gender: '', sex: 'Male' } : {}),
  }));
  const report = snapshot(await serviceAt(), [], { students: profiles });
  assert.equal(report.rows.find((row) => row.studentId === '2026-0').sex, 'Female');
  assert.equal(report.rows.find((row) => row.studentId === '2026-1').sex, '');
  assert.equal(report.rows.find((row) => row.studentId === '2026-2').sex, '');
});

test('live report moves pending to check-in to completed without premature absences', async () => {
  const service = await serviceAt();
  assert.deepEqual(snapshot(service).totals, {
    rows: 3,
    present: 0,
    late: 0,
    completed: 0,
    review: 0,
    absent: 0,
    pending: 3,
  });
  const checked = snapshot(service, [checkIn]);
  assert.equal(checked.totals.present, 1);
  assert.equal(checked.totals.late, 1);
  assert.equal(checked.totals.pending, 2);
  const completed = snapshot(service, [
    { ...checkIn, checkedOutAt: stamp('2026-10-17T08:00:00Z') },
  ]);
  assert.equal(completed.totals.completed, 1);
  assert.equal(completed.rows.find((row) => row.studentId === '2026-0').section, '2A');
  assert.equal(completed.rows.find((row) => row.studentId === '2026-0').course, 'BS Info Tech');
  assert.match(completed.rows[0].checkIn, /2026/);
  assert.doesNotMatch(JSON.stringify(completed), /SECRET-|birthday|password|gps/i);
});

test('checked-in report filter includes completed and review check-ins and excludes partial and absent records across sessions', async () => {
  const service = await serviceAt('2026-10-17T10:00:00Z');
  const records = [
    { ...checkIn, checkedOutAt: stamp('2026-10-17T08:00:00Z') },
    { id: 'legacy', studentUid: 'b', eventId: event.id, attendedAt: stamp('2026-10-17T00:02:00Z') },
    {
      id: 'partial',
      studentUid: 'c',
      eventId: event.id,
      checkedOutAt: stamp('2026-10-17T08:00:00Z'),
      status: 'checkout-only',
      arrivalStatus: 'absent',
    },
  ];
  const report = snapshot(service, records, { filters: { status: 'checked-in' } });
  assert.deepEqual(report.rows.map((row) => row.studentId).sort(), ['2026-0', '2026-1']);
  assert.equal(report.totals.completed, 1);
  assert.equal(report.totals.review, 1);
  assert.equal(report.totals.present, 2);
  assert.ok(report.rows.every((row) => !('hasCheckIn' in row)));
  const afternoon = {
    ...event,
    id: 'event-2',
    sessionPeriod: 'afternoon',
    sessionGroupId: event.id,
    sessionBaseName: 'Assembly',
  };
  const combined = service.snapshotGroup({
    events: [{ ...event, sessionPeriod: 'morning', sessionGroupId: event.id }, afternoon],
    students,
    records: [...records, { ...checkIn, id: 'pm', eventId: afternoon.id }],
    filters: { status: 'checked-in' },
    verifiedAt: new Date('2026-10-17T10:00:00Z'),
  });
  assert.equal(combined.rows.length, 3);
  assert.equal(combined.rows.filter((row) => row.sessionLabel === 'Afternoon').length, 1);
});
test('closed report distinguishes missed checkout, confirmed absence and unverified legacy roster', async () => {
  const service = await serviceAt('2026-10-17T10:00:00Z');
  const report = snapshot(service, [checkIn]);
  assert.equal(report.totals.review, 1);
  assert.equal(report.totals.present, 1);
  assert.equal(report.totals.absent, 2);
  const legacy = snapshot(service, [], { event: { ...event, attendanceRoster: undefined } });
  assert.equal(legacy.totals.absent, 0);
  assert.equal(legacy.totals.review, 3);
});
test('deleted roster profiles remain review rows in their historical section, never confirmed absences', async () => {
  const closed = await serviceAt('2026-10-17T10:00:00Z'),
    remaining = students.filter((student) => student.uid !== 'c');
  for (const service of [closed, await serviceAt()]) {
    const report = snapshot(service, [], { students: remaining, filters: { section: '2B' } });
    assert.equal(report.rows.length, 1);
    assert.equal(report.rows[0].name, 'Deleted/missing student profile');
    assert.equal(report.rows[0].section, '2B');
    assert.equal(report.rows[0].status, 'review');
    assert.equal(report.rows[0].arrival, 'No check-in');
    assert.match(report.rows[0].completion, /profile missing/);
    assert.equal(report.totals.absent, 0);
    assert.equal(report.totals.pending, 0);
    assert.equal(report.totals.review, 1);
    assert.equal(
      snapshot(service, [], { students: remaining, filters: { status: 'absent', section: '2B' } })
        .rows.length,
      0
    );
    assert.equal(
      snapshot(service, [], { students: remaining, filters: { status: 'review', section: '2B' } })
        .rows.length,
      1
    );
  }
  const restored = snapshot(closed, [], { filters: { section: '2B' } });
  assert.equal(restored.totals.absent, 1);
  assert.equal(restored.totals.review, 0);
  assert.equal(event.attendanceRoster.c, '2B');
});
test('missing profiles with saved attendance retain identity snapshots and timestamps for review', async () => {
  const report = snapshot(
    await serviceAt('2026-10-17T10:00:00Z'),
    [
      {
        ...checkIn,
        studentId: 'SAVED-ID',
        studentName: 'Saved name',
        checkedOutAt: stamp('2026-10-17T08:00:00Z'),
      },
    ],
    { students: students.filter((student) => student.uid !== 'a'), filters: { status: 'review' } }
  );
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].studentId, 'SAVED-ID');
  assert.equal(report.rows[0].name, 'Saved name');
  assert.notEqual(report.rows[0].checkIn, 'Not recorded');
  assert.notEqual(report.rows[0].checkOut, 'Not recorded');
  assert.equal(report.totals.present, 1);
  assert.equal(report.totals.review, 1);
  assert.equal(report.totals.absent, 0);
});
test('projection preserves missing-profile roster entries under review and excludes them from absence filter', async () => {
  const { AttendanceRecordProjectionService } =
    await import('../../assets/js/controllers/reports/AttendanceRecordProjectionService.js');
  const projection = new AttendanceRecordProjectionService({
    getEvents: () => [event],
    getStudents: () => students.filter((student) => student.uid !== 'c'),
    checkoutCloseDate: () => new Date(1000),
    now: () => new Date(2000),
  });
  const review = projection.project([], { status: 'review', section: '2B' });
  assert.equal(review.length, 1);
  assert.equal(review[0].profileMissing, true);
  assert.equal(review[0].status, 'review');
  assert.equal(review[0].rosterSection, '2B');
  assert.equal(projection.project([], { status: 'absent', section: '2B' }).length, 0);
  assert.equal(projection.project([], { status: 'completed' }).length, 0);
  const saved = { studentUid: 'c', eventId: event.id, checkedInAt: stamp('2026-10-17T00:00:00Z') };
  assert.equal(projection.project([saved]).filter((record) => record.studentUid === 'c').length, 1);
});
test('no-check-in view can include pending roster rows without inventing absences or duplicating arrivals', async () => {
  const { AttendanceRecordProjectionService } =
    await import('../../assets/js/controllers/reports/AttendanceRecordProjectionService.js');
  const projection = new AttendanceRecordProjectionService({
    getEvents: () => [event],
    getStudents: () => students,
    checkoutCloseDate: () => new Date('2026-10-17T09:00:00Z'),
    now: () => new Date('2026-10-17T04:00:00Z'),
  });
  assert.equal(projection.project([checkIn]).length, 1);
  const rows = projection.project([checkIn], { includePending: true });
  assert.equal(rows.length, 3);
  for (const row of rows.filter((r) => r.displayOnly)) {
    assert.equal(row.pending, true);
    assert.equal(row.status, 'pending');
    assert.equal(row.checkedInAt, undefined);
  }
  assert.equal(projection.project([checkIn], { includePending: true, status: 'absent' }).length, 1);
  assert.equal(projection.project([], { includePending: true, section: '2B' }).length, 1);
  assert.equal(projection.project([], { includePending: true, search: 'nobody' }).length, 0);
  assert.equal(projection.project([], { includePending: true, course: 'BS Info Tech' }).length, 3);
  assert.equal(projection.project([], { includePending: true, course: 'BSA' }).length, 0);
});

test('report consolidates duplicate schedules and respects correction, section, status and name sorting', async () => {
  const service = await serviceAt();
  assert.deepEqual(
    service.eventIds(event, [
      event,
      { ...event, id: 'old-event' },
      { ...event, id: 'other', date: '2026-10-18' },
    ]),
    ['event-1', 'old-event']
  );
  const records = [
    checkIn,
    {
      ...checkIn,
      id: 'r2',
      eventId: 'old-event',
      checkedOutAt: stamp('2026-10-17T08:00:00Z'),
      correctedAt: stamp('2026-10-17T08:01:00Z'),
      recordSource: 'admin-corrected',
    },
  ];
  const report = snapshot(service, records, {
    filters: { section: '2A', status: 'completed', search: 'ana', sort: 'last-name-desc' },
  });
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].corrected, true);
  assert.equal(report.totals.completed, 1);
  assert.match(report.note, /1 duplicate/);
  assert.equal(
    snapshot(service, records, { filters: { section: '2B', status: 'late' } }).rows.length,
    0
  );
});
test('report covers more than the attendance UI page and refuses oversized/invalid data', async () => {
  const service = await serviceAt();
  const many = Array.from({ length: 123 }, (_, i) => ({
    ...students[0],
    uid: `s${i}`,
    accountId: `ID${i}`,
  }));
  const report = snapshot(service, [], {
    event: { ...event, attendanceRoster: undefined },
    students: many,
  });
  assert.equal(report.rows.length, 123);
  assert.throws(() => snapshot(service, [], { event: { ...event, name: 'x'.repeat(513) } }), /512/);
  assert.throws(
    () =>
      snapshot(service, [], {
        event: { ...event, attendanceRoster: undefined },
        students: Array.from({ length: 5001 }, (_, i) => ({ ...many[0], uid: String(i) })),
      }),
    /5,000/
  );
});

async function isolated(relative, sdk = {}) {
  const context = vm.createContext({
    console,
    Date,
    setTimeout,
    clearTimeout,
    Uint8Array,
    ArrayBuffer,
    URL,
    Blob,
    btoa,
  });
  const modules = new Map();
  const remote = new vm.SyntheticModule(
    ['collection', 'doc', 'query', 'where', 'limit', 'onSnapshot'],
    function () {
      for (const key of ['collection', 'doc', 'query', 'where', 'limit', 'onSnapshot'])
        this.setExport(key, sdk[key] || ((...args) => ({ kind: key, args })));
    },
    { context }
  );
  async function load(filename) {
    if (modules.has(filename)) return modules.get(filename);
    const module = new vm.SourceTextModule(fs.readFileSync(filename, 'utf8'), {
      context,
      identifier: filename,
      initializeImportMeta: (meta) => {
        meta.url = pathToFileURL(filename).href;
      },
    });
    modules.set(filename, module);
    return module;
  }
  const module = await load(path.join(root, relative));
  await module.link((specifier, parent) =>
    specifier.startsWith('https:')
      ? remote
      : load(path.resolve(path.dirname(parent.identifier), specifier))
  );
  await module.evaluate();
  return module.namespace;
}
test('combined repository verifies both sessions, keeps duplicate-student records separate and cleans all listeners', async () => {
  const callbacks = [];
  let stopped = 0;
  const { AttendanceReportRepository } = await isolated(
    'assets/js/controllers/reports/AttendanceReportRepository.js',
    {
      onSnapshot: (ref, options, receive) => {
        callbacks.push(receive);
        return () => {
          stopped++;
        };
      },
    }
  );
  const updates = [],
    repository = new AttendanceReportRepository({});
  const stop = repository.watchSessions(
    [{ id: 'morning' }, { id: 'afternoon' }],
    (event) => [event.id],
    (update) => updates.push(update),
    () => {}
  );
  const meta = { fromCache: false, hasPendingWrites: false };
  callbacks[0]({
    exists: () => true,
    id: 'morning',
    data: () => ({ name: 'Morning' }),
    metadata: meta,
  });
  assert.equal(updates.at(-1).verified, false);
  callbacks[1]({
    docs: [{ id: 'a_m', data: () => ({ studentUid: 'a', eventId: 'morning' }) }],
    metadata: meta,
  });
  assert.equal(updates.at(-1).verified, false);
  callbacks[2]({
    exists: () => true,
    id: 'afternoon',
    data: () => ({ name: 'Afternoon' }),
    metadata: meta,
  });
  assert.equal(updates.at(-1).verified, true);
  callbacks[3]({
    docs: [{ id: 'a_a', data: () => ({ studentUid: 'a', eventId: 'afternoon' }) }],
    metadata: meta,
  });
  assert.equal(updates.at(-1).verified, true);
  assert.equal(updates.at(-1).records.length, 2);
  assert.deepEqual(
    Array.from(updates.at(-1).records, (r) => r.reportSessionId),
    ['morning', 'afternoon']
  );
  callbacks[3]({ docs: [], metadata: { ...meta, fromCache: true } });
  assert.equal(updates.at(-1).verified, false);
  stop();
  assert.equal(stopped, 4);
});

test('report repository watches full event scope, verifies metadata, caps overflow and cleans up', async () => {
  const watches = [];
  let stopped = 0;
  const { AttendanceReportRepository } = await isolated(
    'assets/js/controllers/reports/AttendanceReportRepository.js',
    {
      onSnapshot: (reference, options, receive, fail) => {
        watches.push({ reference, options, receive, fail });
        return () => stopped++;
      },
    }
  );
  const updates = [],
    repository = new AttendanceReportRepository({});
  const stop = repository.watch(
    event.id,
    [event.id, 'old-event'],
    (update) => updates.push(update),
    () => {}
  );
  assert.equal(watches.length, 2);
  assert.match(JSON.stringify(watches[1].reference), /5001/);
  assert.match(JSON.stringify(watches[1].reference), /old-event/);
  watches[0].receive({
    exists: () => true,
    id: event.id,
    data: () => event,
    metadata: { fromCache: true, hasPendingWrites: false },
  });
  assert.equal(updates.at(-1).verified, false);
  watches[1].receive({ docs: [], metadata: { fromCache: false, hasPendingWrites: true } });
  assert.equal(updates.at(-1).verified, false);
  watches[1].receive({
    docs: Array.from({ length: 5001 }, (_, i) => ({ id: String(i), data: () => ({}) })),
    metadata: { fromCache: false, hasPendingWrites: false },
  });
  assert.equal(updates.at(-1).oversized, true);
  assert.equal(updates.at(-1).verified, true);
  stop();
  assert.equal(stopped, 2);
  assert.throws(
    () =>
      repository.watch(
        event.id,
        Array(31).fill('id'),
        () => {},
        () => {}
      ),
    /duplicate/
  );
});

function element() {
  const nodes = new Map(),
    listeners = new Map();
  return {
    children: [],
    dataset: {},
    open: false,
    disabled: false,
    setAttribute() {},
    focus() {},
    remove() {},
    append(child) {
      this.children.push(child);
    },
    replaceChildren() {
      this.children = [];
    },
    addEventListener(type, callback) {
      listeners.set(type, callback);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, element());
      return nodes.get(selector);
    },
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
    dispatch(type, value) {
      listeners.get(type)?.(value);
    },
  };
}

test('multi-day workbook has ten chronological simple session sheets and safe printable headings', async () => {
  const { AttendanceExcelExporter } =
    await import('../../assets/js/controllers/reports/AttendanceExcelExporter.js');
  const base = snapshot(await serviceAt('2026-10-18T12:00:00Z'), [
    { ...checkIn, checkedOutAt: stamp('2026-10-17T01:05:00Z') },
  ]);
  const reports = [];
  for (let day = 1; day <= 5; day++)
    for (const session of ['Morning', 'Afternoon'])
      reports.unshift({
        ...base,
        event: {
          ...base.event,
          id: `${day}-${session}`,
          name: `Day ${day} Intramurals — ${session}`,
          date: `2026-10-${19 + day}`,
        },
        filters: { ...base.filters, session },
      });
  const parts = excelParts(await new AttendanceExcelExporter().generateSessions(reports));
  const names = [...parts.get('xl/workbook.xml').matchAll(/<sheet name="([^"]+)"/g)].map(
    (match) => match[1]
  );
  assert.deepEqual(
    names,
    Array.from({ length: 5 }, (_, index) => [
      `Day ${index + 1} Morning`,
      `Day ${index + 1} Afternoon`,
    ]).flat()
  );
  const xml = parts.get('xl/worksheets/sheet1.xml');
  assert.match(xml, /LAST NAME, FIRST NAME MIDDLE NAME/);
  assert.match(xml, /Zulu, Ana/);
  assert.match(xml, /MALE\/FEMALE/);
  assert.match(xml, />Yes</);
  assert.match(xml, />No</);
  assert.match(xml, />Late</);
  assert.match(xml, />Absent</);
  assert.match(xml, /<c r="A7" s="1"/);
  assert.match(xml, /autoFilter ref="A7:G10"/);
  assert.match(xml, /ySplit="7"/);
  assert.match(xml, /orientation="landscape"/);
  assert.match(xml, /fitToWidth="1" fitToHeight="0"/);
  assert.match(xml, /CHECK-IN OPENS/);
  assert.match(xml, /CHECK-IN CUTOFF/);
  assert.match(xml, /CHECK-OUT OPENS/);
  assert.match(xml, /CHECK-OUT CUTOFF/);
  for (const value of Object.values(base.event.schedule)) assert.ok(xml.includes(value));
  assert.doesNotMatch([...parts.values()].join(''), /SECRET-|studentUid|password|<f[ >]/);
  assert.equal(parts.size, 15);
});

test('simple workbook preserves unknown outcomes and uses safe unique worksheet names', async () => {
  const { AttendanceExcelExporter } =
    await import('../../assets/js/controllers/reports/AttendanceExcelExporter.js');
  const pending = snapshot(await serviceAt());
  pending.event.name = '=Test [event] / ? * : \\ '.repeat(3);
  pending.rows[0].exportName = '=HYPERLINK("x","y")';
  const parts = excelParts(
    await new AttendanceExcelExporter().generateSessions([pending, pending])
  );
  const names = [...parts.get('xl/workbook.xml').matchAll(/<sheet name="([^"]+)"/g)].map(
    (match) => match[1]
  );
  assert.equal(new Set(names.map((name) => name.toLowerCase())).size, 2);
  assert.ok(names.every((name) => name.length <= 31 && !/[\[\]:*?/\\]/.test(name)));
  const xml = parts.get('xl/worksheets/sheet1.xml');
  assert.match(xml, /Not yet recorded/);
  assert.doesNotMatch(xml, />No<|>Absent<|<f[ >]/);
  assert.match(xml, /=HYPERLINK/);
  await assert.rejects(new AttendanceExcelExporter().generateSessions([]), /Choose/);
  await assert.rejects(
    new AttendanceExcelExporter().generateSessions(Array(31).fill(pending)),
    /Choose/
  );
});

test('multi-session selector gates on server verification, invalidates changes, and ignores closed callbacks', async () => {
  const { AttendanceWorkbookController } =
    await import('../../assets/js/controllers/reports/AttendanceWorkbookController.js');
  const document = element();
  document.body = element();
  document.createElement = element;
  const context = {
    events: [event],
    students,
    studentsReady: true,
    filters: { event: event.id, course: 'BSA', section: '4B', status: 'late', search: 'Ana' },
  };
  let receive,
    stopped = 0,
    online = true,
    captured,
    delivered = 0;
  const controller = new AttendanceWorkbookController({
    document,
    context: () => context,
    can: () => true,
    online: () => online,
    notify() {},
    repository: {
      watchSessions: (_sessions, _ids, callback) => {
        receive = callback;
        return () => {
          stopped++;
        };
      },
    },
    service: await serviceAt(),
    exporter: {
      generateSessions: async (reports) => {
        captured = reports;
        return new Uint8Array([1]);
      },
    },
    files: {
      deliver: async () => {
        delivered++;
        return {};
      },
    },
  });
  controller.open();
  assert.equal(controller.course, undefined);
  assert.equal(controller.section, undefined);
  controller.preview();
  await controller.save();
  assert.equal(delivered, 0);
  receive({ kind: 'event', events: [event], exists: true, verified: true });
  receive({ kind: 'attendance', records: [], verified: false });
  await controller.save();
  assert.equal(delivered, 0);
  receive({ kind: 'attendance', records: [], verified: true });
  assert.equal(controller.reports[0].rows.length, 3); // Status/search must not remove absentees/pending students.
  await controller.save();
  assert.equal(delivered, 1);
  assert.equal(captured.length, 1);
  online = false;
  await controller.save();
  assert.equal(delivered, 1);
  online = true;
  controller.invalidate();
  assert.equal(controller.reports, null);
  assert.ok(stopped);
  receive({ kind: 'attendance', records: [], verified: true });
  assert.equal(controller.reports, null);
  controller.preview();
  controller.close();
  receive({ kind: 'event', events: [event], exists: true, verified: true });
  assert.equal(controller.dialog, null);
  assert.equal(controller.reports, null);
});
test('report controller blocks stale/offline export, freezes full snapshot and disposes late callbacks', async () => {
  const { AttendanceReportController } = await isolated(
    'assets/js/controllers/reports/AttendanceReportController.js'
  );
  const document = element();
  document.body = element();
  document.createElement = element;
  const window = element();
  Object.assign(window, {
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 2,
    clearTimeout() {},
  });
  let receive,
    stopped = 0,
    online = true,
    allowed = true,
    generated,
    finish,
    delivered = 0;
  const service = await serviceAt(),
    context = { filters: { event: event.id }, events: [event], students, studentsReady: true };
  const controller = new AttendanceReportController({
    document,
    window,
    can: () => allowed,
    context: () => context,
    online: () => online,
    service,
    repository: {
      watch: (_id, _ids, callback) => {
        receive = callback;
        return () => stopped++;
      },
    },
    notify() {},
    exporter: {
      generate: (report) => {
        generated = report;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    },
    files: {
      native: () => null,
      deliver: async () => {
        delivered++;
        return { started: true };
      },
    },
  });
  controller.initialize();
  controller.open();
  receive({ kind: 'event', event, exists: true, verified: true });
  receive({ kind: 'attendance', records: [], verified: false });
  assert.equal(controller.valid, false);
  receive({ kind: 'attendance', records: [], verified: true });
  assert.equal(controller.valid, true);
  online = false;
  controller.render();
  assert.equal(controller.valid, false);
  await controller.export('save');
  assert.equal(generated, undefined);
  online = true;
  controller.render();
  const exporting = controller.export('save');
  await controller.export('save');
  receive({ kind: 'attendance', records: [checkIn], verified: true });
  assert.equal(generated.totals.present, 0);
  assert.equal(controller.report.totals.present, 1);
  finish(new Uint8Array([1]));
  await exporting;
  assert.equal(delivered, 1);
  allowed = false;
  controller.refreshContext();
  assert.equal(controller.active, false);
  assert.equal(stopped, 1);
  receive({ kind: 'attendance', records: [checkIn], verified: true });
  assert.equal(controller.records.length, 0);
  controller.dispose();
});
test('native PDF handoff uses save/share bridge, respects cancellation and rejects oversized files', async () => {
  const { AttendanceReportFileService } =
    await import('../../assets/js/controllers/reports/AttendanceReportFileService.js');
  const calls = [],
    files = new AttendanceReportFileService({
      native: () => ({
        isNative: true,
        attendancePdf: {
          save: async (value) => {
            calls.push(value);
            return { cancelled: true };
          },
          share: async (value) => {
            calls.push(value);
            return { started: true };
          },
        },
      }),
    });
  const bytes = new TextEncoder().encode('%PDF-test');
  assert.equal((await files.deliver(bytes, 'test.pdf')).cancelled, true);
  assert.equal((await files.deliver(bytes, 'test.pdf', 'share')).started, true);
  assert.equal(Buffer.from(calls[0].base64, 'base64').toString(), '%PDF-test');
  await assert.rejects(files.deliver(new Uint8Array(10 * 1024 * 1024 + 1), 'test.pdf'), /10 MB/);
});
test('PDF footer includes all four schedule times instead of the old snapshot/timezone text', async () => {
  const { AttendancePdfExporter } =
    await import('../../assets/js/controllers/reports/AttendancePdfExporter.js');
  const service = await serviceAt();
  const report = snapshot(service, [], {
    event: {
      ...event,
      timeIn: '07:10',
      checkInCutoff: '07:30',
      timeOut: '11:10',
      checkOutCutoff: '11:25',
    },
  });
  const exporter = new AttendancePdfExporter();
  assert.equal(
    exporter.footer(report).join('\n'),
    'Check-in time: 7:10 AM | Check-in cutoff: 7:30 AM\nCheck-out time: 11:10 AM | Check-out cutoff: 11:25 AM'
  );
  const legacy = service.schedule(event);
  assert.equal(legacy.checkInCutoff, '5:00 PM');
  assert.equal(legacy.checkOutCutoff, '5:00 PM');
  const timestamps = service.schedule({
    ...event,
    openAt: stamp('2026-10-17T00:00:00Z'),
    lateAfterAt: stamp('2026-10-17T00:15:00Z'),
    closeAt: stamp('2026-10-17T04:00:00Z'),
    checkOutClosesAt: stamp('2026-10-17T04:15:00Z'),
  });
  assert.deepEqual(timestamps, {
    checkIn: '8:00 AM',
    checkInCutoff: '8:15 AM',
    checkOut: '12:00 PM',
    checkOutCutoff: '12:15 PM',
  });
  assert.doesNotMatch(
    exporter.footer(report).join(' '),
    /Confidential attendance snapshot|Times: Asia\/Manila/
  );
});

test('PDF header uses readable Philippine dates, hides unused filters and keeps totals and useful warnings', async () => {
  const { AttendancePdfExporter } =
    await import('../../assets/js/controllers/reports/AttendancePdfExporter.js');
  const exporter = new AttendancePdfExporter(),
    report = snapshot(await serviceAt());
  const header = exporter.header(report);
  assert.equal(header.filters, 'Session: Morning');
  assert.match(header.schedule, /Oct 17, 2026/);
  assert.match(header.exported, /12:00 PM/);
  assert.match(header.exported, /PH time/);
  assert.doesNotMatch(
    JSON.stringify(header),
    /name-asc|Search: None|T04:00|0 duplicate|Server verified|Asia\/Manila/
  );
  assert.match(header.totals, /Students: 3/);
  assert.match(header.breakdown, /Pending: 3/);
  assert.match(header.note, /ongoing/);
  const filtered = exporter.header({
    ...report,
    closed: true,
    duplicateCount: 2,
    filters: { section: '2B', status: 'review', search: 'ana', sort: 'last-name-desc' },
  });
  assert.equal(filtered.filters, 'Section: 2B | Status: Needs review | Search: ana');
  assert.match(filtered.note, /2 duplicate/);
  assert.match(filtered.note, /Event closed/);
});

test('actual PDF generator produces multiple pages, local embedded Unicode font and rejects unsupported glyphs', async () => {
  const { AttendancePdfExporter } =
    await import('../../assets/js/controllers/reports/AttendancePdfExporter.js');
  const library = (file) => {
    const module = { exports: {} };
    new Function(
      'module',
      'exports',
      fs.readFileSync(path.join(root, 'assets/vendor', file), 'utf8')
    )(module, module.exports);
    return module.exports;
  };
  const runtime = { PDFLib: library('pdf-lib.min.js'), fontkit: library('fontkit.umd.min.js') };
  const assets = {
    load: async () => ({
      pdf: runtime.PDFLib,
      fontkit: runtime.fontkit,
      font: new Uint8Array(fs.readFileSync(path.join(root, 'assets/fonts/NotoSans-Regular.ttf'))),
      logo: new Uint8Array(fs.readFileSync(path.join(root, 'assets/images/presence-logo.png'))),
    }),
  };
  const exporter = new AttendancePdfExporter({ assets }),
    report = snapshot(await serviceAt(), [checkIn]);
  report.rows = Array.from({ length: 90 }, (_, i) => ({
    ...report.rows[0],
    name: `José Peña ${i} - A long student name that wraps safely`,
    studentId: `ID-${i}`,
  }));
  report.totals.rows = 90;
  const bytes = await exporter.generate(report),
    pdf = await runtime.PDFLib.PDFDocument.load(bytes);
  assert.ok(pdf.getPageCount() > 2);
  assert.equal(Buffer.from(bytes.subarray(0, 5)).toString(), '%PDF-');
  for (const page of pdf.getPages()) {
    assert.equal(page.getWidth(), 595.28);
    assert.equal(page.getHeight(), 841.89);
  }
  assert.ok(bytes.length < 10 * 1024 * 1024);
  await assert.rejects(
    exporter.generate({ ...report, rows: [{ ...report.rows[0], name: 'Unsupported 🦄' }] }),
    /cannot display/
  );
});

function excelParts(bytes) {
  const buffer = Buffer.from(bytes),
    parts = new Map();
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const size = buffer.readUInt32LE(offset + 18),
      nameSize = buffer.readUInt16LE(offset + 26),
      extra = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('utf8', offset + 30, offset + 30 + nameSize),
      start = offset + 30 + nameSize + extra;
    assert.equal(
      buffer.readUInt16LE(offset + 8),
      0,
      'Stored ZIP entries are independently readable'
    );
    const crc = require('node:zlib').crc32;
    if (crc)
      assert.equal(crc(buffer.subarray(start, start + size)), buffer.readUInt32LE(offset + 14));
    parts.set(name, buffer.toString('utf8', start, start + size));
    offset = start + size;
  }
  assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
  assert.equal(buffer.readUInt32LE(buffer.length - 22), 0x06054b50);
  assert.equal(buffer.readUInt16LE(buffer.length - 12), parts.size);
  assert.equal(buffer.readUInt32LE(buffer.length - 6), offset);
  return parts;
}
test('Excel is a real XLSX with typed Philippine dates, text IDs and no private profile fields', async () => {
  const { AttendanceExcelExporter } =
    await import('../../assets/js/controllers/reports/AttendanceExcelExporter.js');
  const report = snapshot(await serviceAt(), [
    { ...checkIn, checkedOutAt: stamp('2026-10-17T01:05:00Z'), status: 'completed' },
  ]);
  const record = report.rows.find((row) => row.studentId === '2026-0');
  assert.equal(record.checkInIso, '2026-10-17T00:01:00.000Z');
  assert.equal(record.checkOutIso, '2026-10-17T01:05:00.000Z');
  record.studentId = '0000123-4';
  record.password = 'MUST-NOT-EXPORT';
  record.uid = 'INTERNAL-UID';
  const parts = excelParts(await new AttendanceExcelExporter().generate(report));
  assert.match(parts.get('[Content_Types].xml'), /spreadsheetml.sheet.main\+xml/);
  assert.match(parts.get('xl/workbook.xml'), /name="Summary"/);
  assert.match(parts.get('xl/workbook.xml'), /name="Attendance"/);
  const worksheet = parts.get('xl/worksheets/sheet2.xml');
  assert.match(worksheet, /t="inlineStr"><is><t xml:space="preserve">0000123-4/);
  assert.match(worksheet, /Year level/);
  assert.match(worksheet, /state="frozen"/);
  assert.match(worksheet, /autoFilter/);
  const serial = +worksheet.match(/<c r="I\d+" s="2"><v>([^<]+)<\/v>/)[1];
  assert.equal(
    new Date(Math.round((serial - 25569) * 86400000)).toISOString(),
    '2026-10-17T08:01:00.000Z'
  );
  assert.doesNotMatch(
    [...parts.values()].join(''),
    /SECRET-|MUST-NOT-EXPORT|INTERNAL-UID|studentUid|authEmail/
  );
});
test('Excel exports all matching rows, literal formula-like text, Unicode and unknown year without guessing', async () => {
  const { AttendanceExcelExporter } =
    await import('../../assets/js/controllers/reports/AttendanceExcelExporter.js');
  const report = snapshot(await serviceAt(), [checkIn]);
  report.rows = Array.from({ length: 80 }, (_, i) => ({
    ...report.rows[0],
    studentId: `000${i}`,
    name: '=HYPERLINK("https://example.test","José <Peña> 🦄")',
    course: 'BS Info Tech',
    section: i ? '2B' : 'Unknown',
  }));
  report.totals.rows = 80;
  const parts = excelParts(await new AttendanceExcelExporter().generate(report)),
    xml = parts.get('xl/worksheets/sheet2.xml');
  assert.equal((xml.match(/<row /g) || []).length, 81);
  assert.match(xml, /=HYPERLINK\(&quot;https:\/\/example.test/);
  assert.match(xml, /José &lt;Peña&gt; 🦄/);
  assert.doesNotMatch(xml, /<f[ >]|<hyperlink[ >]/);
  assert.match(xml, /<c r="D2" s="0" t="inlineStr"><is><t xml:space="preserve"><\/t>/);
  assert.match(xml, /<c r="D3" s="0" t="inlineStr"><is><t xml:space="preserve">2/);
  await assert.rejects(
    new AttendanceExcelExporter().generate({ ...report, rows: Array(5001).fill(report.rows[0]) }),
    /5,000/
  );
});
test('Excel both-session workbook separates morning/afternoon and preserves the filtered roster', async () => {
  const { AttendanceExcelExporter } =
    await import('../../assets/js/controllers/reports/AttendanceExcelExporter.js');
  const report = snapshot(await serviceAt(), [checkIn], {
    filters: { course: 'BS Info Tech', section: '2A' },
  });
  report.filters.session = 'Both sessions';
  report.rows = [
    { ...report.rows[0], name: 'Morning student', sessionLabel: 'Morning' },
    { ...report.rows[0], name: 'Afternoon student', sessionLabel: 'Afternoon' },
  ];
  const parts = excelParts(await new AttendanceExcelExporter().generate(report));
  assert.match(parts.get('xl/workbook.xml'), /name="Morning"/);
  assert.match(parts.get('xl/workbook.xml'), /name="Afternoon"/);
  assert.match(parts.get('xl/worksheets/sheet2.xml'), /Morning student/);
  assert.doesNotMatch(parts.get('xl/worksheets/sheet2.xml'), /Afternoon student/);
  assert.match(parts.get('xl/worksheets/sheet3.xml'), /Afternoon student/);
  assert.match(parts.get('xl/worksheets/sheet1.xml'), /BS Info Tech/);
});
test('Excel export is server-gated, snapshot-frozen, and shares a duplicate-submit lock with PDF', async () => {
  const { AttendanceReportController } = await isolated(
    'assets/js/controllers/reports/AttendanceReportController.js'
  );
  const document = element();
  document.body = element();
  document.createElement = element;
  const window = element();
  Object.assign(window, {
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 2,
    clearTimeout() {},
  });
  let receive,
    online = true,
    allowed = true,
    captured,
    finish,
    delivered = 0;
  const service = await serviceAt(),
    context = { filters: { event: event.id }, events: [event], students, studentsReady: true };
  const controller = new AttendanceReportController({
    document,
    window,
    can: () => allowed,
    context: () => context,
    online: () => online,
    service,
    repository: {
      watch: (_id, _ids, callback) => {
        receive = callback;
        return () => {};
      },
    },
    notify() {},
    excelExporter: {
      generate: (report) => {
        captured = report;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    },
    excelFiles: {
      deliver: async (_bytes, filename) => {
        delivered++;
        assert.match(filename, /\.xlsx$/);
        return { started: true };
      },
    },
  });
  controller.initialize();
  controller.open();
  await controller.exportExcel();
  assert.equal(captured, undefined);
  receive({ kind: 'event', event, exists: true, verified: true });
  receive({ kind: 'attendance', records: [], verified: true });
  online = false;
  await controller.exportExcel();
  assert.equal(captured, undefined);
  online = true;
  const saving = controller.exportExcel();
  await controller.exportExcel();
  await controller.export('save');
  receive({ kind: 'attendance', records: [checkIn], verified: true });
  assert.equal(captured.totals.present, 0);
  assert.equal(controller.report.totals.present, 1);
  finish(new Uint8Array([80, 75, 3, 4]));
  await saving;
  assert.equal(delivered, 1);
  const stopped = controller.exportExcel();
  controller.close();
  finish(new Uint8Array([1]));
  await stopped;
  assert.equal(delivered, 1);
  allowed = false;
  await controller.exportExcel();
  assert.equal(delivered, 1);
  controller.dispose();
});
test('Excel Android delivery uses a separate save bridge and safely rejects old APKs and invalid files', async () => {
  const { AttendanceExcelFileService } =
    await import('../../assets/js/controllers/reports/AttendanceExcelFileService.js');
  let saved;
  const files = new AttendanceExcelFileService({
    native: () => ({
      isNative: true,
      attendanceSpreadsheet: {
        save: async (value) => {
          saved = value;
          return { cancelled: true };
        },
      },
    }),
  });
  assert.equal(
    (await files.deliver(new Uint8Array([80, 75, 3, 4]), 'report.xlsx')).cancelled,
    true
  );
  assert.equal(saved.filename, 'report.xlsx');
  assert.equal(Buffer.from(saved.base64, 'base64').toString('hex'), '504b0304');
  await assert.rejects(files.deliver(new Uint8Array(10 * 1024 * 1024 + 1), 'report.xlsx'), /10 MB/);
  await assert.rejects(files.deliver(new Uint8Array(4), '../report.xlsx'), /Invalid/);
  const oldApk = new AttendanceExcelFileService({ native: () => ({ isNative: true }) });
  await assert.rejects(oldApk.deliver(new Uint8Array(4), 'report.xlsx'), /Update the Presence APK/);
});

test('invalid-duration and wrong-day records remain review in filters, PDF and both Excel layouts', async () => {
  const service = await serviceAt('2026-10-18T12:00:00Z');
  const invalid = { ...checkIn, status: 'completed', checkedOutAt: checkIn.checkedInAt };
  const subMinute = {
    ...checkIn,
    id: 'r2',
    studentUid: 'b',
    status: 'completed',
    checkedOutAt: stamp('2026-10-17T00:01:30Z'),
  };
  const wrongDay = {
    ...checkIn,
    id: 'r3',
    studentUid: 'c',
    checkedInAt: stamp('2026-10-18T00:01:00Z'),
    checkedOutAt: stamp('2026-10-18T01:01:00Z'),
  };
  const report = snapshot(service, [invalid, subMinute, wrongDay]);
  assert.equal(
    report.rows.find((row) => row.studentUid === 'a').completion,
    'Needs review — invalid duration'
  );
  assert.equal(
    report.rows.find((row) => row.studentUid === 'c').completion,
    'Needs review — event date mismatch'
  );
  assert.equal(report.rows.find((row) => row.studentUid === 'b').status, 'completed');
  assert.equal(
    snapshot(service, [invalid, subMinute, wrongDay], { filters: { status: 'review' } }).rows
      .length,
    2
  );
  assert.deepEqual(
    snapshot(service, [invalid, subMinute, wrongDay], {
      filters: { status: 'completed' },
    }).rows.map((row) => row.studentUid),
    ['b']
  );
  const { AttendanceExcelExporter } =
    await import('../../assets/js/controllers/reports/AttendanceExcelExporter.js');
  const workbook = excelParts(await new AttendanceExcelExporter().generateSessions([report]));
  assert.match(workbook.get('xl/worksheets/sheet1.xml'), /Needs review — invalid duration/);
  assert.match(workbook.get('xl/worksheets/sheet1.xml'), /Needs review — event date mismatch/);
  assert.equal(
    invalid.checkedOutAt,
    invalid.checkedInAt,
    'projection never edits the saved values'
  );
});

test('manual absent correction exports as absent without attendance times or duplicate roster rows', async () => {
  const service = await serviceAt();
  const report = snapshot(service, [
    {
      id: 'a_event-1',
      studentUid: 'a',
      eventId: event.id,
      status: 'absent',
      arrivalStatus: 'absent',
      recordSource: 'admin-corrected',
    },
  ]);
  const rows = report.rows.filter((row) => row.studentUid === 'a');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'absent');
  assert.equal(rows[0].checkInIso, null);
  assert.equal(rows[0].checkOutIso, null);
});

test('Present report filter matches on-time saved check-ins independently of completion and excludes late/absent', async () => {
  const service = await serviceAt('2026-10-17T10:00:00Z');
  const records = [
    { ...checkIn, arrivalStatus: 'present' },
    {
      ...checkIn,
      id: 'r2',
      studentUid: 'b',
      arrivalStatus: 'late',
      checkedOutAt: stamp('2026-10-17T08:00:00Z'),
    },
    { id: 'r3', studentUid: 'c', eventId: event.id, status: 'absent', arrivalStatus: 'absent' },
  ];
  let report = snapshot(service, records, { filters: { status: 'present' } });
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].studentUid, 'a');
  assert.equal(report.rows[0].status, 'review');
  assert.equal(report.rows[0].arrival, 'Present');
  records[0].checkedOutAt = stamp('2026-10-17T08:00:00Z');
  report = snapshot(service, records, { filters: { status: 'present' } });
  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].status, 'completed');
  const { AttendanceExcelExporter } =
    await import('../../assets/js/controllers/reports/AttendanceExcelExporter.js');
  const workbook = await new AttendanceExcelExporter().generate(report);
  assert.ok(workbook);
  assert.equal(snapshot(service, records, { filters: { status: 'late' } }).rows.length, 1);
  delete records[0].arrivalStatus;
  assert.equal(snapshot(service, records, { filters: { status: 'present' } }).rows.length, 0);
  records[0].arrivalStatus = 'present';
  records[0].checkedInAt = null;
  assert.equal(snapshot(service, records, { filters: { status: 'present' } }).rows.length, 0);
});

test('historical face attendance still counts in reports and is not projected as absent after scanner retirement', async () => {
  const service = await serviceAt(),
    record = {
      ...checkIn,
      status: 'completed',
      recordSource: 'admin-face',
      checkedOutAt: stamp('2026-10-17T03:00:00Z'),
      duringAttendance: { method: 'admin-face', confirmedAt: stamp('2026-10-17T01:00:00Z') },
    };
  const result = snapshot(service, [record]),
    row = result.rows.find((item) => item.studentUid === 'a');
  assert.equal(row.status, 'completed');
  assert.equal(row.arrival, 'Late');
  assert.equal(result.totals.present, 1);
  assert.equal(result.totals.completed, 1);
  assert.equal(result.totals.late, 1);
});

test('restricted exports intersect the selected course with assigned sections and exclude saved outsiders', async () => {
  const service = await serviceAt('2026-10-18T12:00:00Z');
  const selectedEvent = {
    ...event,
    audienceSections: ['2A', '2B'],
    attendanceRoster: { a: '2A', b: '2B', c: '2A' },
  };
  const profiles = [
    ...students.map((s) => ({
      ...s,
      section: selectedEvent.attendanceRoster[s.uid],
      course: s.uid === 'c' ? 'BSA' : 'BS Info Tech',
    })),
    { uid: 'outside', section: '3A', course: 'BS Info Tech', firstName: 'Outside' },
  ];
  const report = snapshot(
    service,
    [{ id: 'outside-record', studentUid: 'outside', section: '3A', status: 'absent' }],
    { event: selectedEvent, students: profiles, filters: { course: 'BS Info Tech' } }
  );
  assert.deepEqual(report.rows.map((row) => row.studentUid).sort(), ['a', 'b']);
  assert.equal(report.event.audience, 'Sections 2A, 2B');
  assert.equal(report.filters.section, '2A, 2B');
  assert.equal(report.filters.course, 'BS Info Tech');
});

test('private report events require a verified roster instead of falling back to every matching profile', async () => {
  const service = await serviceAt();
  assert.throws(
    () =>
      snapshot(service, [], {
        event: { ...event, rosterId: event.id, attendanceRoster: undefined },
      }),
    /roster to be verified/
  );
});

test('report repository verifies the private roster revision and disposes its listener', async () => {
  const watches = [];
  let stops = 0;
  const { AttendanceReportRepository } = await isolated(
    'assets/js/controllers/reports/AttendanceReportRepository.js',
    {
      onSnapshot: (reference, options, receive) => {
        watches.push({ reference, receive });
        return () => stops++;
      },
    }
  );
  const updates = [];
  const repository = new AttendanceReportRepository({});
  const stop = repository.watch(
    event.id,
    [event.id],
    (update) => updates.push(update),
    (error) => {
      throw error;
    }
  );
  const meta = { fromCache: false, hasPendingWrites: false };
  watches[0].receive({
    exists: () => true,
    id: event.id,
    data: () => ({ ...event, attendanceRoster: undefined, rosterId: event.id, rosterVersion: 2 }),
    metadata: meta,
  });
  assert.equal(updates.at(-1).verified, false);
  assert.equal(watches.length, 3);
  const roster = { eventId: event.id, rosterVersion: 1, attendanceRoster: { a: '2A' } };
  watches[2].receive({ exists: () => true, data: () => roster, metadata: meta });
  assert.equal(updates.at(-1).verified, false);
  roster.rosterVersion = 2;
  watches[2].receive({ exists: () => true, data: () => roster, metadata: meta });
  assert.equal(updates.at(-1).verified, true);
  assert.equal(updates.at(-1).event.attendanceRoster.a, '2A');
  stop();
  assert.equal(stops, 3);
  const before = updates.length;
  watches[2].receive({ exists: () => true, data: () => roster, metadata: meta });
  assert.equal(updates.length, before);
});

test('selected-section workbook automatically follows the event audience without requiring a course filter', async () => {
  const { AttendanceWorkbookController } =
    await import('../../assets/js/controllers/reports/AttendanceWorkbookController.js');
  const document = element();
  document.body = element();
  document.createElement = element;
  const restricted = { ...event, audienceSections: ['2A', '2B'] };
  let reads = 0;
  const controller = new AttendanceWorkbookController({
    document,
    context: () => ({
      events: [restricted],
      students,
      studentsReady: true,
      filters: { event: event.id },
    }),
    can: () => true,
    online: () => true,
    repository: {
      watchSessions: () => {
        reads++;
        return () => {};
      },
    },
    service: await serviceAt(),
  });
  controller.open();
  controller.preview();
  assert.equal(reads, 1);
  assert.equal(controller.saveButton.disabled, true);
  assert.doesNotMatch(controller.status.textContent, /Choose a course/);
  controller.close();
});

test('Excel session heading shows the saved audience and legacy course warning instead of filter controls', async () => {
  const { AttendanceExcelExporter } =
    await import('../../assets/js/controllers/reports/AttendanceExcelExporter.js');
  const service = await serviceAt();
  const report = snapshot(service, [], {
    event: { ...event, audienceSections: ['2A', '2B'] },
    filters: { course: 'BS Info Tech' },
  });
  const parts = excelParts(await new AttendanceExcelExporter().generateSessions([report]));
  const xml = parts.get('xl/worksheets/sheet1.xml');
  assert.match(xml, /Attendance participants: Sections 2A, 2B/);
  assert.match(xml, /Course assignment not confirmed/);
  assert.doesNotMatch(xml, /Course:|Section filter:/);
});

test('reopening exports reuses only recent actor-scoped rosters after server event verification', async () => {
  const watches = [];
  let now = 1000,
    actor = { uid: 'admin' },
    stopped = 0;
  const { AttendanceReportRepository } = await isolated(
    'assets/js/controllers/reports/AttendanceReportRepository.js',
    {
      onSnapshot: (reference, options, receive, fail) => {
        watches.push({ reference, receive, fail });
        return () => stopped++;
      },
    }
  );
  const repository = new AttendanceReportRepository({}, { now: () => now, getActor: () => actor });
  const meta = { fromCache: false, hasPendingWrites: false };
  const selected = { ...event, attendanceRoster: undefined, rosterId: event.id, rosterVersion: 1 };
  const snap = (data, metadata = meta) => ({
    exists: () => true,
    id: event.id,
    data: () => data,
    metadata,
  });
  const updates = [];
  const errors = [];
  let stop = repository.watch(
    event.id,
    [event.id],
    (update) => updates.push(update),
    (error) => errors.push(error)
  );
  watches[0].receive(snap(selected));
  watches[2].receive(snap({ eventId: event.id, rosterVersion: 1, attendanceRoster: { a: '2A' } }));
  assert.equal(updates.at(-1).verified, true);
  stop();
  let start = watches.length;
  stop = repository.watch(
    event.id,
    [event.id],
    (update) => updates.push(update),
    (error) => errors.push(error)
  );
  watches[start].receive(snap(selected, { fromCache: true, hasPendingWrites: false }));
  assert.equal(
    watches.length,
    start + 2,
    'reopening adds event and attendance listeners, no roster read'
  );
  assert.equal(updates.at(-1).verified, false, 'cached event cannot authorize export');
  watches[start].receive(snap(selected));
  assert.equal(updates.at(-1).verified, true);
  const revised = { ...selected, rosterVersion: 2 };
  watches[start].receive(snap(revised));
  assert.equal(watches.length, start + 3);
  assert.equal(updates.at(-1).verified, false);
  watches[start + 2].receive(
    snap({ eventId: event.id, rosterVersion: 2, attendanceRoster: { b: '2B' } })
  );
  assert.equal(updates.at(-1).event.attendanceRoster.b, '2B');
  stop();
  now += 300001;
  start = watches.length;
  stop = repository.watch(
    event.id,
    [event.id],
    (update) => updates.push(update),
    (error) => errors.push(error)
  );
  watches[start].receive(snap(revised));
  assert.equal(watches.length, start + 3, 'expiry requires a roster read');
  watches[start + 2].receive(
    snap({ eventId: event.id, rosterVersion: 2, attendanceRoster: { b: '2B' } })
  );
  stop();
  actor = { uid: 'other-admin' };
  start = watches.length;
  stop = repository.watch(
    event.id,
    [event.id],
    (update) => updates.push(update),
    (error) => errors.push(error)
  );
  watches[start].receive(snap(revised));
  assert.equal(watches.length, start + 3, 'another actor cannot reuse a roster');
  watches[start + 2].receive(
    snap({ eventId: event.id, rosterVersion: 2, attendanceRoster: { b: '2B' } })
  );
  watches[start + 1].fail(Error('permission-denied'));
  assert.equal(repository.rosterCache.size, 0);
  assert.equal(errors.length, 1);
  const before = updates.length;
  watches[start + 2].receive(
    snap({ eventId: event.id, rosterVersion: 2, attendanceRoster: { b: '2B' } })
  );
  assert.equal(updates.length, before, 'failed listeners cannot repopulate the cache');
});

test('saved course audience automatically scopes Excel reports and retains historical course snapshots', async () => {
  const service = await serviceAt('2026-10-18T12:00:00Z');
  const restricted = {
    ...event,
    audienceGroups: { 'BS Info Tech': ['2A', '2B'] },
    audienceSections: ['2A', '2B'],
    attendanceRoster: { a: '2A', b: '2B' },
    rosterCourses: { a: 'BS Info Tech', b: 'BS Info Tech' },
  };
  const profiles = [
    ...students.map((s) => ({
      ...s,
      section: s.uid === 'b' ? '2B' : '2A',
      course: s.uid === 'a' ? 'BSA' : 'BS Info Tech',
    })),
    { uid: 'bsa', course: 'BSA', section: '2A', firstName: 'Outside' },
  ];
  const report = snapshot(
    service,
    [{ id: 'outsider', studentUid: 'bsa', status: 'absent', section: '2A' }],
    { event: restricted, students: profiles }
  );
  assert.deepEqual(report.rows.map((row) => row.studentUid).sort(), ['a', 'b']);
  assert.equal(report.rows.find((row) => row.studentUid === 'a').course, 'BS Info Tech');
  assert.equal(report.event.audience, 'BSIT 2A, 2B');
  assert.match(report.note, /1 saved record/);
  const { AttendanceExcelExporter } =
    await import('../../assets/js/controllers/reports/AttendanceExcelExporter.js');
  const xml = excelParts(await new AttendanceExcelExporter().generateSessions([report])).get(
    'xl/worksheets/sheet1.xml'
  );
  assert.match(xml, /BSIT 2A, 2B/);
  assert.doesNotMatch(xml, />Outside</);
});

test('workbook exports independent saved audiences despite conflicting Attendance Line filters', async () => {
  const { AttendanceWorkbookController } =
    await import('../../assets/js/controllers/reports/AttendanceWorkbookController.js');
  const { AttendanceExcelExporter } =
    await import('../../assets/js/controllers/reports/AttendanceExcelExporter.js');
  const profiles = students.map((student) => ({
    ...student,
    course: student.uid === 'b' ? 'BSA' : 'BS Info Tech',
  }));
  const sessions = [
    {
      ...event,
      id: 'a-it',
      name: 'IT assembly',
      audienceSections: ['2A', '2B'],
      audienceGroups: { 'BS Info Tech': ['2A', '2B'] },
      attendanceRoster: { a: '2A', c: '2B' },
      rosterCourses: { a: 'BS Info Tech', c: 'BS Info Tech' },
    },
    {
      ...event,
      id: 'b-bsa',
      name: 'BSA assembly',
      audienceSections: ['2A'],
      audienceGroups: { BSA: ['2A'] },
      attendanceRoster: { b: '2A' },
      rosterCourses: { b: 'BSA' },
    },
    { ...event, id: 'c-legacy', name: 'Legacy assembly', audienceSections: ['2A', '2B'] },
    {
      ...event,
      id: 'd-all',
      name: 'School assembly',
      audienceSections: [],
      audienceGroups: {},
      rosterCourses: { a: 'BS Info Tech', b: 'BSA', c: 'BS Info Tech' },
    },
  ];
  const document = element(),
    createdTags = [];
  document.body = element();
  document.createElement = (tag) => {
    createdTags.push(tag);
    return element();
  };
  const context = {
    events: sessions,
    students: profiles,
    studentsReady: true,
    filters: { event: 'all', course: 'BSFI', section: '4B', status: 'late', search: 'no match' },
  };
  let receive,
    reads = 0;
  const controller = new AttendanceWorkbookController({
    document,
    context: () => context,
    can: () => true,
    online: () => true,
    repository: {
      watchSessions: (_sessions, _ids, callback) => {
        reads++;
        receive = callback;
        return () => {};
      },
    },
    service: await serviceAt('2026-10-18T12:00:00Z'),
  });
  controller.open();
  assert.equal(
    createdTags.includes('select'),
    false,
    'Excel must not render course or section dropdowns'
  );
  const audienceNotes = controller.dialog.children
    .flatMap((node) => node.children)
    .flatMap((node) => node.children)
    .filter((node) => node.className === 'workbook-session-audience');
  assert.equal(audienceNotes.length, 4);
  assert.match(audienceNotes[2].textContent, /Course assignment not confirmed/);
  assert.doesNotMatch(audienceNotes[3].textContent, /Course assignment not confirmed/);
  for (const choice of controller.checks) choice.input.checked = true;
  controller.preview();
  receive({ kind: 'event', events: sessions, exists: true, verified: true });
  receive({ kind: 'attendance', records: [], verified: true });
  assert.equal(reads, 1, 'Audience display must reuse the existing verified session request');
  assert.equal(Boolean(controller.saveButton.disabled), false, controller.status.textContent);
  assert.deepEqual(
    controller.reports.map((report) => report.rows.map((row) => row.studentUid).sort()),
    [['a', 'c'], ['b'], ['a', 'b', 'c'], ['a', 'b', 'c']]
  );
  assert.deepEqual(
    controller.reports.map((report) => report.event.courseAssignmentConfirmed),
    [true, true, false, true]
  );
  assert.match(
    controller.previewList.children[0].textContent,
    /Attendance participants: BSIT 2A, 2B/
  );
  assert.match(controller.previewList.children[2].textContent, /Course assignment not confirmed/);
  const parts = excelParts(
    await new AttendanceExcelExporter().generateSessions(controller.reports)
  );
  const sheets = [1, 2, 3, 4].map((index) => parts.get(`xl/worksheets/sheet${index}.xml`));
  assert.match(sheets[0], /Attendance participants: BSIT 2A, 2B/);
  assert.match(sheets[1], /Attendance participants: BSA 2A/);
  assert.match(sheets[2], /Sections 2A, 2B · Course assignment not confirmed/);
  assert.match(sheets[3], /Attendance participants: All students &amp; courses/);
  for (const index of [0, 1, 3])
    assert.doesNotMatch(sheets[index], /Course assignment not confirmed/);
  for (const sheet of sheets) assert.doesNotMatch(sheet, /Course:|Section filter:/);
  controller.close();
});
