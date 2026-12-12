const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const escapeHtml = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const options = { formatTime: String, escapeHtml, addMinutes: () => '15:15' };

test('student inline participants use a compact label and one chip per assigned course', async () => {
  const { EventSchedulePresenter } =
    await import('../../assets/js/controllers/events/EventSchedulePresenter.js');
  const presenter = new EventSchedulePresenter({ ...options, inlineParticipants: true });
  const event = {
    id: 'event',
    timeIn: '13:00',
    timeOut: '15:00',
    audienceGroups: { 'BS Info Tech': ['2A', '2B'], BSA: ['1A'] },
  };
  const before = JSON.stringify(event),
    html = presenter.render(event);
  assert.match(html, /class="event-participants event-participants-inline"/);
  assert.match(html, />Participants<\/span>/);
  assert.match(html, /<li class="event-participant-chip">BSIT 2A, 2B<\/li>/);
  assert.match(html, /<li class="event-participant-chip">BSA 1A<\/li>/);
  assert.doesNotMatch(html, /<strong>Attendance participants|Participants:/);
  assert.equal(JSON.stringify(event), before);
});

test('inline participants preserve everyone, legacy assignments and safe escaping', async () => {
  const { EventSchedulePresenter } =
    await import('../../assets/js/controllers/events/EventSchedulePresenter.js');
  const presenter = new EventSchedulePresenter({ ...options, inlineParticipants: true });
  assert.match(presenter.render({ audienceGroups: {} }), />All students &amp; courses<\/li>/);
  assert.match(presenter.render({ audienceSections: ['2A', '2B'] }), />Sections 2A, 2B<\/li>/);
  const escaped = presenter.render({ audienceGroups: { '<img src=x>': ['<script>'] } });
  assert.match(escaped, /&lt;img src=x&gt;/);
  assert.doesNotMatch(escaped, /<img|<script/);
});

test('admin schedules retain their existing participants presentation by default', async () => {
  const { EventSchedulePresenter } =
    await import('../../assets/js/controllers/events/EventSchedulePresenter.js');
  const html = new EventSchedulePresenter(options).render({
    audienceGroups: { 'BS Info Tech': ['2A'] },
  });
  assert.match(html, /<strong>Attendance participants<\/strong><p>BSIT 2A<\/p>/);
  assert.doesNotMatch(html, /event-participants-inline/);
});

test('student page loads its scoped participants styles without loading admin form styles', () => {
  const html = fs.readFileSync(path.join(root, 'pages/student-dashboard.html'), 'utf8');
  assert.match(html, /href="\.\.\/assets\/css\/event-participants\.css\?v=/);
  assert.doesNotMatch(html, /href="[^\"]*event-audience.css/);
});
