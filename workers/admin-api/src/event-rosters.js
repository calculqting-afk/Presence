import { SafeError } from './firebase.js';
import { ResetService } from './service.js';
import { EventAudiencePolicy } from '../../../assets/js/controllers/events/EventAudiencePolicy.js';

export class EventRosterService {
  constructor(db) {
    this.db = db;
  }
  async eligibility(claims, body) {
    if (
      Object.keys(body).some((key) => key !== 'eventIds') ||
      !Array.isArray(body.eventIds) ||
      body.eventIds.length > 30 ||
      !body.eventIds.every((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id))
    ) {
      throw new SafeError(400, 'Choose up to thirty event sessions.');
    }
    await new ResetService(this.db).authenticate(claims);
    const profile = await this.db.get('students/' + claims.sub, undefined, ['mustChangePassword']);
    if (profile?.active !== true || profile.passwordResetRequired || profile.mustChangePassword)
      throw new SafeError(403, 'An active student account is required.');
    const entries = await Promise.all(
      [...new Set(body.eventIds)].map(async (eventId) => {
        const roster = await this.db.get('eventRosters/' + eventId);
        if (!roster || roster.eventId !== eventId)
          throw new SafeError(409, 'Event participants are unavailable. Refresh the event list.');
        const section = roster.attendanceRoster?.[claims.sub];
        // Return an explicit projection, never the roster or other students' UIDs.
        return {
          eventId,
          rosterVersion: roster.rosterVersion,
          ...(roster.rosterCourses ? { course: roster.rosterCourses[claims.sub] || null } : {}),
          section: EventAudiencePolicy.sections.includes(section) ? section : null,
        };
      })
    );
    return { entries };
  }
}
