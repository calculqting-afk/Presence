import { StudentHistoryStatusPolicy } from './StudentHistoryStatusPolicy.js';
import { AttendanceViews } from '../attendance/AttendanceViews.js';
import { AbsenceCardsPresenter } from '../attendance/AbsenceCardsPresenter.js';

// Group display only; statuses, visibility, and dismissals still belong to each session.
export class StudentHistoryPresenter {
  static render(records, { escapeHtml: e, formatDate, formatWindow, now = Date.now() }) {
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
            return `<section class="history-session"><div class="history-session-heading"><h4>${e(label)}</h4><span class="badge ${byId.get(event.id).color}">${e(sessionStatus)}</span></div>${this.steps(byId.get(event.id), e)}<div class="event-detail-boxes"><div><span>Time</span><strong>${e(formatWindow(event))}</strong></div><div><span>Location</span><strong>${e(event.location || 'Not specified')}</strong></div><div class="history-detail-full"><span>Audience</span><strong>${e(AbsenceCardsPresenter.audience(event))}</strong></div></div><div class="history-card-actions"><button class="small-button danger" type="button" data-dismiss-history="${e(event.id)}" aria-label="Remove ${e(label)} session from history">Remove ${e(label)} from history</button></div></section>`;
          })
          .join('');
        return `<article class="history-event-card grouped-history-card"><div class="history-card-top"><span class="event-type-badge">${e(first.type || 'School Event')}</span><span class="badge ${color}">${e(status)}</span></div><h3>${e(AttendanceViews.title(first))}</h3><p>${e(first.description || first.notes || 'No description provided.')}</p><div class="event-detail-boxes"><div class="history-detail-full"><span>Date</span><strong>${e(formatDate(first.date))}</strong></div></div>${details}</article>`;
      })
      .join('');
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
