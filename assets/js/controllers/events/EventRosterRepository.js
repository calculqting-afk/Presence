import { CoursePolicy } from '../../core/students/CoursePolicy.js';
// Full rosters stay in Firestore's restricted collection. Students receive only
// their own entry from the authenticated API, cached by the roster revision.
export class EventRosterRepository {
  constructor({ loadRoster, loadEligibility, uid, storage, now = Date.now } = {}) {
    Object.assign(this, { loadRoster, loadEligibility, uid, storage, now });
    this.cache = new Map();
    this.pending = new Map();
    this.courseCache = new Map();
    this.storedEntries = new Map();
    if (!loadRoster && uid) {
      try {
        const saved = JSON.parse(storage?.getItem('presence-event-eligibility-v1') || 'null');
        if (saved?.uid === uid && Array.isArray(saved.entries)) {
          for (const entry of saved.entries.slice(-200)) {
            if (
              typeof entry.key === 'string' &&
              entry.key.length <= 300 &&
              Number.isFinite(entry.expiresAt) &&
              entry.expiresAt > now() &&
              entry.expiresAt <= now() + 1800000 &&
              (entry.section === null ||
                ['1A', '1B', '2A', '2B', '3A', '3B', '4A', '4B'].includes(entry.section))
            ) {
              this.storedEntries.set(entry.key, entry);
              this.cache.set(entry.key, entry.section ? { [uid]: entry.section } : {});
              if (entry.course) this.courseCache.set(entry.key, { [uid]: entry.course });
            }
          }
        }
      } catch {
        /* Browser storage is optional. Normal reads remain available. */
      }
    }
  }
  persistOwnEntry(key, section, course) {
    if (this.loadRoster || !this.uid) return;
    this.storedEntries.set(key, {
      key,
      section,
      ...(course ? { course } : {}),
      expiresAt: this.now() + 1800000,
    });
    try {
      this.storage?.setItem(
        'presence-event-eligibility-v1',
        JSON.stringify({
          uid: this.uid,
          entries: [...this.storedEntries.values()]
            .filter((entry) => entry.expiresAt > this.now())
            .slice(-200),
        })
      );
    } catch {
      /* A full or disabled storage must not block attendance preparation. */
    }
  }
  key(event) {
    return `${event.id}:${event.rosterVersion || 0}:${event.rosterCapturedAt?.toMillis?.() || ''}`;
  }
  async hydrate(events) {
    const privateEvents = events.filter((event) => event.rosterId);
    for (const event of privateEvents) {
      const key = this.key(event),
        saved = this.storedEntries.get(key);
      if (
        (saved && saved.expiresAt <= this.now()) ||
        (event.audienceGroups && this.cache.get(key)?.[this.uid] && !this.courseCache.has(key))
      ) {
        this.cache.delete(key);
        this.courseCache.delete(key);
        this.storedEntries.delete(key);
      }
    }
    const missing = privateEvents.filter(
      (event) => !this.cache.has(this.key(event)) && !this.pending.has(this.key(event))
    );
    if (this.loadRoster) {
      for (const event of missing) {
        const promise = (async () => {
          const roster = await this.loadRoster(event.rosterId);
          if (!roster || roster.rosterVersion !== event.rosterVersion)
            throw Error('Event participants changed. Refresh and try again.');
          if (event.audienceGroups && !roster.rosterCourses)
            throw Error('Event course assignment is unavailable. Refresh and retry.');
          this.cache.set(this.key(event), roster.attendanceRoster);
          this.courseCache.set(this.key(event), roster.rosterCourses || {});
        })();
        this.pending.set(this.key(event), promise);
      }
    } else {
      for (let offset = 0; offset < missing.length; offset += 30) {
        const batch = missing.slice(offset, offset + 30);
        const promise = (async () => {
          const result = await this.loadEligibility(batch.map((event) => event.id));
          for (const event of batch) {
            const own = result.entries.find((entry) => entry.eventId === event.id);
            if (!own || own.rosterVersion !== event.rosterVersion)
              throw Error('Event participants changed. Refresh and try again.');
            this.cache.set(this.key(event), own.section ? { [this.uid]: own.section } : {});
            const course = CoursePolicy.normalize(own.course);
            if (event.audienceGroups && own.section && !course)
              throw Error('Event course assignment is unavailable. Refresh and retry.');
            this.courseCache.set(
              this.key(event),
              own.section && course ? { [this.uid]: course } : {}
            );
            this.persistOwnEntry(this.key(event), own.section || null, course);
          }
        })();
        for (const event of batch) this.pending.set(this.key(event), promise);
      }
    }
    const waiting = privateEvents.map((event) => [
      this.key(event),
      this.pending.get(this.key(event)),
    ]);
    const results = await Promise.allSettled(waiting.map(([, promise]) => promise));
    for (const [key, promise] of waiting) {
      if (this.pending.get(key) === promise) this.pending.delete(key);
    }
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    return events.map((event) =>
      event.rosterId
        ? {
            ...event,
            attendanceRoster: this.cache.get(this.key(event)),
            ...(event.audienceGroups
              ? { rosterCourses: this.courseCache.get(this.key(event)) || {} }
              : {}),
            rosterPending: false,
          }
        : event
    );
  }
}

export function stagePrivateEventRoster(
  batch,
  reference,
  record,
  { rosterReference, deleteField, options, previous } = {}
) {
  const { attendanceRoster, rosterCourses, rosterPending, ...publicRecord } = record;
  publicRecord.rosterPrivacy = true;
  if (attendanceRoster) {
    publicRecord.rosterId = reference.id;
    const unchanged =
      options &&
      previous?.rosterId === reference.id &&
      previous.rosterVersion === record.rosterVersion &&
      previous.rosterCapturedAt === record.rosterCapturedAt &&
      previous.attendanceRoster === attendanceRoster &&
      previous.rosterCourses === rosterCourses;
    if (!unchanged)
      batch.set(rosterReference(reference.id), {
        eventId: reference.id,
        attendanceRoster,
        ...(rosterCourses ? { rosterCourses } : {}),
        rosterVersion: record.rosterVersion || 0,
        rosterCapturedAt: record.rosterCapturedAt,
      });
    if (options) publicRecord.attendanceRoster = deleteField();
  }
  batch.set(
    reference,
    publicRecord,
    options ? { mergeFields: Object.keys(publicRecord) } : undefined
  );
}
