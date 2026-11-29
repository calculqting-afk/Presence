// Versioned independently of the existing photo-registration flag and attendance.
export const FACE_MODEL = 'human-3.3.6-faceres-1024-v1';
export const FACE_CONSENT = 'face-template-2026-11-29';
export function validFaceEmbedding(value) {
  return Array.isArray(value) && value.length === 1024
    && value.every(number => Number.isFinite(number) && Math.abs(number) <= 100)
    && value.some(number => Math.abs(number) > 0.000001);
}
export function assessFace(result, width, height, { live = true } = {}) {
  const faces = result?.face || [];
  if (faces.length !== 1) return { ready: false, message: faces.length ? 'One person at a time.' : 'Position your face in the camera.' };
  const face = faces[0], [x, y, w, h] = face.box || [];
  if (!(width > 0 && height > 0) || ![x,y,w,h].every(Number.isFinite)) return { ready:false,message:'Waiting for a clear camera frame…' };
  if (Math.min(w,h) < 160) return { ready:false,message:'Move a little closer to the camera.' };
  if (w / width > .85 || h / height > .9 || x < 0 || y < 0 || x+w > width || y+h > height) return { ready:false,message:'Move back slightly and keep your full face centered.' };
  if (!(face.faceScore >= .8 && face.boxScore >= .8)) return { ready: false, message: 'Improve lighting and hold still.' };
  if (!validFaceEmbedding(face.embedding)) return { ready: false, message: 'Reading facial features…' };
  if (live && !(face.real >= .7 && face.live >= .7)) return { ready: false, message: 'Unable to confirm a live face. Use the camera directly in good lighting.' };
  return { ready: true, message: 'Face checks passed.', face };
}

// An ordered movement challenge supplements the small liveness models. It is
// a client-side academic check, never a server attestation of physical identity.
export class FaceCaptureChallenge {
  constructor({ direction = Math.random() < .5 ? -1 : 1, now = Date.now } = {}) {
    Object.assign(this, { direction, now }); this.reset();
  }
  reset() { this.step = 0; this.stable = 0; this.completedAt = 0; this.lastAt = 0; }
  update(assessment) {
    const now = this.now();
    if (!assessment.ready || (this.lastAt && now-this.lastAt > 2000)) this.reset();
    if (!assessment.ready) return assessment;
    this.lastAt = now;
    const yaw = assessment.face.rotation?.angle?.yaw;
    if (!Number.isFinite(yaw)) { this.reset(); return { ready:false, message:'Face the camera clearly.' }; }
    if (this.step === 0) {
      this.stable = Math.abs(yaw) < .18 ? this.stable+1 : 0;
      if (this.stable >= 3) { this.step=1; this.stable=0; }
    } else if (this.step === 1) {
      if (yaw*this.direction > .22) { this.step=2; this.stable=0; }
    } else if (this.step === 2) {
      this.stable = Math.abs(yaw) < .18 ? this.stable+1 : 0;
      if (this.stable >= 3) { this.step=3; this.completedAt=now; }
    }
    return { ready:this.step===3, face:assessment.face, message:this.step===0 ? 'Look straight at the camera and hold still.'
      : this.step===1 ? `Turn your head slightly ${this.direction===1?'left':'right'}.`
        : this.step===2 ? 'Look straight at the camera again.' : 'Ready to capture.' };
  }
}
