const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
globalThis.crypto ||= webcrypto;
const operationId = '11111111-1111-4111-8111-111111111111';
test('browser fetch keeps its global receiver for reset and password completion', async () => {
  const { PasswordResetApi } =
    await import('../../assets/js/controllers/accounts/PasswordResetApi.js');
  const originalFetch = globalThis.fetch,
    calls = [];
  try {
    globalThis.fetch = async function (url, options) {
      assert.equal(this, globalThis, 'Browser fetch requires the Window receiver');
      calls.push({ url, options });
      return Response.json({ ok: true });
    };
    const api = new PasswordResetApi();
    const user = {
      getIdToken: async (force) => {
        assert.equal(force, true);
        return 'test-token';
      },
    };
    await api.reset(user, 'student', 'Testing reset');
    await api.complete(user, 'New-personal-password');
    await api.completeFirstLogin(user, 'First-personal-password');
    assert.equal(calls.length, 3);
    assert.ok(calls[0].url.endsWith('/v1/admin/password-reset'));
    assert.ok(calls[1].url.endsWith('/v1/student/password-change'));
    assert.ok(calls[2].url.endsWith('/v1/student/first-login-password'));
    assert.equal(calls[0].options.headers.Authorization, 'Bearer test-token');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test('session calls reuse SDK-managed tokens without weakening the reset default', async () => {
  const { PasswordResetApi } =
    await import('../../assets/js/controllers/accounts/PasswordResetApi.js');
  const refreshes = [];
  const user = {
    getIdToken: async (force) => {
      refreshes.push(force);
      return 'opaque-test-token';
    },
  };
  const api = new PasswordResetApi({ fetcher: async () => Response.json({ ok: true }) });
  await api.call('/v1/session/status', user, {}, { forceRefresh: false });
  await api.reset(user, 'student', 'Verified request');
  assert.deepEqual(refreshes, [false, true]);
});

test('API preserves bounded server retry timing only for rate-limit responses', async () => {
  const { PasswordResetApi } =
    await import('../../assets/js/controllers/accounts/PasswordResetApi.js');
  const user = { getIdToken: async () => 'test-token' };
  const api = new PasswordResetApi({
    fetcher: async () => Response.json({ error: 'Wait', retryAfterSeconds: 125 }, { status: 429 }),
  });
  await assert.rejects(
    api.call('/v1/face-enrollment', user, {}),
    (e) => e.status === 429 && e.retryAfterSeconds === 125
  );
  const denied = new PasswordResetApi({
    fetcher: async () =>
      Response.json({ error: 'Denied', retryAfterSeconds: 125 }, { status: 403 }),
  });
  await assert.rejects(
    denied.call('/v1/face-enrollment', user, {}),
    (e) => e.status === 403 && e.retryAfterSeconds === undefined
  );
});

test('Firebase gateway keeps the runtime fetch receiver for server requests', async () => {
  const { FirebaseGateway } = await import('../../workers/admin-api/src/firebase.js');
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async function () {
      assert.equal(this, globalThis, 'Worker fetch requires its global receiver');
      return Response.json({ users: [{ localId: 'student' }] });
    };
    const gateway = new FirebaseGateway(
      JSON.stringify({
        project_id: 'presence-a873f',
        client_email: 'presence-password-reset@presence-a873f.iam.gserviceaccount.com',
      })
    );
    gateway.access = async () => 'test-access-token';
    assert.equal((await gateway.user('student')).localId, 'student');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
async function fixture() {
  const { ResetService } = await import('../../workers/admin-api/src/service.js');
  let now = Date.parse('2026-10-27T08:00:00Z'),
    failPassword = false,
    failFinalize = false;
  const store = new Map([
    ['students/head', { active: true, role: 'head_admin', firstName: 'Head', lastName: 'Admin' }],
    ['students/manager', { active: true, role: 'student_manager' }],
    [
      'students/student',
      {
        active: true,
        role: 'student',
        accountId: 's',
        authEmail: 's@students.presence.local',
        birthday: '2005-01-01',
      },
    ],
  ]);
  const users = new Map(
    ['head', 'student', 'manager'].map((uid) => [
      uid,
      {
        localId: uid,
        email: uid === 'student' ? 's@students.presence.local' : uid + '@example.test',
        validSince: '0',
      },
    ])
  );
  const passwords = [];
  const db = {
    user: async (uid) => users.get(uid),
    write: (path, data, options = {}) => ({ path, data, options }),
    password: async (uid, value, validSince) => {
      if (failPassword) throw Error('SECRET upstream error');
      passwords.push({ uid, value });
      users.get(uid).validSince = String(validSince);
    },
    transaction: async (fn) => {
      const writes = await fn(async (path) => structuredClone(store.get(path) || null));
      if (failFinalize && writes.some((w) => w.data.state === 'ready')) throw Error('network');
      for (const { path, data, options } of writes) {
        if (options.exists === false && store.has(path)) throw Error('conflict');
        store.set(path, { ...(options.merge ? store.get(path) : {}), ...data });
      }
    },
  };
  const service = new ResetService(db, () => now),
    claims = (uid) => ({ sub: uid, auth_time: Math.floor(now / 1000) });
  return {
    service,
    db,
    store,
    users,
    passwords,
    claims,
    advance(ms) {
      now += ms;
    },
    failPassword() {
      failPassword = true;
    },
    failFinalize() {
      failFinalize = true;
    },
    body: { studentUid: 'student', operationId, reason: 'Student forgot password' },
  };
}

test('Super Admin authority requires both signed claim and current Auth claim, independent of UID', async () => {
  const { isSuperAuthority, authHasSuperAdmin } =
    await import('../../workers/admin-api/src/service.js');
  assert.equal(
    isSuperAuthority(
      { sub: 'any-server-assigned-uid', superAdmin: true },
      { customAttributes: '{"superAdmin":true}' }
    ),
    true
  );
  assert.equal(
    isSuperAuthority({ sub: '8uEjAk72BLWKjvnQJEatBdeVAi02' }, { customAttributes: '{}' }),
    false
  );
  assert.equal(isSuperAuthority({ superAdmin: true }, { customAttributes: '{}' }), false);
  assert.equal(isSuperAuthority({}, { customAttributes: '{"superAdmin":true}' }), false);
  assert.equal(authHasSuperAdmin({ customAttributes: '{"superAdmin":"true"}' }), false);
  assert.equal(authHasSuperAdmin({ customAttributes: 'invalid' }), false);
  const f = await fixture();
  f.users.set('new-super-admin', {
    localId: 'new-super-admin',
    validSince: '0',
    customAttributes: '{"superAdmin":true}',
  });
  await f.service.reset({ ...f.claims('new-super-admin'), superAdmin: true }, f.body);
  const denied = await fixture();
  denied.users.set('8uEjAk72BLWKjvnQJEatBdeVAi02', {
    localId: '8uEjAk72BLWKjvnQJEatBdeVAi02',
    validSince: '0',
  });
  await assert.rejects(
    denied.service.reset(denied.claims('8uEjAk72BLWKjvnQJEatBdeVAi02'), denied.body),
    /Only Super Admin/
  );
});
test('admin reset creates locked profile and password-free audit, then protected completion releases it', async () => {
  const f = await fixture(),
    result = await f.service.reset(f.claims('head'), f.body);
  assert.ok(result.temporaryPassword.length >= 24);
  assert.equal(f.store.get('students/student').passwordResetRequired, true);
  assert.equal(f.store.get('students/student').mustChangePassword, true);
  const saved = JSON.stringify([...f.store]);
  assert.ok(!saved.includes(result.temporaryPassword));
  assert.ok(saved.includes('Head Admin'));
  await assert.rejects(
    f.service.complete(f.claims('student'), { newPassword: 'Personal!password123' }),
    /Sign in again/
  );
  f.advance(2000);
  await assert.rejects(
    f.service.complete(f.claims('student'), { newPassword: result.temporaryPassword }),
    /different/
  );
  await assert.rejects(
    f.service.complete(f.claims('student'), { newPassword: '01012005' }),
    /birthday/
  );
  await assert.rejects(f.service.complete(f.claims('student'), { newPassword: 'short' }), /8–128/);
  f.advance(2000);
  const changed = await f.service.complete(f.claims('student'), {
    newPassword: 'Personal!password123',
  });
  assert.equal(f.store.get('students/student').passwordResetRequired, false);
  assert.equal(f.store.get('students/student').mustChangePassword, false);
  assert.equal(f.store.get('passwordResets/student').state, 'resolved');
  assert.equal(
    f.store.get('auditLogs/password-reset_' + operationId).status,
    'student-changed-password'
  );
  assert.ok(changed.signInAfter > f.store.get('students/student').passwordResetValidAfter);
  assert.ok(!JSON.stringify([...f.store]).includes('Personal!password123'));
});
test('reset denies ordinary students/managers, stale/disabled tokens, privileged targets and mismatched logins', async () => {
  for (const uid of ['student', 'manager']) {
    const f = await fixture();
    await assert.rejects(f.service.reset(f.claims(uid), f.body), /Only/);
    assert.equal(f.passwords.length, 0);
  }
  const f = await fixture();
  await assert.rejects(f.service.reset({ ...f.claims('head'), auth_time: 1 }, f.body), /Confirm/);
  f.users.get('head').validSince = String(f.claims('head').auth_time + 1);
  await assert.rejects(f.service.reset(f.claims('head'), f.body), /Sign in/);
  f.users.get('head').validSince = '0';
  f.store.get('students/student').role = 'attendance_admin';
  await assert.rejects(f.service.reset(f.claims('head'), f.body), /ordinary/);
  f.store.get('students/student').role = 'student';
  f.users.get('student').email = 'wrong@example.test';
  await assert.rejects(f.service.reset(f.claims('head'), f.body), /matching/);
  f.users.get('student').disabled = true;
  await assert.rejects(f.service.reset(f.claims('head'), f.body), /active/);
});
test('reset replay, concurrent lease, actor rate limit and uncertain failures never return a password or unlock', async () => {
  let f = await fixture();
  await f.service.reset(f.claims('head'), f.body);
  await assert.rejects(f.service.reset(f.claims('head'), f.body), /already/);
  await assert.rejects(
    f.service.reset(f.claims('head'), { ...f.body, operationId: crypto.randomUUID() }),
    /minute/
  );
  f = await fixture();
  f.failPassword();
  await assert.rejects(f.service.reset(f.claims('head'), f.body), /unconfirmed/);
  assert.equal(f.store.get('students/student').passwordResetRequired, true);
  await assert.rejects(
    f.service.reset(f.claims('head'), { ...f.body, operationId: crypto.randomUUID() }),
    /in progress/
  );
  f = await fixture();
  f.failFinalize();
  await assert.rejects(f.service.reset(f.claims('head'), f.body), /unconfirmed/);
  assert.equal(f.passwords.length, 1);
  assert.equal(f.store.get('students/student').passwordResetRequired, true);
  f = await fixture();
  f.store.set('passwordResetLimits/head', {
    windowStart: Date.parse('2026-10-27T08:00:00Z'),
    count: 5,
  });
  await assert.rejects(f.service.reset(f.claims('head'), f.body), /limit/);
});

test('temporary passwords expire after thirty minutes and a server job invalidates the credential without unlocking attendance', async () => {
  const f = await fixture(),
    result = await f.service.reset(f.claims('head'), f.body);
  assert.equal(Date.parse(result.expiresAt), Date.parse('2026-10-27T08:00:00Z') + 30 * 60000);
  f.advance(30 * 60000);
  await assert.rejects(
    f.service.complete(f.claims('student'), { newPassword: 'Personal!password123' }),
    /expired/
  );
  const oldCount = f.passwords.length;
  assert.equal(await f.service.expire('student'), true);
  assert.equal(f.passwords.length, oldCount + 1);
  assert.notEqual(f.passwords.at(-1).value, result.temporaryPassword);
  assert.equal(f.store.get('passwordResets/student').state, 'expired');
  assert.equal(f.store.get('students/student').passwordResetRequired, true);
  assert.equal(await f.service.expire('student'), false);
});

test('expiry cleanup skips fresh, leased and completed reset operations', async () => {
  const f = await fixture();
  await f.service.reset(f.claims('head'), f.body);
  assert.equal(await f.service.expire('student'), false);
  f.advance(30 * 60000);
  f.store.get('passwordResets/student').leaseUntil = Date.parse('2026-10-27T09:00:00Z');
  assert.equal(await f.service.expire('student'), false);
  assert.equal(f.passwords.length, 1);
  const completed = await fixture();
  await completed.service.reset(completed.claims('head'), completed.body);
  completed.advance(2000);
  await completed.service.complete(completed.claims('student'), {
    newPassword: 'Personal!password123',
  });
  completed.advance(31 * 60000);
  assert.equal(await completed.service.expire('student'), false);
  assert.equal(completed.passwords.at(-1).value, 'Personal!password123');
});
test('Worker is fail-closed, restricts origins, validates JSON size and never exposes internal errors', async () => {
  const { handler } = await import('../../workers/admin-api/src/index.js');
  let called = 0;
  const run = handler({
    verify: async () => {
      called++;
      throw Error('PRIVATE KEY SECRET');
    },
  });
  const env = {
    RESET_ENABLED: 'true',
    ALLOWED_ORIGINS: 'https://localhost',
    FIREBASE_SERVICE_ACCOUNT: 'secret',
  };
  const request = (headers = {}, body = '{}') =>
    new Request('https://worker.test/v1/admin/password-reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });
  assert.equal((await run(request(), env)).status, 401);
  assert.equal(called, 0);
  assert.equal(
    (await run(request({ Origin: 'https://evil.test', Authorization: 'Bearer x' }), env)).status,
    403
  );
  const error = await run(request({ Origin: 'https://localhost', Authorization: 'Bearer x' }), env);
  assert.equal(error.status, 503);
  assert.equal(error.headers.get('Cache-Control'), 'no-store');
  assert.ok(!(await error.text()).includes('PRIVATE'));
  assert.equal(
    (await run(request({ Authorization: 'Bearer x' }, 'x'.repeat(4097)), env)).status,
    413
  );
  assert.equal((await run(request({ Authorization: 'Bearer x' }, 'bad'), env)).status, 400);
  assert.equal((await run(request(), { ...env, RESET_ENABLED: 'false' })).status, 503);
});
test('Firebase token verifier checks RSA signature, project, expiry and key ID', async () => {
  const { verifyToken } = await import('../../workers/admin-api/src/firebase.js');
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  jwk.kid = 'reset-test-key';
  const now = Date.now(),
    claims = {
      sub: 'student',
      aud: 'presence-a873f',
      iss: 'https://securetoken.google.com/presence-a873f',
      iat: Math.floor(now / 1000),
      auth_time: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 3600,
    };
  const encode = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const sign = async (payload) => {
    const text = encode({ alg: 'RS256', kid: jwk.kid }) + '.' + encode(payload);
    return (
      text +
      '.' +
      Buffer.from(
        await crypto.subtle.sign(
          'RSASSA-PKCS1-v1_5',
          pair.privateKey,
          new TextEncoder().encode(text)
        )
      ).toString('base64url')
    );
  };
  const fetcher = async () => Response.json({ keys: [jwk] });
  assert.equal((await verifyToken(await sign(claims), fetcher, now)).sub, 'student');
  await assert.rejects(
    verifyToken(await sign({ ...claims, aud: 'other-project' }), fetcher, now),
    /Sign in/
  );
  await assert.rejects(verifyToken(await sign({ ...claims, exp: 1 }), fetcher, now), /Sign in/);
  const token = await sign(claims);
  await assert.rejects(
    verifyToken(token.slice(0, token.lastIndexOf('.') + 1) + 'AAAA', fetcher, now),
    /Sign in/
  );
});

test('first-login completion changes Auth server-side before unlocking and never stores the password', async () => {
  const f = await fixture();
  f.store.get('students/student').mustChangePassword = true;
  await assert.rejects(
    f.service.completeFirstLogin(f.claims('student'), { newPassword: '01012005' }),
    /birthday/
  );
  assert.equal(f.passwords.length, 0);
  const result = await f.service.completeFirstLogin(f.claims('student'), {
    newPassword: 'Personal!first-login42',
  });
  assert.equal(f.passwords.length, 1);
  assert.equal(f.store.get('students/student').mustChangePassword, false);
  assert.ok(result.signInAfter > f.store.get('students/student').passwordResetValidAfter);
  assert.ok(!JSON.stringify([...f.store]).includes('Personal!first-login42'));
  f.advance(2000);
  await assert.rejects(
    f.service.completeFirstLogin(f.claims('student'), { newPassword: 'Another!first-login42' }),
    /no first-login/
  );
});

test('first-login completion cannot bypass reset, disabled account, correction lock or concurrent operation', async () => {
  for (const kind of ['reset', 'disabled', 'correction', 'leased']) {
    const f = await fixture();
    f.store.get('students/student').mustChangePassword = true;
    if (kind === 'reset') f.store.get('students/student').passwordResetRequired = true;
    if (kind === 'disabled') f.users.get('student').disabled = true;
    if (kind === 'correction') f.store.set('studentIdCorrectionLocks/student', {});
    if (kind === 'leased')
      f.store.set('passwordResets/student', { leaseUntil: Date.parse('2026-10-27T08:02:00Z') });
    await assert.rejects(
      f.service.completeFirstLogin(f.claims('student'), { newPassword: 'Personal!first-login42' })
    );
    assert.equal(f.passwords.length, 0);
    assert.equal(f.store.get('students/student').mustChangePassword, true);
  }
});

test('uncertain first-login Auth/finalization failure keeps restrictions and supports a later safe retry', async () => {
  for (const failAt of ['auth', 'finalize']) {
    const f = await fixture();
    f.store.get('students/student').mustChangePassword = true;
    if (failAt === 'auth') f.failPassword();
    else {
      const transaction = f.db.transaction;
      f.db.transaction = async (fn) =>
        transaction(async (get) => {
          const writes = await fn(get);
          if (writes.some((w) => w.data.mustChangePassword === false)) throw Error('offline');
          return writes;
        });
    }
    await assert.rejects(
      f.service.completeFirstLogin(f.claims('student'), { newPassword: 'Personal!first-login42' }),
      /unconfirmed/
    );
    assert.equal(f.store.get('students/student').mustChangePassword, true);
    assert.ok(!JSON.stringify([...f.store]).includes('Personal!first-login42'));
    if (failAt === 'finalize') {
      f.advance(121000);
      f.db.transaction = async (fn) => {
        const writes = await fn(async (path) => structuredClone(f.store.get(path) || null));
        for (const { path, data, options } of writes)
          f.store.set(path, { ...(options.merge ? f.store.get(path) : {}), ...data });
      };
      await f.service.completeFirstLogin(f.claims('student'), {
        newPassword: 'Another!first-login42',
      });
      assert.equal(f.store.get('students/student').mustChangePassword, false);
    }
  }
});
