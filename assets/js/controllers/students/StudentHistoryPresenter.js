import { StudentHistoryStatusPolicy } from './StudentHistoryStatusPolicy.js';
import { AttendanceViews } from '../attendance/AttendanceViews.js';
import { AbsenceCardsPresenter } from '../attendance/AbsenceCardsPresenter.js';

// Group display only; statuses, visibility, and dismissals still belong to each session.
export class StudentHistoryPresenter {
  static render(records, { escapeHtml: e, formatDate, now = Date.now() }) {
    if (!records.length) return '<div class="empty-state">No finished event history yet.</div>';
    const byId = new Map(
      records.map((record) => [record.event.id, StudentHistoryStatusPolicy.describe(record, now)])
    );
    const groups = AttendanceViews.groups(records.map((record) => record.event)).sort((a, b) =>
      (b[0].date || '').localeCompare(a[0].date || '')
    );
    return groups
      .map((sessions) => {
        const first = sessions[0],
          statuses = new Set(sessions.map((event) => byId.get(event.id).label));
        const status = statuses.size === 1 ? [...statuses][0] : 'Mixed attendance';
        const color = ['Attended', 'Completed'].includes(status)
          ? 'green'
          : status === 'Mixed attendance'
            ? 'blue'
            : 'orange';
        const details = sessions
          .map((event) => {
            const sessionStatus = byId.get(event.id).label,
              label = AttendanceViews.label(event);
            return `<section class="history-session"><div class="history-session-heading"><h4>${e(label)}</h4>${sessions.length > 1 ? `<span class="badge ${byId.get(event.id).color}">${e(sessionStatus)}</span>` : ''}</div>${this.steps(byId.get(event.id), e)}${this.schedule(event, e)}<dl class="history-session-facts"><div><dt>Location</dt><dd>${e(event.location || 'Not specified')}</dd></div><div><dt>Audience</dt><dd>${e(AbsenceCardsPresenter.audience(event))}</dd></div></dl><div class="history-card-actions"><button class="small-button danger" type="button" data-dismiss-history="${e(event.id)}" aria-label="Remove ${e(label)} session from history">Remove ${e(label)} from history</button></div></section>`;
          })
          .join('');
        return `<article class="history-event-card grouped-history-card"><div class="history-card-top"><span class="event-type-badge">${e(first.type || 'School Event')}</span><span class="badge ${color}">${e(status)}</span></div><h3>${e(AttendanceViews.title(first))}</h3><p>${e(first.description || first.notes || 'No description provided.')}</p><p class="history-event-date"><span>Date</span><strong>${e(formatDate(first.date))}</strong></p>${details}</article>`;
      })
      .join('');
  }
  static milliseconds(value) {
    if (value == null || value === '' || typeof value === 'boolean') return NaN;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.toDate === 'function') return +value.toDate();
    if (typeof value.seconds === 'number') return value.seconds * 1000;
    return +new Date(value);
  }
  static clockMilliseconds(clock) {
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(clock || '')
      ? Date.parse(`2000-01-01T${clock}:00+08:00`)
      : NaN;
  }
  static scheduleTime(clock, timestamp) {
    const clockTime = this.clockMilliseconds(clock);
    const time = Number.isFinite(clockTime) ? clockTime : this.milliseconds(timestamp);
    return Number.isFinite(time) && Number.isFinite(+new Date(time))
      ? new Intl.DateTimeFormat('en-PH', {
          timeZone: 'Asia/Manila',
          hour: 'numeric',
          minute: '2-digit',
        }).format(time)
      : 'Not set';
  }
  static schedule(event, e) {
    const checkoutOpening = this.milliseconds(event.closeAt);
    const closing =
      event.checkOutClosesAt ??
      (Number.isFinite(checkoutOpening) ? checkoutOpening : this.clockMilliseconds(event.timeOut)) +
        15 * 60000;
    const savedLateCutoff = this.scheduleTime('', event.lateAfterAt ?? event.checkInClosesAt);
    const lateCutoff =
      savedLateCutoff === 'Not set'
        ? this.scheduleTime(event.checkInCutoff || event.timeOut, event.closeAt)
        : savedLateCutoff;
    const row = (label, opens, cutoff, cutoffLabel, className = '') =>
      `<tr${className ? ` class="${className}"` : ''}><th scope="row">${label}</th><td>${e(opens)}</td><td><strong>${e(cutoff)}</strong><span>${cutoffLabel}</span></td></tr>`;
    const during =
      event.duringAttendance?.enabled === true
        ? row(
            'During window',
            this.scheduleTime('', event.duringAttendance.opensAt),
            this.scheduleTime('', event.duringAttendance.closesAt),
            'Closes',
            'history-schedule-during'
          )
        : '';
    return `<section class="history-attendance-schedule" aria-label="Attendance schedule"><div class="history-schedule-heading"><h4>Attendance schedule</h4><span>Philippine time</span></div><table class="history-schedule-table"><thead><tr><th scope="col">Requirement</th><th scope="col">Opens</th><th scope="col">Cutoff</th></tr></thead><tbody>${row('Check-in', this.scheduleTime(event.timeIn, event.openAt), lateCutoff, 'Late after')}${during}${row('Check-out', this.scheduleTime(event.timeOut, event.closeAt), this.scheduleTime(event.checkOutCutoff, closing), 'Closes')}</tbody></table></section>`;
  }
  static steps(result, e) {
    const rows = result.steps
      .map((step) => {
        const time = Number.isFinite(step.time)
          ? new Intl.DateTimeFormat('en-PH', {
              timeZone: 'Asia/Manila',
              hour: 'numeric',
              minute: '2-digit',
            }).format(step.time)
          : '';
        const icon = step.tone === 'green' ? '✓' : step.tone === 'orange' ? '!' : '–';
        return `<div class="history-attendance-step history-step-${step.tone}" data-history-step="${step.key}"><span class="history-step-icon" aria-hidden="true">${icon}</span><div class="history-step-name"><strong>${e(step.key.toUpperCase())}</strong><span>${e(step.description)}</span></div><div class="history-step-result"><strong>${e(step.status)}</strong>${time ? `<span>${e(time)}</span>` : ''}${step.detail ? `<span>${e(step.detail)}</span>` : ''}</div></div>`;
      })
      .join('');
    return `<div class="history-attendance-steps" aria-label="Attendance steps">${rows}</div>${result.reason ? `<p class="history-attendance-reason">${e(result.reason)}</p>` : ''}`;
  }
}
