const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs');
const time = Date.parse('2026-11-29T12:00:00Z');
async function fixture() {
  const { FaceEnrollmentService } = await import('../../workers/admin-api/src/face-enrollment.js');
  const store = new Map([
      ['students/student', { active: true, role: 'student' }],
      ['students/manager', { active: true, role: 'student_manager' }],
      ['faceRegistrations/student', { registered: true, driveFileId: 'saved-photo' }],
    ]),
    reads = [],
    writes = [];
  const db = {
    user: async () => ({ disabled: false, validSince: '0' }),
    get: async (path) => {
      reads.push(path);
      return store.get(path) || null;
    },
    write: (...args) => {
      writes.push(args);
      throw Error('photo viewing must not write');
    },
  };
  return {
    store,
    reads,
    writes,
    db,
    claims: { sub: 'student', auth_time: time / 1000 },
    admin: { sub: 'manager', auth_time: time / 1000 },
    service: new FaceEnrollmentService(db, {
      now: () => time,
      reference: async () => 'data:image/jpeg;base64,YWJj',
    }),
  };
}
test('photo status reads registration without loading templates or mutating consent', async () => {
  const f = await fixture();
  f.store.set('faceTemplates/student', { status: 'declined', embedding: [1] });
  assert.deepEqual(await f.service.read(f.claims, {}), { registered: true, fileId: 'saved-photo' });
  assert.equal(
    f.reads.some((p) => p.startsWith('faceTemplates/')),
    false
  );
  assert.equal(f.writes.length, 0);
  assert.equal(f.store.get('faceTemplates/student').status, 'declined');
});
test('private photo access is scoped to the student or student-management role', async () => {
  const f = await fixture();
  assert.equal((await f.service.photo(f.admin, { studentUid: 'student' })).fileId, 'saved-photo');
  await assert.rejects(
    f.service.photo(f.claims, { studentUid: 'other' }),
    /permission|active student/i
  );
  f.store.get('students/student').passwordResetRequired = true;
  await assert.rejects(f.service.read(f.claims, {}));
  assert.equal(f.writes.length, 0);
});
test('retired template submission and review actions are rejected without template writes', async () => {
  const f = await fixture(),
    { handler } = await import('../../workers/admin-api/src/index.js');
  f.store.set('accountSessions/student', { sessionId: 'active' });
  const handle = handler({
      verify: async () => ({ ...f.claims, presenceSession: 'active' }),
      gateway: () => f.db,
    }),
    sql = {
      prepare: () => ({
        bind() {
          return this;
        },
      }),
      batch: async () => [{ results: [{ count: 1 }] }, { results: [{ count: 1 }] }],
    };
  for (const action of ['submit', 'review', 'bulk-candidates', 'bulk-reference', 'bulk-submit']) {
    const result = await handle(
      new Request('https://presence.test/v1/face-enrollment', {
        method: 'POST',
        headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      }),
      { PRESENCE_DB: sql }
    );
    assert.equal(result.status, 400, action);
  }
  assert.equal(f.writes.length, 0);
});
test('photo capture model no longer loads descriptors but retains local quality and live checks', () => {
  const source = fs.readFileSync('assets/js/controllers/accounts/FaceRecognitionEngine.js', 'utf8');
  assert.match(source, /description:\s*\{\s*enabled:\s*false/);
  assert.doesNotMatch(source, /async reference\(/);
  for (const name of ['blazeface', 'facemesh', 'antispoof', 'liveness'])
    assert.ok(fs.existsSync('assets/vendor/human/models/' + name + '.json'));
});
test('Apps Script serves references only with backend secret, authorized UID and matching Drive ownership', () => {
  const vm = require('node:vm'),
    source = fs.readFileSync('docs/deployment/google-apps-script-face-upload.js', 'utf8');
  const context = vm.createContext({
    console: { error() {} },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (text) => ({
        text,
        setMimeType() {
          return this;
        },
      }),
    },
    Utilities: { base64Encode: () => 'YWJj' },
    DriveApp: {
      getFileById: () => ({
        isTrashed: () => false,
        getDescription: () => 'Student UID: student',
        getParents: () => {
          let next = true;
          return {
            hasNext: () => next,
            next: () => {
              next = false;
              return { getId: () => 'folder' };
            },
          };
        },
        getBlob: () => ({ getContentType: () => 'image/jpeg', getBytes: () => [1, 2, 3] }),
      }),
    },
  });
  vm.runInContext(source, context);
  context.verifyFirebaseUser_ = () => ({ localId: 'student' });
  context.getConfig_ = (key) => (key === 'FACE_FOLDER_ID' ? 'folder' : 'server-secret');
  context.canResetFace_ = () => false;
  context.getFaceRegistration_ = () => ({
    fields: { driveFileId: { stringValue: 'saved-photo' } },
  });
  const input = {
    action: 'read-reference',
    idToken: 'token',
    studentUid: 'student',
    fileId: 'saved-photo',
    faceReadSecret: 'server-secret',
  };
  const run = (patch) =>
    JSON.parse(
      context.doPost({ postData: { contents: JSON.stringify({ ...input, ...patch }) } }).text
    );
  assert.equal(run({}).imageDataUrl, 'data:image/jpeg;base64,YWJj');
  for (const patch of [
    { faceReadSecret: 'wrong' },
    { studentUid: 'other' },
    { fileId: 'different' },
  ])
    assert.equal(run(patch).ok, false);
  context.DriveApp.getFileById = () => ({
    isTrashed: () => true,
    getParents: () => ({ hasNext: () => false }),
  });
  assert.equal(run({}).ok, false);
});

test('private-photo bridge distinguishes expired sign-in, access, Drive ownership and temporary failures without leaking raw errors', async () => {
  const { handler } = await import('../../workers/admin-api/src/index.js');
  const cases = [
    ['Invalid Firebase sign-in token.', 401, /Sign-in verification expired/],
    ['Unable to read face registration (403).', 403, /Photo access was denied/],
    ['Photo ownership mismatch.', 409, /Drive folder/],
    ['Registered photo changed.', 409, /registered photo changed/],
    ['Unsupported reference image.', 422, /unsupported format/],
    ['Private server access required.', 503, /configuration/],
    ['secret-photo-url-and-student-data', 503, /Could not open this saved photo/],
  ];
  for (const [error, status, message] of cases) {
    const f = await fixture();
    f.store.set('accountSessions/student', { sessionId: 'active' });
    const claims = { ...f.claims, presenceSession: 'active' };
    const handle = handler({
      verify: async () => claims,
      gateway: () => f.db,
      fetcher: async () => Response.json({ ok: false, error }),
    });
    const result = await handle(
      new Request('https://presence.test/v1/face-enrollment', {
        method: 'POST',
        headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reference' }),
      }),
      {
        PRESENCE_DB: {
          prepare: () => ({
            bind() {
              return this;
            },
          }),
          batch: async () => [{ results: [{ count: 1 }] }, { results: [{ count: 1 }] }],
        },
        FACE_PHOTO_SERVICE_URL: 'https://script.google.com/macros/s/test/exec',
        FACE_REGISTRATION_SECRET: 'configured',
      }
    );
    assert.equal(result.status, status);
    const body = await result.json();
    assert.match(body.error, message);
    assert.equal(body.error.includes('secret-photo-url'), false);
    assert.equal(f.writes.length, 0);
  }
});
