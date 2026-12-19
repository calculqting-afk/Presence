const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

async function fixture() {
  const { AdminProfileEditor } =
    await import('../../assets/js/controllers/admin/AdminProfileEditor.js');
  const listeners = new Map();
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id))
      nodes.set(id, {
        hidden: id === '#adminProfileEditor',
        value: '',
        focused: 0,
        focus() {
          this.focused++;
        },
        setAttribute(name, value) {
          this[name] = value;
        },
        addEventListener(name, fn) {
          listeners.set(id + name, fn);
        },
        removeEventListener(name) {
          listeners.delete(id + name);
        },
      });
    return nodes.get(id);
  };
  const cancel = node('cancel');
  node('#adminProfileEditor').querySelectorAll = () => [cancel];
  let allowed = true,
    busy = false,
    photo = 'saved-photo';
  const saved = {
    adminDisplayName: 'Admin',
    adminProfileBirthday: '2000-03-15',
    adminProfilePhone: '09123456789',
    photo,
  };
  const editor = new AdminProfileEditor({
    document: { querySelector: node },
    window: {
      addEventListener: (name, fn) => listeners.set(name, fn),
      removeEventListener: (name) => listeners.delete(name),
    },
    can: () => allowed,
    busy: () => busy,
    baseline: () => saved,
    setPhoto: (value) => {
      photo = value;
    },
  });
  editor.initialize();
  return {
    editor,
    node,
    saved,
    listeners,
    getPhoto: () => photo,
    deny: () => {
      allowed = false;
    },
    busy: (value) => {
      busy = value;
    },
  };
}
test('admin editor requires existing permission and keeps one editor listener per action', async () => {
  const f = await fixture();
  f.busy(true);
  f.editor.open();
  assert.notEqual(f.editor.editing, true);
  f.busy(false);
  f.deny();
  f.editor.open();
  assert.notEqual(f.editor.editing, true);
  f.editor.dispose();
  assert.equal(f.listeners.size, 0);
});
test('Cancel restores all saved editable fields and photo without touching locked email', async () => {
  const f = await fixture();
  f.node('#adminProfileEmail').value = 'fixed@example.com';
  f.editor.open();
  assert.equal(f.node('#adminProfileOverview').hidden, true);
  const revision = f.editor.photoRevision;
  f.node('#adminDisplayName').value = 'Draft';
  f.node('#adminProfilePhoto').value = 'chosen-file';
  f.editor.cancel();
  assert.equal(f.node('#adminDisplayName').value, 'Admin');
  assert.equal(f.node('#adminProfileBirthday').value, '2000-03-15');
  assert.equal(f.node('#adminProfilePhone').value, '09123456789');
  assert.equal(f.node('#adminProfilePhoto').value, '');
  assert.equal(f.node('#adminProfileEmail').value, 'fixed@example.com');
  assert.equal(f.getPhoto(), 'saved-photo');
  assert.ok(f.editor.photoRevision > revision, 'late photo work is invalidated');
  assert.equal(f.node('#adminProfileEditor').hidden, true);
  assert.equal(f.node('#openAdminProfileEditor').focused, 1);
});
test('save-in-progress cannot be cancelled and navigation discards idle drafts without stealing focus', async () => {
  const f = await fixture();
  f.editor.open();
  f.busy(true);
  f.editor.cancel();
  assert.equal(f.editor.editing, true);
  f.busy(false);
  f.listeners.get('presence:viewchange')({ detail: { viewName: 'dashboard' } });
  assert.equal(f.editor.editing, false);
  assert.equal(f.node('#openAdminProfileEditor').focused, 0);
  f.editor.open();
  f.editor.saved();
  assert.equal(f.editor.editing, false);
  assert.equal(f.node('#adminProfileOverview').hidden, false);
});
test('profile overview/editor retain existing fields once and email remains disabled', () => {
  const html = fs.readFileSync('pages/admin-dashboard.html', 'utf8');
  assert.doesNotMatch(html, /<details class="admin-profile-editor"/);
  for (const id of [
    'adminProfileForm',
    'adminProfilePhoto',
    'adminDisplayName',
    'adminProfileBirthday',
    'adminProfileEmail',
    'adminProfilePhone',
  ])
    assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, id);
  assert.match(html, /<input id="adminProfileEmail"[^>]*disabled/);
  assert.match(html, /id="adminProfileEditor" hidden/);
  assert.match(html, /data-cancel-admin-profile/);
});
