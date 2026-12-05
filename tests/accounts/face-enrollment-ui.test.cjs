const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
async function load(name = 'FaceEnrollmentController') {
  const root = path.resolve(__dirname, '../..'),
    context = vm.createContext({
      console,
      Date,
      Math,
      crypto,
      URL,
      Promise,
      setTimeout,
      clearTimeout,
    });
  const modules = new Map(),
    get = (file) => {
      if (!modules.has(file))
        modules.set(
          file,
          new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { context, identifier: file })
        );
      return modules.get(file);
    };
  const module = get(path.join(root, 'assets/js/controllers/accounts/' + name + '.js'));
  await module.link((specifier, parent) =>
    get(path.resolve(path.dirname(parent.identifier), specifier))
  );
  await module.evaluate();
  return module.namespace[name];
}
function dom() {
  const listeners = new Map(),
    timers = new Map();
  let next = 0;
  const node = () => {
    const children = new Map();
    return {
      hidden: false,
      disabled: false,
      checked: false,
      textContent: '',
      value: '',
      src: '',
      srcObject: null,
      dataset: {},
      style: { setProperty() {} },
      setAttribute() {},
      removeAttribute(name) {
        delete this[name];
      },
      querySelector(key) {
        if (!children.has(key)) children.set(key, node());
        return children.get(key);
      },
      childNodes: [],
      addEventListener() {},
      removeEventListener() {},
      append(...nodes) {
        this.childNodes.push(...nodes);
      },
      replaceChildren(...nodes) {
        this.childNodes = [...nodes];
      },
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
      remove() {
        this.removed = true;
      },
      focus() {},
      videoWidth: 640,
      videoHeight: 480,
      play: async () => {},
      decode: async () => {},
      getContext: () => ({
        translate() {},
        scale() {},
        drawImage() {},
        getImageData: () => ({
          data: Uint8ClampedArray.from({ length: 4096 }, (_, i) => (i % 4 === 3 ? 255 : 120)),
        }),
      }),
      toDataURL: () => 'data:image/jpeg;base64,YWJj',
    };
  };
  const document = {
    hidden: false,
    activeElement: node(),
    body: node(),
    createElement: node,
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type, fn) => {
      if (listeners.get(type) === fn) listeners.delete(type);
    },
  };
  const window = {
    setTimeout: (fn) => {
      timers.set(++next, fn);
      return next;
    },
    clearTimeout: (id) => timers.delete(id),
  };
  return { document, window, listeners, timers };
}
async function fixture(overrides = {}) {
  const Controller = await load(),
    browser = dom(),
    calls = [],
    user = { uid: 'student' };
  const controller = new Controller({
    ...browser,
    getUser: () => user,
    now: () => 10000,
    api: {
      call: async (action, body) => {
        calls.push({ action, body });
        return action === 'read'
          ? { registered: false }
          : action === 'submit'
            ? { template: { status: 'ready' } }
            : { image: 'data:image/jpeg;base64,YWJj', fileId: 'reference_123' };
      },
    },
    loadEngine: async () => ({
      reference: async () => Array(1024).fill(0.1),
      analyze: async () => ({ face: [] }),
    }),
    upload: async () => {},
    wait: async () => ({ exists: () => true }),
    ...overrides,
  });
  return { controller, ...browser, calls, user };
}
test('registration does not start camera or download models without consent and an explicit action', async () => {
  let media = 0,
    models = 0;
  const f = await fixture({
    getMedia: async () => {
      media++;
    },
    loadEngine: async () => {
      models++;
    },
  });
  await f.controller.open();
  assert.equal(media, 0);
  assert.equal(models, 0);
  await f.controller.startCamera(f.controller.generation);
  assert.equal(media, 0);
  assert.equal(models, 0);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent, /consent/);
  f.controller.close();
});
test('late camera permissions after closing stop the returned stream and never reopen registration', async () => {
  let resolve,
    stopped = 0;
  const f = await fixture({
    getMedia: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  await f.controller.open();
  f.controller.dialog.querySelector('[data-consent]').checked = true;
  const starting = f.controller.startCamera(f.controller.generation);
  await new Promise((done) => setImmediate(done));
  f.controller.close();
  resolve({ getTracks: () => [{ stop: () => stopped++ }] });
  await starting;
  assert.equal(stopped, 1);
  assert.equal(f.controller.dialog, null);
  assert.equal(f.timers.size, 0);
});
test('leaving registration or hiding the app clears captured biometric data and stops camera tracks', async () => {
  let stopped = 0;
  const f = await fixture();
  await f.controller.open();
  f.controller.stream = { getTracks: () => [{ stop: () => stopped++ }] };
  f.controller.photo = 'private';
  f.document.hidden = true;
  f.listeners.get('visibilitychange')();
  assert.equal(stopped, 1);
  assert.equal(f.controller.photo, null);
  assert.equal(f.controller.dialog, null);
  assert.equal(f.listeners.size, 0);
});

test('camera rejection restores an actionable retry without exposing a capture/save shortcut', async () => {
  const f = await fixture({
    getMedia: async () => {
      throw Object.assign(Error('denied'), { name: 'NotAllowedError' });
    },
  });
  await f.controller.open();
  f.controller.dialog.querySelector('[data-consent]').checked = true;
  await f.controller.startCamera(f.controller.generation);
  assert.equal(f.controller.dialog.querySelector('[data-start]').hidden, false);
  assert.equal(f.controller.stream, null);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent, /Allow camera/);
  assert.equal(
    f.calls.some((call) => call.action === 'submit'),
    false
  );
  f.controller.close();
});

test('selfie preview and encoded photo have matching orientation without a mirror control', async () => {
  const f = await fixture();
  await f.controller.open();
  assert.doesNotMatch(f.controller.dialog.innerHTML, /data-mirror|Mirror camera/);
  const css = fs.readFileSync(
    path.resolve(__dirname, '../../assets/css/face-enrollment.css'),
    'utf8'
  );
  assert.match(css, /video \{ transform:scaleX\(-1\);/);
  assert.match(css, /\.face-enrollment-student img \{ transform:none;/);
  assert.equal(
    f.calls.some((call) => call.action === 'submit'),
    false
  );
  f.controller.close();
});

test('camera requires centered face, good lighting and completed movement before automatic capture', async () => {
  let box = [210, 100, 220, 260],
    ready = true,
    light = 120;
  const face = () => ({
    box,
    faceScore: 0.99,
    boxScore: 0.99,
    embedding: Array(1024).fill(0.1),
    real: 0.99,
    live: 0.99,
    rotation: { angle: { yaw: 0, pitch: 0, roll: 0 } },
  });
  const f = await fixture({
    loadEngine: async () => ({ analyze: async () => ({ face: [face()] }) }),
  });
  await f.controller.open();
  const original = f.document.createElement;
  f.document.createElement = () => {
    const node = original();
    node.getContext = () => ({
      translate() {},
      scale() {},
      drawImage() {},
      getImageData: () => ({
        data: Uint8ClampedArray.from({ length: 4096 }, (_, i) => (i % 4 === 3 ? 255 : light)),
      }),
    });
    return node;
  };
  f.controller.dialog.querySelector('[data-consent]').checked = true;
  f.controller.stream = { getTracks: () => [] };
  f.controller.engine = await f.controller.loadEngine();
  f.controller.deadline = 20000;
  f.controller.challenge = {
    step: 2,
    update: (value) => (value.ready ? { ...value, ready, message: 'Ready to capture.' } : value),
  };
  const generation = f.controller.generation,
    button = f.controller.dialog.querySelector('[data-capture]');
  light = 20;
  await f.controller.loop(generation);
  assert.equal(button.disabled, true);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent, /light source/);
  light = 120;
  box = [0, 100, 220, 260];
  await f.controller.loop(generation);
  assert.equal(button.disabled, true);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent, /center/);
  box = [210, 100, 220, 260];
  ready = false;
  await f.controller.loop(generation);
  assert.equal(button.disabled, true);
  light = 20;
  f.controller.readyUntil = 11000;
  await f.controller.capture(generation);
  assert.equal(f.controller.photo, null, 'capture must recheck lighting');
  assert.ok(f.controller.stream, 'a bad still frame should resume checks');
  assert.equal(button.disabled, true);
  f.controller.close();
});

test('low liveness does not block movement instructions or enable capture', async () => {
  let score = 0.2,
    moved = false;
  const options = [];
  const face = () => ({
    box: [210, 100, 220, 260],
    faceScore: 0.99,
    boxScore: 0.99,
    embedding: Array(1024).fill(0.1),
    real: score,
    live: score,
    rotation: { angle: { yaw: 0, pitch: 0, roll: 0 } },
  });
  const f = await fixture({
    loadEngine: async () => ({
      analyze: async (input, config) => {
        options.push(config);
        return { face: [face()] };
      },
    }),
  });
  await f.controller.open();
  f.controller.dialog.querySelector('[data-consent]').checked = true;
  f.controller.stream = { getTracks: () => [] };
  f.controller.engine = await f.controller.loadEngine();
  f.controller.deadline = 20000;
  f.controller.challenge = {
    step: 2,
    update: (value) => {
      assert.equal(value.ready, true, 'movement quality must not require liveness or embedding');
      return { ...value, ready: moved, message: 'Turn your head slightly left.' };
    },
  };
  const generation = f.controller.generation,
    button = f.controller.dialog.querySelector('[data-capture]');
  await f.controller.loop(generation);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent, /Turn your head/);
  assert.equal(button.disabled, true);
  moved = true;
  await f.controller.loop(generation);
  assert.equal(f.controller.dialog.querySelector('[data-live]').textContent, 'Not confirmed');
  assert.equal(button.disabled, true);
  score = 0.99;
  await f.controller.loop(generation);
  assert.ok(f.controller.photo);
  assert.equal(button.disabled, true);
  f.controller.close();
});

