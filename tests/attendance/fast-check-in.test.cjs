const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const load = async () =>
  (
    await import(
      pathToFileURL(path.resolve('assets/js/controllers/attendance/AttendanceSubmissionService.js'))
    )
  ).AttendanceSubmissionService;
const request = () => ({
  reference: { id: 'student_event' },
  payload: { status: 'checked-in' },
  matches: (data) => Boolean(data.checkedInAt),
});
const snapshot = (pending = false) => ({
  exists: () => true,
  metadata: { hasPendingWrites: pending },
  data: () => ({ checkedInAt: { toMillis: () => 123 }, status: 'checked-in' }),
});

test('fast check-in waits for the server acknowledgement without preflight or confirmation reads', async () => {
  const Service = await load();
  let resolveWrite,
    finished = false,
    writes = 0;
  const service = new Service({
    read: () => assert.fail('Unexpected server read'),
    write: () => {
      writes++;
      return new Promise((resolve) => {
        resolveWrite = resolve;
      });
    },
  });
  const pending = service.submitCheckIn(request()).then((result) => {
    finished = true;
    return result;
  });
  await Promise.resolve();
  assert.equal(writes, 1);
  assert.equal(finished, false);
  assert.equal((await service.submitCheckIn(request())).state, 'busy');
  resolveWrite();
  assert.equal((await pending).state, 'acknowledged');
  assert.equal(service.pending.size, 0);
});

test('fast check-in can reuse only a matching non-pending cached snapshot after acknowledgement', async () => {
  const Service = await load();
  const calls = [];
  const saved = snapshot();
  const service = new Service({
    read: () => assert.fail('Unexpected server read'),
    write: async () => calls.push('ack'),
    readAcknowledged: async () => {
      calls.push('cache');
      return saved;
    },
  });
  const result = await service.submitCheckIn(request());
  assert.equal(result.state, 'saved');
  assert.equal(result.snapshot, saved);
  assert.deepEqual(calls, ['ack', 'cache']);
  for (const cache of [
    snapshot(true),
    { exists: () => false },
    { ...snapshot(), data: () => ({ checkedInAt: null }) },
  ]) {
    service.readAcknowledged = async () => cache;
    const acknowledged = await service.submitCheckIn(request());
    assert.equal(acknowledged.state, 'acknowledged');
    assert.equal(acknowledged.snapshot, undefined);
  }
  service.readAcknowledged = async () => {
    throw Error('Cache unavailable');
  };
  assert.equal((await service.submitCheckIn(request())).state, 'acknowledged');
});

test('fast check-in reconciles duplicate or lost-acknowledgement writes with the original record', async () => {
  const Service = await load();
  const original = snapshot();
  for (const code of ['permission-denied', 'unavailable']) {
    const calls = [];
    const service = new Service({
      write: async () => {
        calls.push('write');
        throw Object.assign(Error('Rejected or lost acknowledgement'), { code });
      },
      read: async () => {
        calls.push('reconcile');
        return original;
      },
    });
    const result = await service.submitCheckIn(request());
    assert.equal(result.state, 'existing');
    assert.equal(result.snapshot, original);
    assert.deepEqual(calls, ['write', 'reconcile']);
  }
});

test('fast check-in does not confirm denied writes or ambiguous offline failures', async () => {
  const Service = await load();
  const service = new Service({
    write: async () => {
      throw Object.assign(Error('Not eligible'), { code: 'permission-denied' });
    },
    read: async () => ({ exists: () => false }),
  });
  await assert.rejects(
    service.submitCheckIn(request()),
    (error) => error.code === 'permission-denied' && error.attendanceStage === 'write'
  );
  service.write = async () => {
    throw Object.assign(Error('Disconnected'), { code: 'unavailable' });
  };
  service.read = async () => {
    throw Error('Cannot reconcile');
  };
  assert.equal((await service.submitCheckIn(request())).state, 'unknown');
  assert.equal(service.pending.size, 0);
});

test('fast submission rejects checkout and merge requests while normal submit retains validation and server reads', async () => {
  const Service = await load();
  const calls = [];
  const service = new Service({
    read: async () => {
      calls.push('read');
      return calls.length === 1 ? { exists: () => false } : snapshot();
    },
    write: async () => calls.push('write'),
  });
  await assert.rejects(
    service.submitCheckIn({ ...request(), payload: { status: 'completed' } }),
    /check-in/i
  );
  await assert.rejects(
    service.submitCheckIn({ ...request(), options: { merge: true } }),
    /check-in/i
  );
  const normal = await service.submit({
    ...request(),
    validatePrevious: () => calls.push('validate'),
  });
  assert.equal(normal.state, 'saved');
  assert.deepEqual(calls, ['read', 'validate', 'write', 'read']);
});
