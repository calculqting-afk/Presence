const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');

test('student mobile bar has five fixed destinations and More retains all secondary pages and logout', () => {
  const page = fs.readFileSync(path.join(root, 'pages/student-dashboard.html'), 'utf8');
  const mobile = page.match(/<nav class="student-mobile-nav"([\s\S]*?)<\/nav>/)[1];
  assert.deepEqual(
    [...mobile.matchAll(/data-view="([^"]+)"/g)].map((item) => item[1]),
    ['dashboard', 'events', 'attendance-qr', 'attendances', 'more']
  );
  const menu = page.match(/data-section="more"[\s\S]*?<\/section>/)[0];
  for (const view of ['history', 'fines', 'face', 'surveys', 'profile']) {
    assert.ok(menu.includes(`data-go-view="${view}"`), view);
    const content =
      view === 'surveys'
        ? fs.readFileSync(
            path.join(root, 'assets/js/controllers/surveys/LazySurveyController.js'),
            'utf8'
          )
        : page;
    assert.ok(content.includes(`data-section="${view}"`), view + ' page retained');
  }
  assert.match(menu, /data-logout/);
  assert.match(menu, /data-student-name/);
  assert.match(menu, /data-student-meta/);
  assert.match(page, /student-navigation\.css\?v=/);
  assert.match(page, /data-student-more-back/);
  assert.equal((page.match(/id="studentFineWarning"/g) || []).length, 1);
});

test('More is a student display route without expanding action permissions', async () => {
  const { ROLE_VIEWS, ROLE_PERMISSIONS } =
    await import('../../assets/js/core/security/permissions.js');
  assert.ok(ROLE_VIEWS.student.includes('more'));
  assert.ok(Object.values(ROLE_PERMISSIONS.student).every((value) => value === false));
  for (const role of ['super_admin', 'head_admin', 'attendance_admin', 'student_manager'])
    assert.ok(!ROLE_VIEWS[role].includes('more'));
  const admin = fs.readFileSync(path.join(root, 'pages/admin-dashboard.html'), 'utf8');
  assert.doesNotMatch(admin, /student-mobile-nav|student-navigation\.css/);
});