test('a stalled live inference stops at the session deadline and discards a late result', async () => {
  let resolve,
    stopped = 0;
  const f = await fixture({
    getMedia: async () => ({ getTracks: () => [{ stop: () => stopped++ }] }),
    loadEngine: async () => ({
      analyze: () =>
        new Promise((done) => {
          resolve = done;
        }),
    }),
  });
  await f.controller.open();
  f.controller.dialog.querySelector('[data-consent]').checked = true;
  await f.controller.startCamera(f.controller.generation);
  assert.equal(f.timers.size, 1);
  const timeout = [...f.timers.values()][0];
  timeout();
  assert.equal(stopped, 1);
  assert.equal(f.controller.stream, null);
  assert.equal(
    f.controller.dialog.querySelector('[data-start]').textContent,
    'Retry camera checks'
  );
  resolve({ face: [] });
  await new Promise((done) => setImmediate(done));
  assert.equal(f.timers.size, 0);
  assert.equal(f.controller.dialog.querySelector('[data-capture]').hidden, true);
  assert.equal(
    f.calls.some((call) => call.action === 'submit'),
    false
  );
  f.controller.close();
});

test('camera checks never generate recognition descriptors', async () => {
  const Engine = await load('FaceRecognitionEngine'),
    options = [];
  const engine = new Engine({
    detect: async (input, config) => {
      options.push(config);
      return { face: [] };
    },
  });
  await engine.analyze('preview', { embedding: false, liveness: false });
  await engine.analyze('capture');
  assert.equal(options[0].face.description.enabled, false);
  assert.equal(options[1].face.description.enabled, false);
  assert.equal(options[0].face.antispoof.enabled, false);
  assert.equal(options[0].face.liveness.enabled, false);
  assert.equal(options[1].face.antispoof.enabled, true);
  assert.equal(options[1].face.liveness.enabled, true, 'capture restores both liveness models');
});

