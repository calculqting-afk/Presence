// Camera-only guidance. Existing registered photos keep their current policy.
export function assessLighting(pixels) {
  if (!pixels?.length || pixels.length % 4)
    return {
      ready: false,
      label: 'Checking lighting',
      message: 'Waiting for a clear camera frame…',
    };
  let dark = 0,
    bright = 0,
    left = 0,
    right = 0;
  const levels = [];
  const count = pixels.length / 4,
    side = Math.sqrt(count);
  for (let n = 0; n < count; n++) {
    const i = n * 4,
      value = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
    levels.push(value);
    if (value < 30) dark++;
    if (value > 245) bright++;
    if (n % side < side / 2) left += value;
    else right += value;
  }
  // Absolute average brightness alone rejects visible faces with natural shadows.
  // Block mostly crushed or clipped images; let detection confidence judge detail.
  levels.sort((a, b) => a - b);
  const p75 = levels[Math.floor((count - 1) * 0.75)],
    p90 = levels[Math.floor((count - 1) * 0.9)];
  if ((p75 < 45 && p90 < 65) || dark / count > 0.75)
    return {
      ready: false,
      label: 'Too dark',
      message:
        'The camera image is mostly dark. Face a light source so facial details are visible.',
    };
  if (bright / count > 0.4)
    return {
      ready: false,
      label: 'Too bright',
      message: 'The camera image has too much glare. Move away from direct light.',
    };
  if (Math.abs(left - right) / (count / 2) > 75)
    return {
      ready: true,
      label: 'Usable · Side light',
      message: 'Lighting is usable. More even light may improve the photo.',
    };
  return { ready: true, label: 'Good lighting', message: 'Lighting looks good.' };
}

export function cameraLighting(document, input, face) {
  const width = input.videoWidth || input.width,
    height = input.videoHeight || input.height;
  if (!(width > 0 && height > 0)) return assessLighting(null);
  const box = face?.box || [width * 0.3, height * 0.2, width * 0.4, height * 0.6];
  const [x, y, w, h] = box;
  // Sample the central mid-face, excluding most hair, beard, and background.
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(
      input,
      Math.max(0, x + w * 0.2),
      Math.max(0, y + h * 0.3),
      Math.min(w * 0.6, width),
      Math.min(h * 0.5, height),
      0,
      0,
      32,
      32
    );
    return assessLighting(ctx.getImageData(0, 0, 32, 32).data);
  } catch {
    return {
      ready: false,
      label: 'Lighting unavailable',
      message: 'Could not check the camera image. Restart camera checks.',
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function assessAlignment(face, width, height, { turning = false } = {}) {
  if (!face)
    return { ready: false, label: 'No face yet', message: 'Place your face inside the oval.' };
  const [x, y, w, h] = face.box || [];
  if (![x, y, w, h, width, height].every(Number.isFinite) || !(width > 0 && height > 0))
    return { ready: false, label: 'Finding face', message: 'Keep your face inside the oval.' };
  if (
    Math.abs((x + w / 2) / width - 0.5) > (turning ? 0.22 : 0.13) ||
    Math.abs((y + h / 2) / height - 0.48) > 0.15
  )
    return {
      ready: false,
      label: 'Center your face',
      message: 'Move your face to the center of the oval.',
    };
  if (w / width < 0.27 || h / height < 0.38)
    return {
      ready: false,
      label: 'Move closer',
      message: 'Move closer until your face fills the oval.',
    };
  if (w / width > 0.65 || h / height > 0.84)
    return {
      ready: false,
      label: 'Move back',
      message: 'Move back slightly to fit your full face inside the oval.',
    };
  return { ready: true, label: 'Face positioned', message: 'Keep your face inside the oval.' };
}

// A final portrait must face forward, even after the movement task is complete.
export function assessCaptureAngle(face) {
  const { yaw, pitch, roll } = face?.rotation?.angle || {};
  if (![yaw, pitch, roll].every(Number.isFinite))
    return {
      ready: false,
      message: 'Look straight at the camera so your face angle can be checked.',
    };
  if (Math.abs(yaw) > 0.18)
    return { ready: false, message: 'Face forward and look directly at the camera lens.' };
  if (Math.abs(pitch) > 0.3)
    return { ready: false, message: 'Bring the camera to eye level and look into the lens.' };
  if (Math.abs(roll) > 0.3)
    return { ready: false, message: 'Keep your head upright without tilting sideways.' };
  return { ready: true, message: 'Face angle ready.' };
}
