// Versioned independently of the existing photo-registration flag and attendance.
export function assessFace(result, width, height, { live = true } = {}) {
  const faces = result?.face || [];
  if (faces.length !== 1)
    return {
      ready: false,
      message: faces.length ? 'One person at a time.' : 'Position your face in the camera.',
    };
  const face = faces[0],
    [x, y, w, h] = face.box || [];
  if (!(width > 0 && height > 0) || ![x, y, w, h].every(Number.isFinite))
    return { ready: false, message: 'Waiting for a clear camera frame…' };
  if (Math.min(w, h) < 160) return { ready: false, message: 'Move a little closer to the camera.' };
  if (w / width > 0.85 || h / height > 0.9 || x < 0 || y < 0 || x + w > width || y + h > height)
    return { ready: false, message: 'Move back slightly and keep your full face centered.' };
  if (!(face.faceScore >= 0.8 && face.boxScore >= 0.8))
    return {
      ready: false,
      message:
        'Facial details are not clear enough. Hold still, keep your face visible, and clean the camera lens.',
    };
  if (live && ![face.real, face.live].every(Number.isFinite))
    return {
      ready: false,
      message: 'Live check did not return a clear result. Retry camera checks.',
    };
  if (live && face.real < 0.7)
    return {
      ready: false,
      message:
        'Face authenticity is not confirmed by the model. This is a separate check from lighting. Retry camera checks.',
    };
  if (live && face.live < 0.7)
    return {
      ready: false,
      message:
        'Live-camera check is not confirmed by the model. Lighting alone cannot pass this check. Retry camera checks.',
    };
  return { ready: true, message: 'Face checks passed.', face };
}

// An ordered movement challenge supplements the small liveness models. It is
// a client-side academic check, never a server attestation of physical identity.
export class FaceCaptureChallenge {
  constructor({
    direction = Math.random() < 0.5 ? -1 : 1,
    now = Date.now,
    maxGapMs = 2000,
    stableFrames = 3,
    pauseMs = 1200,
  } = {}) {
    Object.assign(this, { direction, now, maxGapMs, stableFrames, pauseMs });
    this.reset();
  }
  reset() {
    this.step = 0;
    this.stable = 0;
    this.completedAt = 0;
    this.lastAt = 0;
    this.pausedAt = null;
    this.neutralYaw = 0;
    this.neutralTotal = 0;
  }
  progress() {
    return this.step === 3
      ? 85
      : this.step === 2
        ? 60 + Math.floor((this.stable * 20) / this.stableFrames)
        : this.step === 1
          ? 40
          : 10 + Math.floor((this.stable * 25) / this.stableFrames);
  }
  update(assessment) {
    const now = this.now();
    if (!assessment.ready) {
      // Retain completed steps during a bounded quality pause, never after face loss.
      if (assessment.pause === true && this.lastAt && now - this.lastAt <= this.maxGapMs) {
        this.pausedAt ??= now;
        if (now - this.pausedAt <= this.pauseMs)
          return { ...assessment, progress: this.progress(), step: this.step, paused: true };
      }
      this.reset();
      return { ...assessment, progress: 0, step: 0 };
    }
    if (
      (this.lastAt && now - this.lastAt > this.maxGapMs) ||
      (this.pausedAt !== null && now - this.pausedAt > this.pauseMs)
    )
      this.reset();
    this.pausedAt = null;
    this.lastAt = now;
    const yaw = assessment.face.rotation?.angle?.yaw;
    if (!Number.isFinite(yaw)) {
      this.reset();
      return { ready: false, progress: 0, step: 0, message: 'Face the camera clearly.' };
    }
    if (this.step === 0) {
      if (Math.abs(yaw) < 0.18) {
        this.stable++;
        this.neutralTotal += yaw;
      } else {
        this.stable = 0;
        this.neutralTotal = 0;
      }
      if (this.stable >= this.stableFrames) {
        this.neutralYaw = this.neutralTotal / this.stable;
        this.step = 1;
        this.stable = 0;
      }
    } else if (this.step === 1) {
      if ((yaw - this.neutralYaw) * this.direction > 0.22) {
        this.step = 2;
        this.stable = 0;
      }
    } else if (this.step === 2) {
      // Small boundary jitter should not erase an already clear return sample.
      // Only clear forward frames count; a definite turn clears the hold.
      if (Math.abs(yaw) < 0.18) this.stable++;
      else if (Math.abs(yaw) > 0.24) this.stable = 0;
      if (this.stable >= this.stableFrames) {
        this.step = 3;
        this.completedAt = now;
      }
    }
    const roll = assessment.face.rotation?.angle?.roll;
    const tilted = Number.isFinite(roll) && Math.abs(roll) > 0.3;
    const side = this.direction === 1 ? 'left' : 'right';
    const turnPercent = Math.round(
      Math.max(0, Math.min(100, (((yaw - this.neutralYaw) * this.direction) / 0.22) * 100))
    );
    const wrongDirection = this.step === 1 && (yaw - this.neutralYaw) * this.direction < -0.12;
    return {
      ready: this.step === 3,
      progress: this.progress(),
      step: this.step,
      turnPercent,
      face: assessment.face,
      message:
        this.step === 0
          ? 'Look straight at the camera and hold still.'
          : wrongDirection
            ? `Turn the other way — point your nose ${side}.`
            : this.step === 1
              ? tilted
                ? `Keep your head upright. Point your nose slightly ${side}; do not tilt toward your shoulder.`
                : `Turn your head slightly ${side} — point your nose ${side}, keeping your head upright.`
              : this.step === 2
                ? 'Look straight at the camera again.'
                : 'Ready to capture.',
    };
  }
}