test('progress ring reaches 100 only when all checks pass and is hidden on camera stop', async () => {
  const f = await fixture();
  await f.controller.open();
  f.controller.feedback({ state: 'working', progress: 100, step: 'Confirming live face' });
  assert.equal(
    f.controller.dialog.querySelector('[data-progress-percent]').textContent,
    '85%',
    'unchecked progress cannot imply completion'
  );
  f.controller.feedback({ state: 'ready', progress: 85, step: 'Complete · Ready to capture' });
  assert.equal(f.controller.dialog.querySelector('[data-progress-percent]').textContent, '100%');
  f.controller.stopCamera();
  assert.equal(f.controller.dialog.querySelector('[data-camera-progress]').hidden, true);
  f.controller.close();
});

async function automaticFixture() {
  const face = () => ({
    box: [210, 100, 220, 260],
    faceScore: 0.99,
    boxScore: 0.99,
    embedding: Array(1024).fill(0.1),
    real: 0.99,
    live: 0.99,
    rotation: { angle: { yaw: 0, pitch: 0, roll: 0 } },
  });
  const state = {
    now: 10000,
    lighting: 120,
    uploads: 0,
    captures: 0,
    stopped: 0,
    faces: [face()],
    finalFaces: null,
  };
  const engine = {
    reference: async () => Array(1024).fill(0.1),
    analyze: async (input, options) => {
      if (options) return { face: state.faces };
      state.captures++;
      if (state.deferCapture)
        return new Promise((resolve) => {
          state.resolveCapture = resolve;
        });
      return { face: state.finalFaces || state.faces };
    },
  };
  const f = await fixture({
    now: () => state.now,
    loadEngine: async () => engine,
    upload: async () => state.uploads++,
    getMedia: async () => ({ getTracks: () => [{ stop: () => state.stopped++ }] }),
  });
  const create = f.document.createElement;
  f.document.createElement = () => {
    const element = create();
    element.getContext = () => ({
      translate() {},
      scale() {},
      drawImage() {},
      getImageData: () => ({
        data: Uint8ClampedArray.from({ length: 4096 }, (_, i) =>
          i % 4 === 3 ? 255 : state.lighting
        ),
      }),
    });
    return element;
  };
  await f.controller.open();
  f.controller.dialog.querySelector('[data-consent]').checked = true;
  await f.controller.startCamera(f.controller.generation);
  await new Promise((resolve) => setImmediate(resolve));
  // The movement policy is tested separately; these tests begin after it passes.
  f.controller.challenge = {
    step: 3,
    update: (quality) => ({ ...quality, ready: quality.ready, step: 3, progress: 85 }),
  };
  const advance = async (ms = 250) => {
    state.now += ms;
    f.window.clearTimeout(f.controller.timer);
    await f.controller.loop(f.controller.generation);
  };
  return { ...f, state, face, advance };
}

