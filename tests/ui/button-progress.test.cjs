const test = require('node:test');
const assert = require('node:assert/strict');

function button() {
  const attributes = new Map();
  const classes = new Set();
  return {
    disabled: false,
    innerHTML: '<strong>Save</strong>',
    classList: { add: (value) => classes.add(value), remove: (value) => classes.delete(value) },
    getAttribute: (name) => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: (name) => attributes.delete(name),
    classes,
  };
}
test('spinner follows the real promise without changing work, markup or disabled state', async () => {
  const { withButtonProgress } = await import('../../assets/js/controllers/ui/ButtonProgress.js');
  const control = button();
  let resolve,
    calls = 0;
  const result = withButtonProgress(
    () => control,
    () => {
      calls++;
      control.disabled = true;
      return new Promise((done) => {
        resolve = done;
      });
    }
  );
  assert.equal(calls, 1);
  assert.equal(control.getAttribute('aria-busy'), 'true');
  assert.equal(control.innerHTML, '<strong>Save</strong>');
  resolve(42);
  assert.equal(await result, 42);
  assert.equal(control.disabled, true, 'only the operation owns permission/validation disabling');
  assert.equal(control.getAttribute('aria-busy'), null);
  assert.equal(control.classes.size, 0);
});
test('rejections clear progress and keep the original error', async () => {
  const { withButtonProgress } = await import('../../assets/js/controllers/ui/ButtonProgress.js');
  const control = button(),
    error = new Error('Server rejected');
  await assert.rejects(
    withButtonProgress(
      () => control,
      () => Promise.reject(error)
    ),
    (value) => value === error
  );
  assert.equal(control.classes.size, 0);
  assert.equal(control.disabled, false);
});
test('overlapping operations and repeated cleanup cannot erase another spinner', async () => {
  const { beginButtonProgress } = await import('../../assets/js/controllers/ui/ButtonProgress.js');
  const control = button();
  const first = beginButtonProgress(control),
    second = beginButtonProgress(control);
  first();
  first();
  assert.equal(control.getAttribute('aria-busy'), 'true');
  second();
  assert.equal(control.getAttribute('aria-busy'), null);
});
test('existing busy state is preserved without duplicate spinner ownership', async () => {
  const { beginButtonProgress } = await import('../../assets/js/controllers/ui/ButtonProgress.js');
  const control = button();
  control.setAttribute('aria-busy', 'true');
  beginButtonProgress(control)();
  assert.equal(control.classes.size, 0);
  assert.equal(control.getAttribute('aria-busy'), 'true');
});
test('missing or removed UI cannot change an operation result, and synchronous actions stay synchronous', async () => {
  const { withButtonProgress } = await import('../../assets/js/controllers/ui/ButtonProgress.js');
  assert.equal(
    withButtonProgress(
      () => null,
      () => 4
    ),
    4
  );
  assert.equal(
    await withButtonProgress(
      () => {
        throw Error('Dialog removed');
      },
      async () => 5
    ),
    5
  );
  const error = new Error('Validation failed');
  assert.throws(
    () =>
      withButtonProgress(
        () => button(),
        () => {
          throw error;
        }
      ),
    (value) => value === error
  );
});
