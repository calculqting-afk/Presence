const test = require('node:test'),
  assert = require('node:assert/strict');
test('retired scanner routes reject old tabs before authentication or any database access', async () => {
  const { handler } = await import('../../workers/admin-api/src/index.js');
  let touched = 0;
  const handle = handler({
    verify: async () => {
      touched++;
      throw Error('must not authenticate');
    },
    gateway: () => {
      touched++;
      throw Error('must not read');
    },
  });
  for (const route of ['roster', 'save']) {
    const response = await handle(
      new Request('https://worker.test/v1/admin/face-live/' + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer old-scanner-token' },
        body: '{}',
      }),
      { FACE_LIVE_ENABLED: 'true' }
    );
    assert.equal(response.status, 404);
  }
  assert.equal(touched, 0);
});
test('retiring the scanner leaves enrollment and QR endpoints available for normal authentication', async () => {
  const { handler } = await import('../../workers/admin-api/src/index.js'),
    handle = handler();
  for (const path of [
    '/v1/face-enrollment',
    '/v1/student/attendance-qr',
    '/v1/admin/attendance-qr/preview',
    '/v1/student/attendance-location',
    '/v1/admin/during-attendance',
  ]) {
    const result = await handle(
      new Request('https://worker.test' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }),
      {}
    );
    assert.equal(result.status, 401, path);
  }
});