test('automatic capture follows completed movement without a second countdown and uploads only after Use photo', async () => {
  const f = await automaticFixture();
  await f.advance();
  assert.equal(f.state.captures, 1);
  assert.equal(f.state.stopped, 1);
  assert.equal(f.controller.stream, null);
  assert.equal(f.controller.dialog.querySelector('[data-save]').textContent, 'Use photo');
  assert.equal(f.controller.dialog.querySelector('[data-retake]').hidden, false);
  assert.equal(f.state.uploads, 0);
  assert.equal(
    f.calls.some((call) => call.action === 'submit'),
    false
  );
  assert.equal(f.controller.busy, false);
  assert.equal(f.timers.size, 0);
  await f.controller.save(f.controller.generation);
  assert.equal(f.state.uploads, 1);
  assert.equal(f.calls.filter((call) => call.action === 'submit').length, 0);
  f.controller.close();
});

test('captured photo is mirrored exactly once before review and upload while inference stays unflipped', async () => {
  const f = await automaticFixture(),
    create = f.document.createElement,
    operations = [];
  f.document.createElement = () => {
    const canvas = create(),
      context = canvas.getContext();
    canvas.getContext = () => ({
      ...context,
      translate: (x, y) => operations.push({ canvas, type: 'translate', x, y }),
      scale: (x, y) => operations.push({ canvas, type: 'scale', x, y }),
      drawImage: (source) => operations.push({ canvas, type: 'draw', source }),
    });
    canvas.toDataURL = () => {
      operations.push({ canvas, type: 'encode' });
      return 'data:image/jpeg;base64,c2VsZmll';
    };
    return canvas;
  };
  await f.advance();
  assert.ok(f.controller.photo);
  const flips = operations.filter((op) => op.type === 'scale');
  assert.equal(flips.length, 1);
  assert.equal(flips[0].x, -1);
  assert.equal(flips[0].y, 1);
  const photo = flips[0].canvas,
    photoOps = operations.filter((op) => op.canvas === photo);
  assert.deepEqual(
    photoOps.map((op) => op.type),
    ['translate', 'scale', 'draw', 'encode']
  );
  assert.equal(photoOps[0].x, 640);
  assert.equal(photo.width, 0);
  assert.equal(photo.height, 0);
  assert.equal(f.controller.dialog.querySelector('img').src, f.controller.photo);
  assert.equal(f.state.uploads, 0);
  f.controller.close();
});

for (const failure of ['angle', 'lighting', 'liveness', 'position', 'consent', 'multiple faces'])
  test('automatic capture remains blocked while ' + failure + ' fails', async () => {
    const f = await automaticFixture();
    if (failure === 'angle') f.state.faces[0].rotation.angle.pitch = 0.6;
    if (failure === 'lighting') f.state.lighting = 20;
    if (failure === 'liveness') f.state.faces[0].live = 0.2;
    if (failure === 'position') f.state.faces[0].box = [0, 100, 220, 260];
    if (failure === 'consent') f.controller.dialog.querySelector('[data-consent]').checked = false;
    if (failure === 'multiple faces') f.state.faces.push(f.face());
    await f.advance(600);
    assert.equal(f.state.captures, 0);
    assert.equal(f.controller.photo, null);
    f.state.faces = [f.face()];
    f.state.lighting = 120;
    f.controller.dialog.querySelector('[data-consent]').checked = true;
    await f.advance();
    assert.equal(f.state.captures, 1);
    assert.ok(f.controller.photo);
    f.controller.close();
  });

test('a bad final still resumes camera checks without forcing the movement steps to restart', async () => {
  const f = await automaticFixture();
  f.state.finalFaces = [f.face()];
  f.state.finalFaces[0].rotation.angle.roll = 0.6;
  await f.advance();
  assert.equal(f.state.captures, 1);
  assert.equal(f.controller.photo, null);
  assert.equal(f.state.uploads, 0);
  assert.ok(f.controller.stream);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent, /tilting/);
  f.state.finalFaces = [f.face()];
  await f.advance();
  assert.ok(f.controller.photo);
  assert.equal(f.state.captures, 2);
  f.controller.close();
});

test('a late movement finish gets a bounded final-check window and timeout reports its actual blocker', async () => {
  const f = await automaticFixture();
  const originalDeadline = f.controller.deadline;
  f.state.faces[0].live = 0.2;
  f.state.now = originalDeadline - 1000;
  await f.advance();
  const finalDeadline = f.controller.deadline;
  assert.equal(finalDeadline, f.state.now + 15000);
  assert.match(
    f.controller.dialog.querySelector('[data-progress-step]').textContent,
    /Confirming live face/
  );
  assert.match(
    f.controller.dialog.querySelector('[data-status]').textContent,
    /Live-camera check is not confirmed/
  );
  await f.advance(1000);
  assert.equal(f.controller.deadline, finalDeadline, 'each preview must not extend the deadline');
  f.state.now = finalDeadline;
  f.timers.get(f.controller.sessionTimer)();
  assert.equal(f.controller.stream, null);
  assert.equal(f.state.captures, 0);
  assert.match(
    f.controller.dialog.querySelector('[data-status]').textContent,
    /Live-camera check is not confirmed/
  );
  f.controller.close();
});

