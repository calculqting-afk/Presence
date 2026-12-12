import { AttendanceViews } from '../attendance/AttendanceViews.js';
import {
  attendanceMilliseconds,
  attendanceDay,
  attendanceTimeIssue,
} from '../../core/attendance/AttendanceTimePolicy.js';
import { DuringAttendancePolicy } from '../../core/attendance/DuringAttendancePolicy.js';

// Presentation only. Eligibility, persistence, filters and checkout handlers stay with their controllers.
export class StudentAttendancePresenter {
  static render({ record, event, status, color, readyToCheckOut }, options, now = Date.now()) {
    const { escapeHtml: e, formatTime, addMinutes, formatDuration } = options;
    event = { ...event, date: event.date || record.eventDate };
    const rawIn = record.checkedInAt || record.attendedAt;
    const start = attendanceMilliseconds(rawIn),
      end = attendanceMilliseconds(record.checkedOutAt);
    const issue = attendanceTimeIssue(record, event);
    const invalid =
      (rawIn != null && !Number.isFinite(start)) ||
      (record.checkedOutAt != null && !Number.isFinite(end));
    const absent = record.status === 'absent';
    const review = Boolean(issue || invalid);
    const closing = AttendanceViews.time(event, 'checkOutClosesAt');
    const windowKnown = Number.isFinite(closing);
    const closed = windowKnown && now > closing;
    const missedCheckout =
      !absent &&
      record.status === 'checked-in' &&
      Number.isFinite(start) &&
      !record.checkedOutAt &&
      closed;
    const day =
      event.date || record.eventDate || attendanceDay(rawIn) || attendanceDay(record.checkedOutAt);
    const label =
      review && !absent
        ? 'Needs review'
        : missedCheckout
          ? 'Missing check-out'
          : {
              'Needs review — missed checkout': 'Missing check-out',
              'Partial attendance — check-in missed': 'Missing check-in',
            }[status] || status;
    const badgeColor =
      (review && !absent) || missedCheckout
        ? 'orange'
        : ['green', 'orange', 'blue', 'gray'].includes(color)
          ? color
          : 'gray';
    const arrival = absent
      ? 'Original recorded time'
      : record.arrivalStatus === 'late'
        ? 'Late arrival'
        : record.arrivalStatus === 'present'
          ? 'Present · On time'
          : 'Recorded';
    const steps = [
      this.step('in', 'Check-in', rawIn, arrival, day, issue),
      this.step('out', 'Check-out', record.checkedOutAt, 'Recorded', day, issue),
    ];
    if (!record.checkedOutAt && windowKnown && !closed && Number.isFinite(start) && !absent) {
      steps[1].status = 'Pending';
      steps[1].tone = 'muted';
    }
    if (event.duringAttendance?.enabled === true)
      steps.splice(1, 0, this.duringStep(event, record, rawIn, now));
    const rows = steps.map((step) => this.row(step, e)).join('');
    const duration =
      !absent && !review && Number.isFinite(start) && Number.isFinite(end)
        ? formatDuration(rawIn, record.checkedOutAt)
        : !absent &&
            !review &&
            Number.isFinite(start) &&
            !record.checkedOutAt &&
            windowKnown &&
            !closed &&
            !status.startsWith('Needs review')
          ? 'In progress'
          : 'Not available';
    const clock = (value, timestamp) =>
      value ? formatTime(value) : this.time(timestamp) || 'Not set';
    const during =
      event.duringAttendance?.enabled === true
        ? `<div class="student-attendance-during-window"><span>During window</span><strong>${e(this.time(event.duringAttendance.opensAt) || 'Not set')} – ${e(this.time(event.duringAttendance.closesAt) || 'Not set')}</strong></div>`
        : '';
    const schedule = `<section class="student-attendance-schedule" aria-label="Attendance schedule and duration"><div class="student-attendance-schedule-heading"><h4>Attendance schedule</h4><span>Philippine time</span></div><div class="student-attendance-windows"><section><h5>Check-in</h5><dl><div><dt>Opens</dt><dd>${e(clock(event.timeIn, event.openAt))}</dd></div><div><dt>Late after</dt><dd>${e(clock(event.checkInCutoff || event.timeOut, event.checkInClosesAt))}</dd></div></dl></section><section><h5>Check-out</h5><dl><div><dt>Opens</dt><dd>${e(clock(event.timeOut, event.closeAt))}</dd></div><div><dt>Closes</dt><dd>${e(clock(event.checkOutCutoff || (event.timeOut ? addMinutes(event.timeOut) : ''), event.checkOutClosesAt))}</dd></div></dl></section></div>${during}<dl class="student-attendance-duration"><div><dt>Recorded duration</dt><dd>${e(duration)}</dd></div></dl></section>`;
    const note = absent
      ? 'This session was marked absent by an administrator.'
      : review
        ? 'Saved attendance times need administrator review.'
        : label === 'Missing check-in'
          ? 'Only check-out was recorded. This is partial attendance.'
          : label === 'Missing check-out'
            ? 'Check-in was recorded. Check-out was not recorded before the window closed.'
            : '';
    const provenance = [
      record.qrCheckedInBy || record.qrCheckedOutBy
        ? '<span class="badge blue">Admin QR scan</span>'
        : '',
      record.recordSource === 'admin-corrected'
        ? '<span class="badge orange">Manual correction</span>'
        : '',
    ].join('');
    const correction =
      record.recordSource === 'admin-corrected'
        ? `<p class="student-attendance-correction">Corrected by ${e(record.correctedBy || 'Administrator')} · ${e(this.dateTime(record.correctedAt))}${record.correctionReason ? `<br>${e(record.correctionReason)}` : ''}</p>`
        : '';
    const canShowCheckout =
      readyToCheckOut &&
      !closed &&
      !review &&
      !absent &&
      Number.isFinite(start) &&
      !record.checkedOutAt;
    const opening = AttendanceViews.time(event, 'closeAt');
    const waiting =
      !readyToCheckOut &&
      !review &&
      !absent &&
      record.status === 'checked-in' &&
      Number.isFinite(start) &&
      !record.checkedOutAt &&
      now < opening;
    const action = canShowCheckout
      ? `<div class="history-card-actions"><button class="primary-button attendance-action-button" type="button" data-check-out-attendance="${e(record.id)}">Check out</button></div>`
      : waiting
        ? `<div class="history-card-actions"><button class="outline-button attendance-action-button" type="button" disabled>Check-out opens at ${e(clock(event.timeOut, event.closeAt))}</button></div>`
        : '';
    const title = AttendanceViews.title({ ...event, name: event.name || record.eventName });
    return `<article class="history-event-card attendance-record-card compact-attendance-card" data-render-key="${e(record.id || `${record.studentUid}:${record.eventId}`)}"><div class="student-attendance-kicker"><span class="event-type-badge">${e(record.eventType || event.type || 'School Event')}</span><span class="badge ${badgeColor}">${e(label)}</span></div><h3>${e(title)}</h3><div class="student-attendance-context"><span>${e(this.dateLabel(day))}</span><span aria-hidden="true">·</span><span>${e(AttendanceViews.label(event))}</span></div><p class="student-attendance-location">${e(record.location || event.location || 'Location not recorded')}</p>${provenance ? `<div class="student-attendance-provenance">${provenance}</div>` : ''}<div class="student-attendance-steps" aria-label="Recorded attendance">${rows}</div>${note ? `<p class="student-attendance-note">${e(note)}</p>` : ''}${schedule}${correction}${action}</article>`;
  }

