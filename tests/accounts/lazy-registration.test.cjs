const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');

async function fixture(options = {}) {
  const context = vm.createContext({ Promise });
  const scope = new vm.SourceTextModule(
    fs.readFileSync(path.join(root, 'assets/js/core/shared/ControllerScope.js'), 'utf8'),
    { context }
  );
  const module = new vm.SourceTextModule(
    fs.readFileSync(
      path.join(root, 'assets/js/controllers/accounts/LazyRegistrationController.js'),
      'utf8'
    ),
    { context }
  );
  await module.link(() => scope);
  await module.evaluate();
  const buttons = new Map(
    ['#openRegistration', '#openRegistrationStatus'].map((id) => [
      id,
      {
        listeners: new Set(),
        attributes: new Map(),
        addEventListener(_type, handler) {
          this.listeners.add(handler);
        },
        removeEventListener(_type, handler) {
          this.listeners.delete(handler);
        },
        setAttribute(name, value) {
          this.attributes.set(name, value);
        },
        removeAttribute(name) {
          this.attributes.delete(name);
        },
      },
    ])
  );
  const calls = {
    creates: 0,
    prepares: 0,
    initializes: 0,
    disposes: 0,
    opened: [],
    errors: [],
    completed: [],
  };
  const registration = {
    registrationDialog: 'register',
    statusDialog: 'status',
    initialize() {
      calls.initializes++;
    },
    dispose() {
      calls.disposes++;
    },
    open(dialog) {
      calls.opened.push(dialog);
    },
    completeApprovedRegistration(input) {
      calls.completed.push(input);
      return input;
    },
  };
  const controller = new module.namespace.LazyRegistrationController({
    document: { querySelector: (selector) => buttons.get(selector) },
    create: async () => {
      calls.creates++;
      return registration;
    },
    prepare: async () => {
      calls.prepares++;
    },
    onError: (...args) => calls.errors.push(args),
    ...options,
  });
  return { controller, calls, registration, buttons };
}

test('login binds registration entry points without loading optional services', async () => {
  const f = await fixture();
  f.controller.initialize();
  f.controller.initialize();
  assert.equal(f.calls.creates, 0);
  assert.equal(f.calls.prepares, 0);
  for (const button of f.buttons.values()) assert.equal(button.listeners.size, 1);
  f.controller.dispose();
  for (const button of f.buttons.values()) assert.equal(button.listeners.size, 0);
});

test('registration/status share one controller and only registration prepares the hometown picker', async () => {
  const f = await fixture();
  f.controller.initialize();
  await f.controller.open('statusDialog');
  assert.equal(f.calls.prepares, 0);
  await f.controller.open('registrationDialog');
  await f.controller.open('statusDialog');
  assert.equal(f.calls.creates, 1);
  assert.equal(f.calls.initializes, 1);
  assert.equal(f.calls.prepares, 1);
  assert.deepEqual(f.calls.opened, ['status', 'register', 'status']);
});

test('approved first login can finish registration without opening forms or preparing the picker', async () => {
  const f = await fixture();
  const input = { user: { uid: 'applicant' }, accountId: '123' };
  assert.equal(await f.controller.completeApprovedRegistration(input), input);
  assert.equal(f.calls.creates, 1);
  assert.equal(f.calls.prepares, 0);
  assert.deepEqual(f.calls.opened, []);
  assert.deepEqual(f.calls.completed, [input]);
});

test('failed optional load displays guidance, clears busy state and permits retry', async () => {
  const f = await fixture();
  let attempts = 0;
  f.controller.create = async () => {
    if (++attempts === 1) throw Error('offline');
    return f.registration;
  };
  await f.controller.open('statusDialog');
  assert.equal(f.calls.errors.length, 1);
  assert.equal(f.buttons.get('#openRegistrationStatus').attributes.size, 0);
  await f.controller.open('statusDialog');
  assert.equal(attempts, 2);
  assert.deepEqual(f.calls.opened, ['status']);
});

test('concurrent opens share loading and honor the latest requested dialog', async () => {
  const f = await fixture();
  let finish, started;
  const loading = new Promise((resolve) => {
    started = resolve;
  });
  f.controller.create = () => {
    f.calls.creates++;
    started();
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  const first = f.controller.open('registrationDialog');
  await loading;
  const second = f.controller.open('statusDialog');
  finish(f.registration);
  await Promise.all([first, second]);
  assert.equal(f.calls.creates, 1);
  assert.deepEqual(f.calls.opened, ['status']);
});

test('leaving login during an optional load discards and disposes the late result', async () => {
  const f = await fixture();
  let finish;
  f.controller.create = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const opening = f.controller.open('statusDialog');
  await Promise.resolve();
  f.controller.dispose();
  finish(f.registration);
  await opening;
  assert.equal(f.calls.initializes, 0);
  assert.equal(f.calls.disposes, 1);
  assert.deepEqual(f.calls.opened, []);
  assert.deepEqual(f.calls.errors, []);
});