test('final-stage angle guidance names the blocked angle rather than repeating face forward', async () => {
  const f = await automaticFixture();
  f.state.faces[0].rotation.angle.pitch = 0.6;
  await f.advance();
  assert.match(
    f.controller.dialog.querySelector('[data-progress-step]').textContent,
    /Adjust head angle/
  );
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent, /eye level/);
  assert.equal(f.state.captures, 0);
  f.controller.close();
});

test('a rejected final authenticity score keeps the camera running and does not submit a photo', async () => {
  const f = await automaticFixture();
  f.state.finalFaces = [f.face()];
  f.state.finalFaces[0].real = 0.2;
  await f.advance();
  assert.ok(f.controller.stream);
  assert.equal(f.controller.photo, null);
  assert.equal(f.state.uploads, 0);
  assert.match(
    f.controller.dialog.querySelector('[data-status]').textContent,
    /authenticity is not confirmed/
  );
  f.state.finalFaces = [f.face()];
  await f.advance();
  assert.ok(f.controller.photo);
  assert.equal(f.state.uploads, 0);
  f.controller.close();
});

test('losing the face during a final still resets movement before camera checks resume', async () => {
  const f = await automaticFixture();
  let reset = false;
  f.controller.challenge = {
    step: 3,
    update: (quality) => ({
      ...quality,
      ready: quality.ready && !reset,
      step: reset ? 0 : 3,
      progress: reset ? 0 : 85,
    }),
    reset: () => {
      reset = true;
    },
  };
  f.state.finalFaces = [];
  await f.advance();
  assert.equal(reset, true);
  assert.ok(f.controller.stream);
  assert.equal(f.controller.photo, null);
  f.state.finalFaces = [f.face()];
  await f.advance();
  assert.equal(f.state.captures, 1, 'a new photo must wait for the movement challenge');
  f.controller.close();
});

test('Retake discards the automatic photo without uploading', async () => {
  const f = await automaticFixture();
  await f.advance();
  await f.advance();
  await f.advance();
  const oldPhoto = f.controller.photo;
  assert.ok(oldPhoto);
  await f.controller.startCamera(f.controller.generation);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.controller.photo, null);
  assert.equal(f.controller.dialog.querySelector('[data-save]').hidden, true);
  assert.equal(f.state.uploads, 0);
  f.controller.close();
});

test('side turn tolerates natural movement, pauses preserve steps, and forward return reuses the capture hold', async () => {
  const { FaceCaptureChallenge } =
    await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  const f = await automaticFixture();
  f.controller.challenge = new FaceCaptureChallenge({
    direction: 1,
    now: () => f.state.now,
    maxGapMs: 12000,
    stableFrames: 2,
    pauseMs: 5000,
  });
  await f.advance();
  await f.advance();
  assert.equal(f.controller.challenge.step, 1);
  f.state.faces[0].box = [320, 100, 220, 260];
  f.state.faces[0].rotation.angle.yaw = 0.3;
  await f.advance();
  assert.equal(f.controller.challenge.step, 2);
  f.state.lighting = 20;
  await f.advance();
  assert.equal(f.controller.challenge.step, 2);
  assert.equal(f.controller.dialog.querySelector('[data-camera-stage]').dataset.state, 'working');
  assert.match(
    f.controller.dialog.querySelector('[data-progress-step]').textContent,
    /Face forward/
  );
  assert.equal(f.controller.dialog.querySelector('[data-live]').textContent, 'Adjust first');
  await f.advance(3000);
  assert.equal(f.controller.challenge.step, 2);
  assert.equal(f.state.captures, 0);
  f.state.lighting = 120;
  f.state.faces = [f.face()];
  await f.advance();
  assert.equal(f.state.captures, 0);
  await f.advance(500);
  assert.equal(f.state.captures, 1, 'return frames also satisfy the automatic hold');
  assert.ok(f.controller.photo);
  assert.equal(f.state.uploads, 0);
  f.controller.close();
});

test('movement uses lightweight frozen frames and liveness starts on the forward return', async () => {
  const { FaceCaptureChallenge } =
    await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  const f = await automaticFixture();
  const original = f.controller.engine.analyze,
    calls = [];
  f.controller.engine.analyze = async (input, options) => {
    calls.push({ input, options });
    return original(input, options);
  };
  f.controller.challenge = new FaceCaptureChallenge({
    direction: 1,
    now: () => f.state.now,
    maxGapMs: 12000,
    stableFrames: 2,
    pauseMs: 5000,
  });
  await f.advance();
  await f.advance();
  f.state.faces[0].rotation.angle.yaw = 0.3;
  await f.advance();
  assert.equal(f.controller.challenge.step, 2);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((call) => call.options.liveness === false));
  assert.ok(
    calls.every((call) => call.input !== f.controller.dialog.querySelector('video')),
    'never infer against a changing video'
  );
  f.state.faces = [f.face()];
  await f.advance();
  assert.equal(calls[3].options.liveness, true);
  assert.equal(f.state.captures, 0);
  await f.advance();
  assert.ok(f.controller.photo);
  assert.equal(f.state.uploads, 0);
  f.controller.close();
});

