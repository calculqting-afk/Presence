import { EventAudiencePolicy } from './EventAudiencePolicy.js';
import { EventSessionPolicy } from './EventSessionPolicy.js';
import { AttendanceViews } from '../attendance/AttendanceViews.js';
import { duringTime } from '../../core/attendance/DuringAttendancePolicy.js';

// Shared presentation only: this class does not decide attendance eligibility.
export class EventSchedulePresenter {
  constructor({
    formatTime,
    escapeHtml,
    addMinutes,
    now = () => Date.now(),
    inlineParticipants = false,
  }) {
    Object.assign(this, { formatTime, escapeHtml, addMinutes, now, inlineParticipants });
  }
  render(event, events = []) {
    const time = (value) => this.escapeHtml(value ? this.formatTime(value) : 'Not set');
    const group = (title, opening, endingLabel, ending) =>
      `<div class="event-schedule-group"><h4>${title}</h4><dl><div><dt>Opens</dt><dd>${time(opening)}</dd></div><div><dt>${endingLabel}</dt><dd>${time(ending)}</dd></div></dl></div>`;
    const sessions = EventSessionPolicy.related(event, events);
    const mode = EventSessionPolicy.modeLabel(sessions);
    const current = AttendanceViews.state(sessions, this.now()).current;
    return `<p class="event-session-mode">Attendance: ${this.escapeHtml(mode)}</p>${sessions
      .map((session) => {
        const period = EventSessionPolicy.period(session) === 'afternoon' ? 'Afternoon' : 'Morning';
        const checkpoint = session.duringAttendance;
        const localTime = (value) =>
          new Date(duringTime(value) + 8 * 3600000).toISOString().slice(11, 16);
        const during =
          checkpoint?.enabled &&
          Number.isFinite(duringTime(checkpoint.opensAt)) &&
          Number.isFinite(duringTime(checkpoint.closesAt))
            ? group(
                `During · ${this.escapeHtml(checkpoint.label || 'Presence checkpoint')}`,
                localTime(checkpoint.opensAt),
                'Closes',
                localTime(checkpoint.closesAt)
              )
            : '';
        return `<section class="event-session-schedule" aria-label="${period} schedule"><h4 class="event-session-title">${period}${current?.id === session.id ? ' <span>Current session</span>' : ''}</h4><div class="event-schedule" aria-label="${period} attendance schedule">${group('Check-in', session.timeIn, 'Late after', session.checkInCutoff || session.timeOut)}${during}${group('Check-out', session.timeOut, 'Closes', session.checkOutCutoff || (session.timeOut ? this.addMinutes(session.timeOut) : ''))}</div></section>`;
      })
      .join(
        ''
      )}<p class="event-schedule-location"><span>Location</span>${this.escapeHtml(event.location || 'Not set')}</p>${this.participants(event)}`;
  }
  participants(event) {
    const lines = EventAudiencePolicy.participantLines(event);
    if (!this.inlineParticipants)
      return `<div class="event-participants"><strong>Attendance participants</strong>${lines.map((line) => `<p>${this.escapeHtml(line)}</p>`).join('')}</div>`;
    return `<div class="event-participants event-participants-inline" role="group" aria-label="Attendance participants"><span class="event-participants-label"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/><circle cx="9" cy="7" r="4"/></svg>Participants</span><ul class="event-participant-chips" aria-label="Assigned courses and sections">${lines.map((line) => `<li class="event-participant-chip">${this.escapeHtml(line)}</li>`).join('')}</ul></div>`;
  }
}
