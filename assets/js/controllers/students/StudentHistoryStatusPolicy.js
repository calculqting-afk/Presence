import { AttendanceViews } from '../attendance/AttendanceViews.js';
import {
  attendanceMilliseconds,
  attendanceDay,
} from '../../core/attendance/AttendanceTimePolicy.js';
import { DuringAttendancePolicy } from '../../core/attendance/DuringAttendancePolicy.js';

// History presentation only: never changes attendance outcomes, eligibility, or fines.
export class StudentHistoryStatusPolicy {
  static index(records, uid) {
    const result = new Map();
    if (!uid) return result;
    for (const record of records) {
      if (record.studentUid !== uid || !record.eventId) continue;
      const previous = result.get(record.eventId);
      if (!previous || record.id === `${uid}_${record.eventId}`) result.set(record.eventId, record);
    }
    return result;
  }

  static describe({ event, status, attendance: record, coverageConfirmed }, now = Date.now()) {
    const absent = status === 'Absent' || record?.status === 'absent';
    const unknown = !record && !absent;
    const rawIn = record?.checkedInAt || record?.attendedAt;
    const rawOut = record?.checkedOutAt;
    const start = attendanceMilliseconds(rawIn),
      end = attendanceMilliseconds(rawOut);
    const closed = now > AttendanceViews.time(event, 'checkOutClosesAt');
    const steps = [
      this.step('in', 'Check-in', rawIn, event, now, absent, unknown, closed),
      this.step('out', 'Check-out', rawOut, event, now, absent, unknown, closed),
    ];
    let label = status || 'Eligibility unverified',
      reason = '';
    if (Number.isFinite(start) && Number.isFinite(end) && end <= start) {
      for (const step of steps) {
        step.status = 'Needs review';
        step.tone = 'orange';
      }
      reason = 'Check-out is before check-in or has an invalid duration.';
    }
    if (steps.some((step) => step.status === 'Needs review')) {
      label = 'Needs review';
      reason ||= steps.find((step) => step.status === 'Needs review').detail;
    } else if (absent) {
      label = 'Absent';
      reason =
        record?.status === 'absent'
          ? 'This session was marked absent by an administrator.'
          : 'No check-in or check-out was recorded for this session.';
    } else if (!unknown) {
      if (Number.isFinite(start) && Number.isFinite(end)) label = 'Completed';
      else if (Number.isFinite(start)) {
        label = closed ? 'Missing check-out' : 'Awaiting check-out';
        reason = closed
          ? 'Check-in was recorded, but check-out was not recorded before the session closed.'
          : 'Check-in was recorded. Check-out is still pending.';
      } else if (Number.isFinite(end)) {
        label = 'Missing check-in';
        reason = 'Only check-out was recorded. This is partial attendance.';
      } else {
        label = 'Needs review';
        reason = 'The saved record has no verifiable attendance times.';
      }
    } else if (coverageConfirmed === false) {
      reason = 'Historical attendance or eligibility could not be verified.';
    }
    if (record?.arrivalStatus === 'late' && steps[0].status === 'Recorded')
      steps[0].detail = 'Late arrival';
    if (event.duringAttendance?.enabled === true) {
      const during = this.during(event, record, now, absent, unknown);
      steps.splice(1, 0, during);
      if (
        label === 'Completed' &&
        during.status !== 'Confirmed' &&
        during.status !== 'Not applicable'
      )
        label = 'Attended';
      if (during.status === 'Missed')
        reason = [
          reason,
          'During attendance was not confirmed. This checkpoint does not change the saved check-in or check-out.',
        ]
          .filter(Boolean)
          .join(' ');
    }
    return {
      label,
      reason,
      steps,
      color: ['Completed', 'Attended'].includes(label) ? 'green' : 'orange',
    };
  }

  static step(key, description, raw, event, now, absent, unknown, closed) {
    const time = attendanceMilliseconds(raw);
    const step = { key, description, status: 'Unverified', tone: 'muted' };
    if (absent) return { ...step, status: 'Not recorded', tone: 'orange' };
    if (unknown) return step;
    if (raw != null && raw !== '') {
      const wrongDate = Number.isFinite(time) && event.date && attendanceDay(time) !== event.date;
      if (!Number.isFinite(time) || wrongDate || time > now)
        return {
          ...step,
          status: 'Needs review',
          tone: 'orange',
          detail: wrongDate
            ? 'Saved time does not match the event date.'
            : 'Saved time could not be verified.',
        };
      return { ...step, status: 'Recorded', tone: 'green', time };
    }
    return { ...step, status: closed ? 'Missing' : 'Pending', tone: closed ? 'orange' : 'muted' };
  }

  static during(event, record, now, absent, unknown) {
    const step = {
      key: 'during',
      description: 'During attendance',
      status: 'Unverified',
      tone: 'muted',
    };
    if (unknown) return step;
    if (absent) return { ...step, status: 'Not applicable' };
    const checkpoint = event.duringAttendance,
      saved = record?.duringAttendance;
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
        return {
          ...step,
          status: 'Needs review',
          tone: 'orange',
          detail: 'Saved confirmation does not match this checkpoint.',
        };
      return { ...step, status: 'Confirmed', tone: 'green', time };
    }
    const state = DuringAttendancePolicy.state(
      event,
      { ...record, checkedInAt: record?.checkedInAt || record?.attendedAt },
      now
    );
    const status =
      {
        'not-required': 'Not applicable',
        unavailable: 'Needs review',
        scheduled: 'Scheduled',
        open: 'Awaiting confirmation',
        missed: 'Missed',
      }[state] || 'Unverified';
    return {
      ...step,
      status,
      tone: ['Missed', 'Needs review'].includes(status) ? 'orange' : 'muted',
    };
  }
}
