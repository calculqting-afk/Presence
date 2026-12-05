const test = require('node:test'),
  assert = require('node:assert/strict');
const pixels = (value) =>
  Uint8ClampedArray.from({ length: 4096 }, (_, i) =>
    i % 4 === 3 ? 255 : typeof value === 'function' ? value(Math.floor(i / 4) % 32) : value
  );
test('lighting guidance distinguishes dark, overexposed, uneven and usable camera images', async () => {
  const { assessLighting } = await import('../../assets/js/core/accounts/FaceCameraQuality.js');
  assert.equal(assessLighting(pixels(20)).label, 'Too dark');
  assert.equal(assessLighting(pixels(250)).label, 'Too bright');
  assert.equal(assessLighting(pixels((x) => (x < 16 ? 60 : 200))).label, 'Usable · Side light');
  assert.equal(
    assessLighting(pixels((x) => (x < 16 ? 60 : 200))).ready,
    true,
    'side shadows alone should not block registration'
  );
  assert.equal(assessLighting(pixels(130)).ready, true);
  assert.equal(assessLighting(null).ready, false);
});
test('oval guidance rejects missing, small, off-center and oversized faces', async () => {
  const { assessAlignment } = await import('../../assets/js/core/accounts/FaceCameraQuality.js');
  assert.equal(assessAlignment(null, 640, 480).ready, false);
  assert.equal(assessAlignment({ box: [210, 100, 220, 260] }, 640, 480).ready, true);
  assert.equal(assessAlignment({ box: [0, 100, 220, 260] }, 640, 480).label, 'Center your face');
  assert.equal(assessAlignment({ box: [270, 180, 100, 100] }, 640, 480).label, 'Move closer');
  assert.equal(assessAlignment({ box: [100, 20, 440, 420] }, 640, 480).label, 'Move back');
});
test('lighting sampling uses the face region and releases its temporary canvas', async () => {
  const { cameraLighting } = await import('../../assets/js/core/accounts/FaceCameraQuality.js');
  let crop;
  const canvas = {
    getContext: () => ({
      drawImage: (...args) => {
        crop = args;
      },
      getImageData: () => ({ data: pixels(120) }),
    }),
  };
  const result = cameraLighting(
    { createElement: () => canvas },
    { videoWidth: 640, videoHeight: 480 },
    { box: [210, 100, 220, 260] }
  );
  assert.equal(result.ready, true);
  assert.equal(crop[1], 254);
  assert.equal(crop[2], 178);
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
});

test('visible low-average frames pass but mostly crushed or clipped frames remain blocked', async () => {
  const { assessLighting } = await import('../../assets/js/core/accounts/FaceCameraQuality.js');
  assert.equal(assessLighting(pixels(55)).ready, true, 'brightness alone is not facial visibility');
  assert.equal(
    assessLighting(pixels((x) => (x < 20 ? 35 : 105))).ready,
    true,
    'natural shadows with visible facial regions'
  );
  assert.equal(assessLighting(pixels(20)).ready, false);
  assert.equal(
    assessLighting(pixels((x) => (x < 26 ? 10 : 100))).ready,
    false,
    'mostly black image'
  );
  assert.equal(
    assessLighting(pixels((x) => (x < 15 ? 255 : 180))).ready,
    false,
    'large saturated areas'
  );
});

test('camera movement can tolerate slower inference without resetting progress, while missing faces still reset', async () => {
  const { FaceCaptureChallenge } =
    await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  let now = 1000;
  const challenge = new FaceCaptureChallenge({ direction: 1, now: () => now, maxGapMs: 12000 });
  const sample = (yaw) => ({ ready: true, face: { rotation: { angle: { yaw } } } });
  for (let i = 0; i < 3; i++) {
    challenge.update(sample(0));
    now += 4000;
  }
  assert.equal(challenge.step, 1);
  challenge.update(sample(0.3));
  now += 4000;
  for (let i = 0; i < 3; i++) {
    challenge.update(sample(0));
    now += 4000;
  }
  assert.equal(challenge.step, 3);
  challenge.update({ ready: false, message: 'No face' });
  assert.equal(challenge.step, 0);
});

test('progress reflects completed movement and pauses only for brief lighting changes', async () => {
  const { FaceCaptureChallenge } =
    await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  let now = 1000;
  const challenge = new FaceCaptureChallenge({ direction: 1, now: () => now });
  const frame = (yaw) => ({ ready: true, face: { rotation: { angle: { yaw } } } });
  let result = challenge.update(frame(0));
  assert.equal(result.progress, 18);
  now += 250;
  challenge.update(frame(0));
  now += 250;
  result = challenge.update(frame(0));
  assert.equal(result.progress, 40);
  now += 250;
  result = challenge.update({ ready: false, pause: true, message: 'Lighting' });
  assert.equal(result.progress, 40);
  assert.equal(result.paused, true);
  assert.equal(result.ready, false);
  now += 250;
  result = challenge.update(frame(0.3));
  assert.equal(result.progress, 60);
  for (let i = 0; i < 3; i++) {
    now += 250;
    result = challenge.update(frame(0));
  }
  assert.equal(result.progress, 85, 'movement alone must never show completion');
  assert.equal(result.ready, true);
  now += 1300;
  result = challenge.update({ ready: false, pause: true, message: 'Lighting' });
  assert.equal(result.paused, true);
  now += 1201;
  result = challenge.update({ ready: false, pause: true, message: 'Lighting' });
  assert.equal(result.progress, 0, 'sustained poor quality resets');
  challenge.update(frame(0));
  now += 250;
  result = challenge.update({ ready: false, message: 'Face lost' });
  assert.equal(result.progress, 0);
  assert.equal(challenge.step, 0);
});

