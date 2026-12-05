// Runs only against the isolated demo database, never production accounts.
const assert = require('node:assert/strict');
const host = process.env.FIRESTORE_EMULATOR_HOST,
  project = 'demo-presence-audience';
if (!/^127\.0\.0\.1:\d+$/.test(host || '')) throw Error('Local Firestore emulator required');
const base = `http://${host}/v1/projects/${project}/databases/(default)/documents`;
const token = (uid) =>
  [
    Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
    Buffer.from(
      JSON.stringify({
        sub: uid,
        user_id: uid,
        email: uid + '@example.test',
        aud: project,
        iss: `https://securetoken.google.com/${project}`,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
        auth_time: Math.floor(Date.now() / 1000),
        firebase: { sign_in_provider: 'password' },
      })
    ).toString('base64url'),
    '',
  ].join('.');
const fields = (data) =>
  Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      typeof value === 'boolean' ? { booleanValue: value } : { stringValue: value },
    ])
  );
async function write(path, data, uid = 'owner', method = 'PATCH') {
  const response = await fetch(base + '/' + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + (uid === 'owner' ? 'owner' : token(uid)),
      'Content-Type': 'application/json',
    },
    ...(method === 'DELETE' ? {} : { body: JSON.stringify({ fields: fields(data) }) }),
  });
  await response.body?.cancel();
  return response.status;
}
async function read(path, uid) {
  const response = await fetch(base + '/' + path, {
    headers: { Authorization: 'Bearer ' + token(uid) },
  });
  await response.body?.cancel();
  return response.status;
}
(async () => {
  for (const [uid, role] of [
    ['facestudent', 'student'],
    ['facehead', 'head_admin'],
    ['facemanager', 'student_manager'],
    ['faceattendance', 'attendance_admin'],
  ])
    assert.equal(await write('students/' + uid, { uid, accountId: uid, role, active: true }), 200);
  assert.equal(
    await write('faceRegistrations/facestudent', { registered: true, driveFileId: 'original' }),
    200
  );
  assert.equal(
    await write('faceTemplates/facestudent', {
      studentUid: 'facestudent',
      driveFileId: 'original',
      status: 'pending',
      model: 'test',
    }),
    200
  );
  assert.equal(
    await write('faceEnrollmentReviews/test', { studentUid: 'facestudent', status: 'approved' }),
    200
  );
  for (const uid of ['facestudent', 'facehead', 'facemanager', 'faceattendance']) {
    assert.equal(
      await read('faceTemplates/facestudent', uid),
      403,
      'templates never download through client SDK'
    );
    assert.equal(
      await write('faceTemplates/facestudent', { status: 'approved' }, uid),
      403,
      'clients cannot approve/write templates'
    );
    assert.equal(
      await write('faceEnrollmentReviews/test', { status: 'declined' }, uid),
      403,
      'audits immutable from client'
    );
    assert.equal(await write('faceEnrollmentReviews/test', {}, uid, 'DELETE'), 403);
  }
  assert.equal(
    await read('faceRegistrations/facestudent', 'facestudent'),
    200,
    'legacy registration remains readable'
  );
  assert.equal(await read('faceEnrollmentReviews/test', 'facestudent'), 403);
  assert.equal(await read('faceEnrollmentReviews/test', 'faceattendance'), 403);
  assert.equal(await read('faceEnrollmentReviews/test', 'facehead'), 200);
  assert.equal(await read('faceEnrollmentReviews/test', 'facemanager'), 200);
  assert.equal(await write('faceTemplates/facestudent', {}, 'facestudent', 'DELETE'), 403);
  assert.equal(await write('faceTemplates/facestudent', {}, 'faceattendance', 'DELETE'), 403);
  assert.equal(
    await write('faceTemplates/facestudent', {}, 'facemanager', 'DELETE'),
    200,
    'authorized reset can invalidate template'
  );
  console.log(
    'Face enrollment emulator: private templates, protected review history, reset permissions and legacy registration verified.'
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