test('clearly tracked movement survives exposure and positioning changes, but final photo remains blocked', async () => {
  const { FaceCaptureChallenge } =
    await import('../../assets/js/core/accounts/FaceEnrollmentPolicy.js');
  const f = await automaticFixture();
  f.controller.challenge = new FaceCaptureChallenge({
    direction: 1,
    now: () => f.state.now,
    maxGapMs: 12000,
    stableFrames: 2,
    pauseMs: 5000,
  });
  await f.advance();
  await f.advance();
  assert.equal(f.controller.challenge.step, 1);
  f.state.lighting = 20;
  f.state.faces[0].box = [50, 100, 220, 260];
  f.state.faces[0].rotation.angle.yaw = 0.3;
  await f.advance();
  assert.equal(
    f.controller.challenge.step,
    2,
    'tracking is not blocked by intermediate portrait positioning'
  );
  f.state.faces[0].rotation.angle.yaw = 0;
  await f.advance();
  await f.advance();
  assert.equal(f.controller.challenge.step, 3);
  await f.advance(6000);
  assert.equal(
    f.controller.challenge.step,
    3,
    'clear face tracking retains movement even while the exposure is being adjusted'
  );
  assert.equal(f.state.captures, 0);
  assert.equal(f.state.uploads, 0);
  assert.match(
    f.controller.dialog.querySelector('[data-progress-step]').textContent,
    /Steps saved/
  );
  f.state.lighting = 120;
  await f.advance();
  assert.equal(f.state.captures, 0, 'off-center portrait is still blocked');
  f.state.faces = [f.face()];
  await f.advance();
  assert.ok(f.controller.photo);
  assert.equal(f.state.uploads, 0);
  f.controller.close();
});

test('pose, lighting and capture share one frame even if the live video changes during inference', async () => {
  const f = await automaticFixture();
  const originalCreate = f.document.createElement,
    draws = [];
  let frame, still;
  f.document.createElement = () => {
    const canvas = originalCreate();
    const ctx = canvas.getContext();
    canvas.getContext = () => ({
      ...ctx,
      drawImage: (...args) => draws.push({ canvas, source: args[0] }),
    });
    return canvas;
  };
  const engine = f.controller.engine,
    originalAnalyze = engine.analyze;
  engine.analyze = async (input, options) => {
    if (options) {
      frame = input;
      assert.equal(frame.width, 640);
      assert.equal(frame.height, 480);
      const video = f.controller.dialog.querySelector('video');
      video.videoWidth = 1280;
      video.videoHeight = 720;
    } else still = input;
    return originalAnalyze(input, options);
  };
  await f.advance();
  assert.ok(f.controller.photo);
  assert.ok(
    draws.some((draw) => draw.canvas === still && draw.source === frame),
    'capture copies the approved frame instead of grabbing the video again'
  );
  assert.ok(
    draws.some((draw) => draw.source === frame && draw.canvas !== still),
    'lighting samples the same analyzed frame'
  );
  assert.equal(frame.width, 0);
  assert.equal(still.width, 0, 'temporary camera buffers are released');
  f.controller.close();
});

for (const blockedAction of ['read', 'reference'])
  test(
    'face viewing Retry honours wait time after ' + blockedAction + ' without polling or writing',
    async () => {
      const Review = await load('FaceEnrollmentReviewController'),
        browser = dom(),
        calls = [];
      let now = 1000,
        blocked = true;
      const controller = new Review({
        ...browser,
        now: () => now,
        getUser: () => ({ uid: 'admin' }),
        requireRecent: async () => {},
        api: {
          call: async (action) => {
            calls.push(action);
            if (blocked && action === blockedAction)
              throw Object.assign(Error('Too many requests'), {
                status: 429,
                retryAfterSeconds: 120,
              });
            return action === 'read'
              ? { registered: true, template: { status: 'ready', requestId: 'request' } }
              : { image: 'data:image/jpeg;base64,YWJj', fileId: 'photo' };
          },
        },
      });
      await controller.open({ uid: 'student', firstName: 'Student', accountId: '123' });
      const retry = controller.dialog.querySelector('[data-retry]');
      assert.equal(retry.hidden, false);
      assert.equal(retry.disabled, true);
      assert.equal(retry.textContent, 'Retry (120s)');
      const attempts = calls.length;
      retry.onclick();
      await new Promise((done) => setImmediate(done));
      assert.equal(calls.length, attempts);
      assert.doesNotMatch(controller.dialog.innerHTML, /data-approve/);
      assert.equal(browser.timers.size, 1);
      now += 120001;
      blocked = false;
      [...browser.timers.values()][0]();
      assert.equal(calls.length, attempts, 'expiry changes UI only');
      assert.equal(retry.disabled, false);
      assert.equal(retry.textContent, 'Retry');
      retry.onclick();
      retry.onclick();
      await new Promise((done) => setImmediate(done));
      assert.equal(calls.length, attempts + 2, 'one status and one photo request');
      assert.equal(controller.dialog.querySelector('img').hidden, false);
      assert.equal(retry.hidden, true);
      assert.equal(browser.timers.size, 1, 'only cache expiry remains');
      assert.equal(
        calls.some((action) => ['submit', 'review'].includes(action)),
        false
      );
      controller.dispose();
    }
  );