  static time(value) {
    const time = attendanceMilliseconds(value);
    return Number.isFinite(time)
      ? new Intl.DateTimeFormat('en-PH', {
          timeZone: 'Asia/Manila',
          hour: 'numeric',
          minute: '2-digit',
        }).format(time)
      : '';
  }
  static dateLabel(day) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(day || '') ? new Date(`${day}T12:00:00+08:00`) : null;
    return date && Number.isFinite(+date)
      ? new Intl.DateTimeFormat('en-PH', {
          timeZone: 'Asia/Manila',
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        }).format(date)
      : 'Date not recorded';
  }
  static dateTime(value) {
    return this.time(value)
      ? `${this.dateLabel(attendanceDay(value))} · ${this.time(value)}`
      : 'Not recorded';
  }
  static step(key, description, raw, detail, day, issue) {
    const stamp = attendanceMilliseconds(raw);
    const step = { key, description, status: 'Not recorded', tone: 'orange' };
    if (raw == null || raw === '') return step;
    if (!Number.isFinite(stamp)) return { ...step, status: 'Needs review', tone: 'orange' };
    const mismatch = day && attendanceDay(stamp) !== day;
    const review = mismatch || issue === 'invalid-duration';
    return {
      ...step,
      time: this.time(raw),
      status: review ? 'Needs review' : 'Recorded',
      tone: review ? 'orange' : 'green',
      detail: mismatch
        ? `Recorded ${this.dateLabel(attendanceDay(stamp))} · date needs review`
        : review
          ? 'Time needs review'
          : detail,
    };
  }
  static duringStep(event, record, rawIn, now) {
    const step = {
      key: 'during',
      description: 'Presence check',
      status: 'Not applicable',
      tone: 'muted',
    };
    if (record.status === 'absent') return step;
    const checkpoint = event.duringAttendance,
      saved = record.duringAttendance;
    if (saved?.confirmedAt) {
      const time = attendanceMilliseconds(saved.confirmedAt);
      if (
        !DuringAttendancePolicy.validWindow(event, checkpoint) ||
        saved.checkpointId !== checkpoint.id ||
        !Number.isFinite(time) ||
        time > now ||
        time < attendanceMilliseconds(checkpoint.opensAt) ||
        time > attendanceMilliseconds(checkpoint.closesAt)
      )
        return { ...step, status: 'Needs review', tone: 'orange' };
      return {
        ...step,
        time: this.time(saved.confirmedAt),
        status: 'Confirmed',
        detail: 'Recorded',
        tone: 'green',
      };
    }
    const state = DuringAttendancePolicy.state(event, { ...record, checkedInAt: rawIn }, now);
    const status =
      {
        'not-required': 'Not applicable',
        unavailable: 'Needs review',
        scheduled: 'Scheduled',
        open: 'Pending',
        missed: 'Missed',
      }[state] || 'Needs review';
    return {
      ...step,
      status,
      tone: ['Missed', 'Needs review'].includes(status) ? 'orange' : 'muted',
    };
  }
  static row(step, e) {
    const icon =
      step.tone === 'green'
        ? '✓'
        : step.tone === 'orange' || step.status === 'Not recorded'
          ? '!'
          : '–';
    return `<div class="student-attendance-step is-${step.tone}" data-attendance-step="${step.key}"><span class="student-attendance-step-icon" aria-hidden="true">${icon}</span><div class="student-attendance-step-name"><strong>${e(step.key.toUpperCase())}</strong><span>${e(step.description)}</span></div><div class="student-attendance-step-result"><strong>${e(step.time || step.status)}</strong>${step.detail ? `<span class="${step.detail === 'Late arrival' ? 'student-attendance-late' : ''}">${e(step.detail)}</span>` : ''}</div></div>`;
  }
}
