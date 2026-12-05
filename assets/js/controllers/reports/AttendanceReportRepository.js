import {
  collection,
  doc,
  query,
  where,
  limit,
  onSnapshot,
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js';

// A report must verify the complete event, not the Attendance Line's paged window.
export class AttendanceReportRepository {
  static maximumRecords = 5000;
  constructor(db, { getActor = () => null, now = Date.now } = {}) {
    this.db = db;
    this.getActor = getActor;
    this.now = now;
    this.rosterCache = new Map();
  }
  clearCache() {
    this.rosterCache.clear();
    this.cacheActor = null;
  }
  rosterKey(event) {
    return JSON.stringify([
      event.id,
      event.rosterId,
      event.rosterVersion,
      event.rosterCapturedAt?.toMillis?.() ?? null,
    ]);
  }
  cachedRoster(key, actor) {
    const entry = this.rosterCache.get(key);
    if (!actor || actor !== this.cacheActor || !entry) return null;
    if (this.now() < entry.at || this.now() - entry.at >= 300000) {
      this.rosterCache.delete(key);
      return null;
    }
    return entry.snapshot;
  }
  rememberRoster(key, snapshot, actor) {
    if (!actor || this.getActor() !== actor) return;
    if (this.cacheActor !== actor) this.clearCache();
    this.cacheActor = actor;
    this.rosterCache.delete(key);
    this.rosterCache.set(key, { snapshot, at: this.now() });
    while (this.rosterCache.size > 30)
      this.rosterCache.delete(this.rosterCache.keys().next().value);
  }
  watchSessions(sessions, idsFor, receive, fail) {
    const events = new Map(),
      records = new Map(),
      stops = [];
    try {
      for (const session of sessions)
        stops.push(
          this.watch(
            session.id,
            idsFor(session),
            (update) => {
              if (update.kind === 'event') {
                events.set(session.id, update);
                receive({
                  kind: 'event',
                  exists: [...events.values()].every((item) => item.exists),
                  event: events.get(sessions[0].id)?.event || null,
                  events: sessions.map((item) => events.get(item.id)?.event).filter(Boolean),
                  verified:
                    events.size === sessions.length &&
                    [...events.values()].every((item) => item.verified && item.exists),
                });
              } else {
                records.set(session.id, update);
                const combined = sessions.flatMap((item) =>
                  (records.get(item.id)?.records || []).map((record) => ({
                    ...record,
                    reportSessionId: item.id,
                  }))
                );
                receive({
                  kind: 'attendance',
                  records: combined,
                  verified:
                    records.size === sessions.length &&
                    [...records.values()].every((item) => item.verified),
                  oversized:
                    combined.length > AttendanceReportRepository.maximumRecords ||
                    [...records.values()].some((item) => item.oversized),
                });
              }
            },
            fail
          )
        );
    } catch (error) {
      stops.forEach((stop) => stop());
      throw error;
    }
    return () => stops.forEach((stop) => stop());
  }
  watch(eventId, eventIds, receive, fail) {
    if (!eventId || eventIds.length > 30)
      throw new Error('Too many duplicate event schedules. Review the events before exporting.');
    const stops = [];
    let rosterStop,
      rosterKey,
      rosterSnapshot,
      eventSnapshot,
      closed = false;
    const actor = this.getActor();
    if (actor !== this.cacheActor) this.clearCache();
    const failWatch = (error) => {
      this.clearCache();
      stops.forEach((stop) => stop());
      fail(error);
    };
    const active = () => {
      if (closed) return false;
      if (this.getActor() !== actor) {
        failWatch(new Error('Account changed. Reopen the attendance report.'));
        return false;
      }
      return true;
    };
    const publishEvent = () => {
      if (!active() || !eventSnapshot) return;
      const event = eventSnapshot.exists()
        ? { ...eventSnapshot.data(), id: eventSnapshot.id }
        : null;
      const roster = rosterSnapshot?.exists() ? rosterSnapshot.data() : null;
      const rosterReady =
        !event?.rosterId ||
        (roster?.rosterVersion === event.rosterVersion &&
          roster.eventId === event.id &&
          roster.attendanceRoster &&
          (!event.audienceGroups || roster.rosterCourses) &&
          !rosterSnapshot.metadata.fromCache &&
          !rosterSnapshot.metadata.hasPendingWrites);
      if (event?.rosterId && rosterReady && !this.rosterCache.has(rosterKey))
        this.rememberRoster(rosterKey, rosterSnapshot, actor);
      receive({
        kind: 'event',
        exists: Boolean(event),
        event: event?.rosterId
          ? {
              ...event,
              attendanceRoster: rosterReady ? roster.attendanceRoster : undefined,
              ...(event.audienceGroups
                ? { rosterCourses: rosterReady ? roster.rosterCourses : undefined }
                : {}),
            }
          : event,
        verified:
          Boolean(rosterReady) &&
          !eventSnapshot.metadata.fromCache &&
          !eventSnapshot.metadata.hasPendingWrites,
      });
    };
    stops.push(() => {
      closed = true;
      rosterStop?.();
    });
    try {
      stops.push(
        onSnapshot(
          doc(this.db, 'events', eventId),
          { includeMetadataChanges: true },
          (snapshot) => {
            if (!active()) return;
            eventSnapshot = snapshot;
            const event = snapshot.exists() ? { ...snapshot.data(), id: snapshot.id } : null;
            const nextRosterKey = event?.rosterId ? this.rosterKey(event) : null;
            if (nextRosterKey !== rosterKey) {
              rosterStop?.();
              rosterStop = null;
              rosterSnapshot = null;
              rosterKey = nextRosterKey;
              if (event?.rosterId) {
                const watchedKey = rosterKey;
                rosterSnapshot = this.cachedRoster(rosterKey, actor);
                if (rosterSnapshot) {
                  publishEvent();
                  return;
                }
                rosterStop = onSnapshot(
                  doc(this.db, 'eventRosters', event.rosterId),
                  { includeMetadataChanges: true },
                  (update) => {
                    if (!active() || rosterKey !== watchedKey) return;
                    rosterSnapshot = update;
                    this.rosterCache.delete(rosterKey);
                    publishEvent();
                  },
                  failWatch
                );
              }
            }
            publishEvent();
          },
          failWatch
        )
      );
      const filter =
        eventIds.length === 1 ? where('eventId', '==', eventId) : where('eventId', 'in', eventIds);
      stops.push(
        onSnapshot(
          query(
            collection(this.db, 'attendance'),
            filter,
            limit(AttendanceReportRepository.maximumRecords + 1)
          ),
          { includeMetadataChanges: true },
          (snapshot) => {
            if (!active()) return;
            receive({
              kind: 'attendance',
              records: snapshot.docs.map((item) => ({ ...item.data(), id: item.id })),
              verified: !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites,
              oversized: snapshot.docs.length > AttendanceReportRepository.maximumRecords,
            });
          },
          failWatch
        )
      );
    } catch (error) {
      stops.forEach((stop) => stop());
      throw error;
    }
    return () => stops.forEach((stop) => stop());
  }
}
