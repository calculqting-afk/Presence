import { SafeError } from './firebase.js';
import { ResetService, isSuperAuthority } from './service.js';

export class FaceEnrollmentService {
  constructor(db, { now = Date.now, reference } = {}) {
    Object.assign(this, { db, now, reference });
  }
  async access(claims, body, recent = false) {
    const actor = await new ResetService(this.db, this.now).authenticate(claims, recent);
    const profile = await this.db.get('students/' + claims.sub);
    const admin =
      isSuperAuthority(claims, actor) ||
      (profile?.active === true && ['head_admin', 'student_manager'].includes(profile.role));
    const uid = body.studentUid || claims.sub;
    if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid))
      throw new SafeError(400, 'Choose a student.');
    if (
      !admin &&
      (uid !== claims.sub ||
        profile?.active !== true ||
        !['student', undefined].includes(profile.role) ||
        profile.mustChangePassword === true ||
        profile.passwordResetRequired === true)
    )
      throw new SafeError(
        403,
        'An active student account or student-management permission is required.'
      );
    return { uid, admin, actor, profile };
  }
  async read(claims, body) {
    const { uid } = await this.access(claims, body);
    const registration = await this.db.get('faceRegistrations/' + uid);
    const current = registration?.registered === true && registration.driveFileId;
    return { registered: Boolean(current), fileId: current ? registration.driveFileId : null };
  }
  async photo(claims, body) {
    const { uid } = await this.access(claims, body);
    const registration = await this.db.get('faceRegistrations/' + uid);
    if (!registration?.registered || !registration.driveFileId)
      throw new SafeError(409, 'Register a photo first.');
    return this.loadPhoto(uid, registration.driveFileId);
  }
  async loadPhoto(uid, fileId) {
    if (!this.reference)
      throw new SafeError(503, 'Private face-photo access is awaiting backend setup.');
    const image = await this.reference(uid, fileId);
    if (
      typeof image !== 'string' ||
      image.length > 1500000 ||
      !/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(image)
    )
      throw new SafeError(
        503,
        'Registered photo could not be retrieved. Ask an administrator to check Drive access.'
      );
    return { image, fileId };
  }
}