test('closing face review clears Retry timer and account changes do not inherit viewing cooldown', async () => {
  const Review = await load('FaceEnrollmentReviewController'),
    browser = dom();
  let actor = 'admin',
    attempts = 0;
  const controller = new Review({
    ...browser,
    now: () => 1000,
    getUser: () => ({ uid: actor }),
    api: {
      call: async () => {
        attempts++;
        throw Object.assign(Error('Limited'), { status: 429, retryAfterSeconds: 60 });
      },
    },
  });
  await controller.open({ uid: 'student' });
  const late = [...browser.timers.values()][0];
  controller.close();
  assert.equal(browser.timers.size, 0);
  late();
  assert.equal(controller.dialog, null);
  await controller.open({ uid: 'student' });
  assert.equal(attempts, 1, 'reopening cannot bypass the same-account wait');
  actor = 'different-admin';
  await controller.open({ uid: 'student' });
  assert.equal(attempts, 2);
  controller.dispose();
  assert.equal(browser.timers.size, 0);
});

test('face review offers manual Retry for a temporary photo failure without retrying saves', async () => {
  const Review = await load('FaceEnrollmentReviewController'),
    browser = dom();
  let failed = true,
    references = 0;
  const controller = new Review({
    ...browser,
    getUser: () => ({ uid: 'admin' }),
    api: {
      call: async (action) => {
        if (action === 'read') return { registered: true, template: { status: 'ready' } };
        if (action === 'reference') {
          references++;
          if (failed) throw Error('Photo service unavailable');
          return { image: 'data:image/jpeg;base64,YWJj', fileId: 'photo' };
        }
        assert.fail('Retry must not save or review');
      },
    },
  });
  await controller.open({ uid: 'student' });
  const retry = controller.dialog.querySelector('[data-retry]');
  assert.equal(retry.hidden, false);
  assert.equal(retry.disabled, false);
  assert.equal(browser.timers.size, 0);
  failed = false;
  retry.onclick();
  await new Promise((done) => setImmediate(done));
  assert.equal(references, 2);
  assert.equal(retry.hidden, true);
  controller.dispose();
});

async function reviewCacheFixture(overrides = {}) {
  const Review = await load('FaceEnrollmentReviewController'),
    browser = dom(),
    calls = [];
  let now = 1000,
    actor = 'admin',
    template = { status: 'ready', requestId: 'request' };
  const controller = new Review({
    ...browser,
    now: () => now,
    getUser: () => ({ uid: actor }),
    requireRecent: async () => {},
    loadEngine: async () => ({ reference: async () => Array(1024).fill(0.1) }),
    api: {
      call: async (action, body) => {
        calls.push({ action, body });
        if (action === 'read')
          return {
            registered: true,
            fileId: 'photo-' + body.studentUid,
            template: template ? { ...template } : null,
          };
        if (action === 'reference')
          return { image: 'data:image/jpeg;base64,YWJj', fileId: 'photo-' + body.studentUid };
        template = { status: action === 'review' ? body.status : 'ready', requestId: 'request' };
        return { template };
      },
    },
    ...overrides,
  });
  return {
    controller,
    ...browser,
    calls,
    advance: (ms) => (now += ms),
    setActor: (value) => (actor = value),
    setTemplate: (value) => (template = value),
  };
}

test('reopening a face modal reuses its cache for 60 seconds while Refresh always fetches current data', async () => {
  const f = await reviewCacheFixture();
  await f.controller.open({ uid: 'student' });
  assert.equal(f.calls.length, 2);
  f.controller.close();
  await f.controller.open({ uid: 'student' });
  assert.equal(f.calls.length, 2);
  assert.match(
    f.controller.dialog.querySelector('[data-freshness]').textContent,
    /cached up to 60s/
  );
  f.controller.dialog.querySelector('[data-refresh]').onclick();
  await new Promise((done) => setImmediate(done));
  assert.equal(f.calls.length, 4);
  f.advance(60001);
  f.controller.close();
  await f.controller.open({ uid: 'student' });
  assert.equal(f.calls.length, 6);
  f.controller.dispose();
  assert.equal(f.timers.size, 0);
});