test('automatic portrait capture requires a known forward-facing and level angle', async () => {
  const { assessCaptureAngle } = await import('../../assets/js/core/accounts/FaceCameraQuality.js');
  const face = (yaw, pitch, roll) => ({ rotation: { angle: { yaw, pitch, roll } } });
  assert.equal(assessCaptureAngle(face(0, 0.1, 0.1)).ready, true);
  for (const value of [
    null,
    face(undefined, 0, 0),
    face(0.3, 0, 0),
    face(0, 0.5, 0),
    face(0, 0, 0.5),
  ])
    assert.equal(assessCaptureAngle(value).ready, false);
});

test('camera completes each hold after two frames and retains completed steps through bounded quality pauses', async () => {
  const { FaceCaptureChallenge } =
    await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  let now = 1000;
  const c = new FaceCaptureChallenge({
    direction: 1,
    now: () => now,
    maxGapMs: 12000,
    stableFrames: 2,
    pauseMs: 5000,
  });
  const frame = (yaw) => ({ ready: true, face: { rotation: { angle: { yaw } } } });
  c.update(frame(0));
  now += 200;
  c.update(frame(0));
  assert.equal(c.step, 1);
  now += 200;
  c.update(frame(0.3));
  assert.equal(c.step, 2);
  now += 200;
  let value = c.update({ ready: false, pause: true, message: 'Center face' });
  assert.equal(value.step, 2);
  assert.equal(value.paused, true);
  now += 3000;
  value = c.update({ ready: false, pause: true, message: 'Lighting' });
  assert.equal(value.step, 2);
  assert.equal(value.ready, false);
  now += 200;
  c.update(frame(0));
  now += 200;
  value = c.update(frame(0));
  assert.equal(value.ready, true);
  assert.equal(c.step, 3);
  now += 200;
  c.update({ ready: false, message: 'Two faces' });
  assert.equal(c.step, 0, 'ambiguous identity resets immediately');
});

test('quality pause expiration requires a fresh movement challenge even if a good frame returns', async () => {
  const { FaceCaptureChallenge } =
    await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  let now = 1000;
  const c = new FaceCaptureChallenge({
    direction: 1,
    now: () => now,
    maxGapMs: 12000,
    stableFrames: 2,
    pauseMs: 5000,
  });
  const frame = { ready: true, face: { rotation: { angle: { yaw: 0 } } } };
  c.update(frame);
  now += 200;
  c.update(frame);
  assert.equal(c.step, 1);
  now += 200;
  c.update({ ready: false, pause: true });
  now += 5001;
  c.update(frame);
  assert.equal(c.step, 0);
});

test('turning allows natural sideways movement, while the final portrait keeps strict centering', async () => {
  const { assessAlignment } = await import('../../assets/js/core/accounts/FaceCameraQuality.js');
  const face = { box: [320, 100, 220, 260] };
  assert.equal(assessAlignment(face, 640, 480).ready, false);
  assert.equal(assessAlignment(face, 640, 480, { turning: true }).ready, true);
});

test('side turn is measured from the starting face angle and a shoulder tilt does not count', async () => {
  const { FaceCaptureChallenge } =
    await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  for (const direction of [-1, 1]) {
    let now = 1000;
    const c = new FaceCaptureChallenge({ direction, stableFrames: 2, now: () => (now += 200) });
    const frame = (yaw, roll = 0) => ({
      ready: true,
      face: { rotation: { angle: { yaw, pitch: 0, roll } } },
    });
    const neutral = -direction * 0.12;
    c.update(frame(neutral));
    c.update(frame(neutral));
    assert.equal(c.step, 1);
    let result = c.update(frame(neutral, 0.5));
    assert.equal(c.step, 1);
    assert.match(result.message, /do not tilt/);
    assert.equal(result.turnPercent, 0);
    result = c.update(frame(neutral + direction * 0.12));
    assert.equal(c.step, 1);
    assert.ok(result.turnPercent > 40 && result.turnPercent < 60);
    result = c.update(frame(neutral + direction * 0.24));
    assert.equal(c.step, 2, 'a modest turn counts without overcoming the camera offset');
    c.update(frame(neutral));
    result = c.update(frame(neutral));
    assert.equal(result.ready, true);
  }
});

test('minor return-angle jitter preserves clear samples and wrong-direction turns receive explicit guidance', async () => {
  const { FaceCaptureChallenge } =
    await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  let now = 1000;
  const c = new FaceCaptureChallenge({ direction: 1, stableFrames: 2, now: () => (now += 200) });
  const frame = (yaw) => ({ ready: true, face: { rotation: { angle: { yaw } } } });
  c.update(frame(0));
  c.update(frame(0));
  let result = c.update(frame(-0.2));
  assert.equal(c.step, 1);
  assert.match(result.message, /other way/);
  c.update(frame(0.3));
  assert.equal(c.step, 2);
  c.update(frame(0.1));
  c.update(frame(0.2));
  assert.equal(c.stable, 1, 'borderline jitter neither counts nor erases a clear forward sample');
  result = c.update(frame(0.1));
  assert.equal(result.ready, true);
});
