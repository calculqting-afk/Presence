import { beginButtonProgress, withButtonProgress } from '../ui/ButtonProgress.js';
import { AttendanceViews } from '../attendance/AttendanceViews.js';
import { EventAudiencePolicy } from '../events/EventAudiencePolicy.js';
import { formatEventTime } from '../../core/dashboard/DashboardPresentation.js';

// The selector never trusts paginated Attendance Line rows. Every selected real
// session is independently verified through the existing report repository.
export class AttendanceWorkbookController {
  constructor({
    document,
    window = globalThis.window,
    context,
    repository,
    service,
    exporter,
    files,
    can,
    online,
    notify,
  }) {
    Object.assign(this, {
      document,
      window,
      context,
      repository,
      service,
      exporter,
      files,
      can,
      online,
      notify,
    });
    this.version = 0;
  }
  node(tag, text, parent) {
    const element = this.document.createElement(tag);
    if (text) element.textContent = text;
    parent?.append(element);
    return element;
  }
  button(text, parent, action) {
    const button = this.node('button', text, parent);
    button.type = 'button';
    button.className = 'outline-button';
    button.addEventListener('click', action);
    return button;
  }
  open() {
    if (!this.can() || this.busy) return;
    this.close();
    const context = this.context();
    const dialog = (this.dialog = this.node('dialog', '', this.document.body));
    dialog.className = 'attendance-report-dialog attendance-workbook-dialog';
    dialog.setAttribute('aria-label', 'Choose Excel attendance sessions');
    const toolbar = this.node('div', '', dialog);
    toolbar.className = 'report-toolbar';
    this.node('h2', 'Export attendance workbook', toolbar);
    this.button('Close', toolbar, () => this.close());
    const introduction = this.node(
      'p',
      'Choose sessions to export. Each gets its own worksheet with the saved participants and all attendance outcomes.',
      dialog
    );
    introduction.className = 'workbook-introduction';
    const actions = this.node('div', '', dialog);
    actions.className = 'report-actions workbook-selection-actions';
    this.button('Select all', actions, () => {
      this.checks.forEach((item) => {
        item.input.checked = true;
      });
      this.invalidate();
    });
    this.button('Clear selection', actions, () => {
      this.checks.forEach((item) => {
        item.input.checked = false;
      });
      this.invalidate();
    });
    this.selectionCount = this.node('span', '', actions);
    this.selectionCount.className = 'workbook-selection-count';
    const list = this.node('div', '', dialog);
    list.className = 'workbook-session-list';
    this.checks = [];
    const initial = new Set(
      AttendanceViews.selection(context.events, context.filters.event, context.filters.session).map(
        (event) => event.id
      )
    );
    const groups = AttendanceViews.groups(context.events).sort(
      (a, b) => String(a[0].date).localeCompare(String(b[0].date)) || a[0].id.localeCompare(b[0].id)
    );
    for (const sessions of groups) {
      const group = this.node('fieldset', '', list);
      const legend = this.node('legend', '', group);
      this.node('span', sessions[0].date || 'Date not set', legend).className =
        'workbook-event-date';
      this.node('span', AttendanceViews.title(sessions[0]), legend).className =
        'workbook-event-title';
      for (const event of sessions) {
        const label = this.node('label', '', group),
          input = this.node('input', '', label);
        input.type = 'checkbox';
        input.checked = initial.has(event.id);
        const caption = this.node('span', '', label);
        this.node('strong', AttendanceViews.label(event), caption);
        this.node(
          'small',
          `${event.timeIn ? formatEventTime(event.timeIn) : 'Time not set'} – ${event.timeOut ? formatEventTime(event.timeOut) : ''} (PH)`,
          caption
        );
        const audience = this.node('p', this.audienceLabel(event), group);
        audience.className = 'workbook-session-audience';
        input.addEventListener('change', () => this.invalidate());
        this.checks.push({ event, input });
      }
    }
    const footer = this.node('div', '', dialog);
    footer.className = 'report-actions workbook-export-actions';
    this.previewButton = this.button('Preview selection', footer, () => this.preview());
    this.saveButton = this.button('Download Excel', footer, () => this.save());
    this.saveButton.className = 'primary-button';
    this.saveButton.disabled = true;
    this.status = this.node('p', '', dialog);
    this.status.className = 'workbook-status';
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');
    this.previewHeading = this.node('h3', 'Workbook preview', dialog);
    this.previewHeading.className = 'workbook-preview-heading';
    this.previewHeading.hidden = true;
    this.previewList = this.node('ul', '', dialog);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      this.close();
    });
    this.onOffline = () => this.invalidate();
    this.window?.addEventListener('offline', this.onOffline);
    this.invalidate();
    dialog.showModal();
    this.previewButton.focus();
  }
  audienceLabel(event) {
    return `Attendance participants: ${EventAudiencePolicy.label(event)}${event.audienceGroups ? '' : ' · Course assignment not confirmed'}`;
  }
  invalidate() {
    this.finishPreview?.();
    this.finishPreview = null;
    this.version++;
    this.stop?.();
    this.stop = null;
    clearTimeout(this.timeout);
    this.reports = null;
    this.saveButton.disabled = true;
    this.previewList.replaceChildren();
    if (this.previewHeading) this.previewHeading.hidden = true;
    const selected = this.checks.filter((item) => item.input.checked).length;
    this.selectionCount.textContent = `${selected} selected`;
    this.status.textContent = `${selected} session${selected === 1 ? '' : 's'} selected. Preview to check participants before downloading.`;
  }
  preview() {
    if (this.busy || !this.can()) return;
    this.invalidate();
    const sessions = this.checks.filter((item) => item.input.checked).map((item) => item.event);
    if (!sessions.length || sessions.length > 30) {
      this.status.textContent = 'Choose 1–30 sessions.';
      return;
    }
    if (!this.online() || !this.context().studentsReady) {
      this.status.textContent =
        'Connect and wait for the full student directory to be verified, then preview again.';
      return;
    }
    this.finishPreview = beginButtonProgress(this.previewButton);
    const version = this.version,
      events = this.context().events;
    const filters = { sort: 'last-name-asc' };
    let verifiedEvents, verifiedRecords;
    const fail = (message) => {
      if (version !== this.version || !this.dialog) return;
      this.reports = null;
      this.saveButton.disabled = true;
      this.finishPreview?.();
      this.finishPreview = null;
      this.status.textContent = message;
      clearTimeout(this.timeout);
      this.stop?.();
      this.stop = null;
      this.version++;
    };
    this.status.textContent = 'Verifying selected sessions and all attendance records…';
    this.timeout = setTimeout(
      () => fail('Verification timed out. Check your connection and preview again.'),
      20000
    );
    try {
      this.stop = this.repository.watchSessions(
        sessions,
        (event) => this.service.eventIds(event, events),
        (update) => {
          if (version !== this.version || !this.dialog) return;
          if (!this.can() || !this.online() || !this.context().studentsReady) {
            fail('Verification unavailable. Reconnect and preview again.');
            return;
          }
          if (update.oversized || (update.kind === 'event' && !update.exists)) {
            fail(
              'A selected event is unavailable or exceeds the 5,000-record limit. Narrow your selection.'
            );
            return;
          }
          if (update.kind === 'event') verifiedEvents = update.verified ? update.events : null;
          else verifiedRecords = update.verified ? update.records : null;
          this.reports = null;
          this.saveButton.disabled = true;
          if (!verifiedEvents || !verifiedRecords) {
            this.status.textContent = 'Waiting for server verification…';
            return;
          }
          try {
            const verifiedAt = new Date();
            const reports = verifiedEvents.map((event) =>
              this.service.snapshot({
                event,
                records: verifiedRecords.filter((record) => record.reportSessionId === event.id),
                students: this.context().students,
                filters,
                verifiedAt,
              })
            );
            const count = reports.reduce((sum, report) => sum + report.rows.length, 0);
            if (count > 5000)
              throw new Error('More than 5,000 student rows. Select fewer sessions.');
            this.finishPreview?.();
            this.finishPreview = null;
            this.reports = reports;
            clearTimeout(this.timeout);
            this.previewList.replaceChildren();
            if (this.previewHeading) this.previewHeading.hidden = false;
            for (const report of reports) {
              const result = this.node(
                'li',
                `${report.event.name} · Attendance participants: ${report.event.audience}${report.event.courseAssignmentConfirmed ? '' : ' · Course assignment not confirmed'}`,
                this.previewList
              );
              this.node(
                'small',
                `${report.event.date} · ${report.filters.session} · ${report.rows.length} student${report.rows.length === 1 ? '' : 's'} · ${report.totals.present} attended (${report.totals.late} late) · ${report.totals.absent} absent · ${report.totals.pending} pending · ${report.totals.review} need review`,
                result
              );
            }
            this.status.textContent = `Verified: ${reports.length} worksheet${reports.length === 1 ? '' : 's'} · ${count} student row${count === 1 ? '' : 's'}. Ready to download.`;
            this.saveButton.disabled = this.busy;
          } catch (error) {
            fail(error.message);
          }
        },
        () => fail('Server verification failed. Check permissions/connection and preview again.')
      );
    } catch (error) {
      fail(error.message);
    }
  }
  async save() {
    return withButtonProgress(
      () => this.saveButton,
      async () => {
        if (
          this.busy ||
          !this.reports ||
          !this.dialog ||
          !this.can() ||
          !this.online() ||
          !this.context().studentsReady
        )
          return;
        const reports = this.reports,
          version = this.version;
        this.busy = true;
        this.saveButton.disabled = true;
        this.saveButton.textContent = 'Preparing Excel…';
        try {
          const bytes = await this.exporter.generateSessions(reports);
          if (
            !this.dialog ||
            version !== this.version ||
            !this.can() ||
            !this.online() ||
            !this.context().studentsReady
          )
            return;
          const dates = reports.map((report) => report.event.date).sort();
          const result = await this.files.deliver(
            bytes,
            `Presence-attendance-${dates[0]}-to-${dates.at(-1)}.xlsx`
          );
          this.notify(
            result.cancelled ? 'Save cancelled' : 'Excel ready',
            result.cancelled
              ? 'No workbook was saved.'
              : `${reports.length} session worksheets in one workbook. Save/download started.`
          );
        } catch (error) {
          this.notify('Unable to export Excel', error.message || 'Please retry.');
        } finally {
          this.busy = false;
          if (this.dialog) {
            this.saveButton.textContent = 'Download Excel';
            this.saveButton.disabled = !this.reports;
          }
        }
      }
    );
  }
  close() {
    this.finishPreview?.();
    this.finishPreview = null;
    if (this.onOffline) this.window?.removeEventListener('offline', this.onOffline);
    this.version++;
    this.stop?.();
    this.stop = null;
    clearTimeout(this.timeout);
    this.reports = null;
    if (this.dialog) {
      this.dialog.close();
      this.dialog.remove();
      this.dialog = null;
    }
  }
}
