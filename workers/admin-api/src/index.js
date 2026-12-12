import { EventRosterService } from './event-rosters.js';
import { FaceEnrollmentService } from './face-enrollment.js';
import { DeviceSessionService, requireActiveDevice } from './device-session.js';
import { FirebaseGateway, SafeError, verifyToken } from './firebase.js';
import { ResetService } from './service.js';
import { StudentIdService } from './student-id.js';
import { AttendanceSecurityService } from './attendance-security.js';
import { PresenceService, consumeApiBudget } from './presence.js';
import { DirectoryService } from './directory.js';
import { FeatureReadsService } from './feature-reads.js';
import { AttendanceQrService } from './attendance-qr.js';
import { DuringAttendanceService } from './during-attendance.js';

// Only recognized errors become public messages; never forward raw Drive/service data.
function faceReferenceFailure(error) {
  const message = typeof error === 'string' ? error : '';
  if (message === 'Invalid Firebase sign-in token.')
    return new SafeError(
      401,
      'Sign-in verification expired while loading the photo. Sign out and sign in again.'
    );
  if (message === 'Access denied.' || message === 'Unable to read face registration (403).')
    return new SafeError(
      403,
      'Photo access was denied. Sign in again; if it continues, check the deployed access rules.'
    );
  if (message === 'Registered photo changed.')
    return new SafeError(409, 'The registered photo changed. Check this page again.');
  if (message === 'Photo ownership mismatch.')
    return new SafeError(
      409,
      'Saved photo is moved, deleted, or not linked to this student. Check its Drive folder and student UID.'
    );
  if (message === 'Unsupported reference image.')
    return new SafeError(
      422,
      'Saved photo has an unsupported format or is too large. Review this student’s photo.'
    );
  if (
    message === 'Private server access required.' ||
    message.startsWith('Missing Script Property:')
  )
    return new SafeError(503, 'Private photo service configuration needs administrator attention.');
  return new SafeError(
    503,
    'Could not open this saved photo in Google Drive. Retry this student; check the photo’s availability if it continues.'
  );
}
export function handler({
  verify = verifyToken,
  gateway = (secret) => new FirebaseGateway(secret),
  fetcher = fetch,
} = {}) {
  return async (request, env, context) => {
    const origin = request.headers.get('Origin');
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').includes(origin);
    const headers = {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      Vary: 'Origin',
      ...(allowed
        ? {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Authorization, Content-Type',
            'Access-Control-Max-Age': '600',
          }
        : {}),
    };
    const response = (body, status = 200) =>
      new Response(JSON.stringify(body), { status, headers });
    try {
      const url = new URL(request.url);
      if (origin && !allowed) throw new SafeError(403, 'Origin not allowed.');
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (url.pathname === '/health' && request.method === 'GET')
        return response({
          service: 'presence-admin-api',
          superAdminAuthority: 'custom-claim',
          enabled: env.RESET_ENABLED === 'true',
          configured: Boolean(env.FIREBASE_SERVICE_ACCOUNT),
          idCorrectionEnabled: env.ID_CORRECTION_ENABLED === 'true',
          attendanceQrConfigured:
            typeof env.ID_PREVIEW_SECRET === 'string' && env.ID_PREVIEW_SECRET.length >= 32,
          deviceSessions: true,
          locationProofs: true,
          faceConfirmationConfigured: Boolean(env.FACE_REGISTRATION_SECRET),
          temporaryPasswordMinutes: 30,
        });
      const rosterRoute = url.pathname === '/v1/student/event-eligibility';
      const enrollmentRoute = url.pathname === '/v1/face-enrollment';
      const sessionRoute = [
        '/v1/session/status',
        '/v1/session/acquire',
        '/v1/session/release',
      ].includes(url.pathname);
      const duringRoute = ['/v1/admin/during-attendance', '/v1/student/during-attendance'].includes(
        url.pathname
      );
      const presenceRoute = ['/v1/presence/heartbeat', '/v1/admin/presence'].includes(url.pathname);
      const directoryRoute = ['/v1/admin/directory', '/v1/directory/sync'].includes(url.pathname);
      const featureRoute = ['/v1/admin/activity', '/v1/surveys/read'].includes(url.pathname);
      const qrRoute = [
        '/v1/student/attendance-qr',
        '/v1/admin/attendance-qr/preview',
        '/v1/admin/attendance-qr/confirm',
      ].includes(url.pathname);
      const idRoute = [
        '/v1/admin/student-id/status',
        '/v1/admin/student-id/preview',
        '/v1/admin/student-id/confirm',
      ].includes(url.pathname);
      const locationRoute = url.pathname === '/v1/student/attendance-location',
        faceRoute = url.pathname === '/v1/internal/face-registration';
      if (
        (!rosterRoute &&
          !enrollmentRoute &&
          !duringRoute &&
          !qrRoute &&
          !featureRoute &&
          !directoryRoute &&
          !presenceRoute &&
          !sessionRoute &&
          !idRoute &&
          !locationRoute &&
          !faceRoute &&
          ![
            '/v1/admin/password-reset',
            '/v1/student/password-change',
            '/v1/student/first-login-password',
          ].includes(url.pathname)) ||
        url.search
      )
        throw new SafeError(404, 'Not found.');
      if (request.method !== 'POST') throw new SafeError(405, 'POST required.');
      if (
        !rosterRoute &&
        !enrollmentRoute &&
        !duringRoute &&
        !qrRoute &&
        !featureRoute &&
        !directoryRoute &&
        !presenceRoute &&
        !sessionRoute &&
        !locationRoute &&
        !faceRoute &&
        (idRoute ? env.ID_CORRECTION_ENABLED !== 'true' : env.RESET_ENABLED !== 'true')
      )
        throw new SafeError(
          503,
          idRoute
            ? 'Student ID correction is awaiting backend permission setup.'
            : 'Password reset service is not enabled yet.'
        );
      const token = /^Bearer ([^\s]+)$/.exec(request.headers.get('Authorization') || '')?.[1];
      if (!token) throw new SafeError(401, 'Sign in again to continue.');
      if (!(request.headers.get('Content-Type') || '').startsWith('application/json'))
        throw new SafeError(415, 'JSON required.');
      // Bound the stream rather than trusting Content-Length (which may be absent).
      const reader = request.body?.getReader();
      let size = 0,
        chunks = [];
      if (!reader) throw new SafeError(400, 'JSON required.');
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > (enrollmentRoute ? 32768 : 4096)) {
          await reader.cancel();
          throw new SafeError(413, 'Request too large.');
        }
        chunks.push(value);
      }
      const data = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.length;
      }
      let body;
      try {
        body = JSON.parse(new TextDecoder().decode(data));
      } catch {
        throw new SafeError(400, 'Invalid JSON.');
      }
      if (!body || typeof body !== 'object' || Array.isArray(body))
        throw new SafeError(400, 'Invalid request.');
      if (enrollmentRoute && !['read', 'reference'].includes(body.action))
        throw new SafeError(400, 'Template submission and review are no longer available.');
      const claims = await verify(token);
      await consumeApiBudget(
        env.PRESENCE_DB,
        claims.sub,
        url.pathname,
        Date.now(),
        enrollmentRoute ? body.action : undefined
      );
      const presence =
        env.PRESENCE_ENABLED === 'true' && env.PRESENCE_DB
          ? new PresenceService(env.PRESENCE_DB)
          : null;
      if (presenceRoute && !presence)
        throw new SafeError(503, 'Online status is awaiting D1 activation.');
      // Heartbeats need a verified JWT and SQL device authority, not Firestore.
      if (url.pathname === '/v1/presence/heartbeat')
        return response(await presence.heartbeat(claims, body));
      const db = gateway(env.FIREBASE_SERVICE_ACCOUNT);
      if (sessionRoute) {
        const service = new DeviceSessionService(db);
        const result = url.pathname.endsWith('/status')
          ? await service.status(claims)
          : url.pathname.endsWith('/release')
            ? await service.release(claims)
            : await service.acquire(claims, body);
        if (presence && !result.transferRequired) {
          const active = await db.get('accountSessions/' + claims.sub);
          if (active) await presence.syncAuthority(claims.sub, active);
        }
        return response(result);
      }
      await requireActiveDevice(db, claims);
      if (rosterRoute) return response(await new EventRosterService(db).eligibility(claims, body));
      if (enrollmentRoute) {
        const service = new FaceEnrollmentService(db, {
          reference: async (uid, fileId) => {
            const endpoint = env.FACE_PHOTO_SERVICE_URL;
            if (
              !endpoint ||
              !/^https:\/\/script.google.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(endpoint) ||
              !env.FACE_REGISTRATION_SECRET
            )
              throw new SafeError(503, 'Private face-photo access is awaiting backend setup.');
            const remote = await fetcher(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'read-reference',
                studentUid: uid,
                fileId,
                idToken: token,
                faceReadSecret: env.FACE_REGISTRATION_SECRET,
              }),
              signal: AbortSignal.timeout(20000),
            });
            if (!remote.ok)
              throw new SafeError(
                503,
                'Private photo service is temporarily unavailable. Retry this student.'
              );
            let result;
            try {
              result = await remote.json();
            } catch {
              throw new SafeError(
                503,
                'Private photo service returned an unexpected response. Retry this student.'
              );
            }
            if (!result?.ok) throw faceReferenceFailure(result?.error);
            if (result.fileId !== fileId)
              throw new SafeError(
                409,
                'The returned photo does not match this registration. Check this page again.'
              );
            return result.imageDataUrl;
          },
        });
        const actions = { read: 'read', reference: 'photo' };
        if (!Object.hasOwn(actions, body.action))
          throw new SafeError(400, 'Choose a face enrollment action.');
        return response(await service[actions[body.action]](claims, body));
      }
      if (duringRoute) {
        const service = new DuringAttendanceService(db);
        const result = url.pathname.startsWith('/v1/admin/')
          ? await service.configure(claims, body)
          : await service.confirm(claims, body);
        if (url.pathname.startsWith('/v1/student/') && result.saved && env.NOTIFICATIONS) {
          context?.waitUntil(
            Promise.resolve()
              .then(() =>
                env.NOTIFICATIONS.runReceipt(
                  `${claims.sub}_${body.eventId}_during_${body.checkpointId}`
                )
              )
              .catch(() => {})
          );
        }
        return response(result);
      }
      if (qrRoute) {
        const qr = new AttendanceQrService(db, env.ID_PREVIEW_SECRET);
        const result = url.pathname.startsWith('/v1/student/')
          ? await qr.issue(claims, body)
          : await qr.scan(claims, body, url.pathname.endsWith('/confirm'));
        if (
          url.pathname.endsWith('/confirm') &&
          result.receiptId &&
          !result.existing &&
          env.NOTIFICATIONS
        ) {
          const delivery = Promise.resolve()
            .then(() => env.NOTIFICATIONS.runReceipt(result.receiptId))
            .catch(() => {});
          context?.waitUntil(delivery);
        }
        return response(result);
      }
      if (featureRoute) {
        if (env.FEATURE_READS_ENABLED !== 'true' || !env.PRESENCE_DB)
          throw new SafeError(503, 'Feature read models are awaiting activation.');
        const service = new FeatureReadsService(env.PRESENCE_DB, db);
        return response(
          url.pathname.endsWith('/activity')
            ? await service.activity(claims, body)
            : await service.survey(claims, body)
        );
      }
      if (directoryRoute) {
        if (env.DIRECTORY_ENABLED !== 'true' || !env.PRESENCE_DB)
          throw new SafeError(503, 'Directory cache is awaiting activation.');
        const directory = new DirectoryService(env.PRESENCE_DB, db);
        return response(
          url.pathname.endsWith('/sync')
            ? await directory.syncOne(claims, body)
            : await directory.list(claims, body)
        );
      }
      if (url.pathname === '/v1/admin/presence')
        return response(await presence.list(claims, body, db));
      if (locationRoute || faceRoute) {
        const security = new AttendanceSecurityService(db);
        return response(
          locationRoute
            ? await security.location(claims, body)
            : await security.face(
                claims,
                body,
                request.headers.get('X-Presence-Face-Secret'),
                env.FACE_REGISTRATION_SECRET
              )
        );
      }
      if (idRoute) {
        const service = new StudentIdService(db, env.ID_PREVIEW_SECRET);
        return response(
          url.pathname.endsWith('/status')
            ? await service.status(claims, body)
            : url.pathname.endsWith('/preview')
              ? await service.preview(claims, body)
              : await service.execute(claims, body)
        );
      }
      const service = new ResetService(db);
      if (url.pathname === '/v1/student/first-login-password')
        return response(await service.completeFirstLogin(claims, body));
      return response(
        url.pathname.startsWith('/v1/admin/')
          ? await service.reset(claims, body)
          : await service.complete(claims, body)
      );
    } catch (error) {
      const retryAfterSeconds =
        error instanceof SafeError &&
        error.status === 429 &&
        Number.isFinite(error.retryAfterSeconds)
          ? Math.max(1, Math.min(3600, Math.ceil(error.retryAfterSeconds)))
          : null;
      if (retryAfterSeconds) headers['Retry-After'] = String(retryAfterSeconds);
      return response(
        {
          error:
            error instanceof SafeError
              ? error.message
              : 'Presence service is temporarily unavailable.',
          ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
        },
        error instanceof SafeError ? error.status : 503
      );
    }
  };
}
export default {
  fetch: handler(),
  async scheduled(_event, env) {
    if (env.PRESENCE_DB)
      await env.PRESENCE_DB.prepare(
        'DELETE FROM feature_reads WHERE expires_at < ?1 AND lease_until < ?2'
      )
        .bind(Date.now(), Date.now())
        .run();
    if (env.PRESENCE_DB)
      await env.PRESENCE_DB.prepare('DELETE FROM api_budgets WHERE expires_at < ?1')
        .bind(Date.now())
        .run();
    if (env.RESET_ENABLED !== 'true') return;
    const db = new FirebaseGateway(env.FIREBASE_SERVICE_ACCOUNT),
      service = new ResetService(db);
    const uids = await db.expiredResets(Date.now());
    let failed = false;
    for (const uid of uids) {
      try {
        await service.expire(uid);
      } catch {
        failed = true;
      }
    }
    if (failed)
      throw new Error(
        'Some expired password operations need retry. Account restrictions remain active.'
      );
  },
};