test('face photo cache is bounded and expired entries clear without a background request', async () => {
  const f = await reviewCacheFixture();
  for (const uid of ['one', 'two', 'three']) await f.controller.open({ uid });
  assert.equal(f.controller.cache.size, 2);
  assert.equal(f.controller.cache.has('one'), false);
  assert.equal(f.timers.size, 2);
  f.controller.close();
  f.advance(60001);
  for (const timer of [...f.timers.values()]) timer();
  assert.equal(f.controller.cache.size, 0);
  assert.equal(f.calls.length, 6);
  assert.equal(f.timers.size, 0);
  f.controller.dispose();
});

test('account changes and logout discard cached face photos and invalidate in-flight display', async () => {
  const f = await reviewCacheFixture();
  await f.controller.open({ uid: 'student' });
  f.setActor('other-admin');
  await f.controller.open({ uid: 'student' });
  assert.equal(f.calls.length, 4);
  f.controller.onSignOut();
  assert.equal(f.controller.dialog, null);
  assert.equal(f.controller.cache.size, 0);
  assert.equal(f.timers.size, 0);
  await f.controller.open({ uid: 'student' });
  assert.equal(f.calls.length, 6);
  f.controller.dispose();
});

test('a changed photo between status and reference requests is never cached', async () => {
  const f = await reviewCacheFixture({
    api: {
      call: async (action) =>
        action === 'read'
          ? { registered: true, fileId: 'old-photo', template: { status: 'ready' } }
          : { image: 'data:image/jpeg;base64,YWJj', fileId: 'new-photo' },
    },
  });
  await f.controller.open({ uid: 'student' });
  assert.equal(f.controller.cache.size, 0);
  assert.equal(f.controller.dialog.querySelector('img').hidden, true);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent, /photo changed/);
  f.controller.dispose();
});

test('photo-only registration retries uncertain uploads by rechecking registration instead of uploading again', async () => {
  let registered = false,
    uploads = 0,
    notifications = 0;
  const f = await fixture({
    api: {
      call: async (action) => {
        assert.equal(action, 'read');
        return { registered };
      },
    },
    upload: async () => {
      uploads++;
      registered = true;
    },
    wait: async () => null,
    notify: () => notifications++,
  });
  await f.controller.open();
  f.controller.photo = 'data:image/jpeg;base64,YWJj';
  f.controller.dialog.querySelector('[data-consent]').checked = true;
  await f.controller.save(f.controller.generation);
  assert.equal(uploads, 1);
  assert.match(
    f.controller.dialog.querySelector('[data-status]').textContent,
    /confirmation is pending/
  );
  assert.equal(notifications, 0);
  await f.controller.save(f.controller.generation);
  assert.equal(uploads, 1);
  assert.equal(notifications, 1);
  assert.match(f.controller.dialog.querySelector('[data-status]').textContent, /Photo registered/);
  f.controller.close();
});
test('photo-only saving requires consent and ignores a status response after the dialog closes', async () => {
  let uploads = 0,
    resolve;
  const f = await fixture({ upload: async () => uploads++ });
  await f.controller.open();
  f.controller.photo = 'private';
  await f.controller.save(f.controller.generation);
  assert.equal(uploads, 0);
  f.controller.dialog.querySelector('[data-consent]').checked = true;
  f.controller.api = { call: () => new Promise((done) => (resolve = done)) };
  const saving = f.controller.save(f.controller.generation);
  f.controller.close();
  resolve({ registered: false });
  await saving;
  assert.equal(uploads, 0);
});
test('registered photo status never offers template preparation even when an old backend returns template metadata', async () => {
  const f = await fixture({
    api: { call: async () => ({ registered: true, template: { status: 'declined' } }) },
  });
  await f.controller.open();
  assert.equal(f.controller.dialog.querySelector('[data-start]').hidden, true);
  assert.match(
    f.controller.dialog.querySelector('[data-status]').textContent,
    /already registered/
  );
  assert.doesNotMatch(
    f.controller.dialog.innerHTML,
    /face template|data-prepare|data-approve|data-decline/
  );
  f.controller.close();
});
test('admin photo viewing has no recognition preparation, approval, suspension or model loading', async () => {
  const Review = await load('FaceEnrollmentReviewController'),
    browser = dom(),
    calls = [];
  const controller = new Review({
    ...browser,
    getUser: () => ({ uid: 'admin' }),
    api: {
      call: async (action) => {
        calls.push(action);
        return action === 'read'
          ? { registered: true, fileId: 'photo' }
          : { image: 'data:image/jpeg;base64,YWJj', fileId: 'photo' };
      },
    },
  });
  await controller.open({ uid: 'student' });
  assert.equal(controller.dialog.querySelector('[data-badge]').textContent, 'Photo registered');
  assert.doesNotMatch(
    controller.dialog.innerHTML,
    /data-prepare|data-approve|data-decline|data-reason/
  );
  assert.deepEqual(calls, ['read', 'reference']);
  controller.dispose();
});
