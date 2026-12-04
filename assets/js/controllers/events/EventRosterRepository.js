// Full rosters stay in Firestore's restricted collection. Students receive only
// their own entry from the authenticated API, cached by the roster revision.
export class EventRosterRepository {
  constructor({ loadRoster, loadEligibility, uid } = {}) {
    Object.assign(this, { loadRoster, loadEligibility, uid });
    this.cache = new Map();
    this.pending = new Map();
  }
  key(event) {
    return `${event.id}:${event.rosterVersion || 0}:${event.rosterCapturedAt?.toMillis?.() || ''}`;
  }
  async hydrate(events) {
    const privateEvents = events.filter(event => event.rosterId);
    const missing = privateEvents.filter(event => !this.cache.has(this.key(event)) && !this.pending.has(this.key(event)));
    if (this.loadRoster) {
      for (const event of missing) {
        const promise = (async () => {
          const roster = await this.loadRoster(event.rosterId);
          if (!roster || roster.rosterVersion !== event.rosterVersion) throw Error('Event participants changed. Refresh and try again.');
          this.cache.set(this.key(event), roster.attendanceRoster);
        })();
        this.pending.set(this.key(event), promise);
      }
    } else {
      for (let offset = 0; offset < missing.length; offset += 30) {
        const batch = missing.slice(offset, offset + 30);
        const promise = (async () => {
          const result = await this.loadEligibility(batch.map(event => event.id));
          for (const event of batch) {
            const own = result.entries.find(entry => entry.eventId === event.id);
            if (!own || own.rosterVersion !== event.rosterVersion) throw Error('Event participants changed. Refresh and try again.');
            this.cache.set(this.key(event), own.section ? { [this.uid]: own.section } : {});
          }
        })();
        for (const event of batch) this.pending.set(this.key(event), promise);
      }
    }
    const waiting = privateEvents.map(event => [this.key(event), this.pending.get(this.key(event))]);
    const results = await Promise.allSettled(waiting.map(([, promise]) => promise));
    for (const [key, promise] of waiting) {
      if (this.pending.get(key) === promise) this.pending.delete(key);
    }
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    return events.map(event => event.rosterId
      ? { ...event, attendanceRoster: this.cache.get(this.key(event)), rosterPending: false } : event);
  }
}

export function stagePrivateEventRoster(batch, reference, record, { rosterReference, deleteField, options } = {}) {
  const { attendanceRoster, rosterPending, ...publicRecord } = record;
  publicRecord.rosterPrivacy = true;
  if (attendanceRoster) {
    publicRecord.rosterId = reference.id;
    batch.set(rosterReference(reference.id), { eventId: reference.id, attendanceRoster,
      rosterVersion: record.rosterVersion || 0, rosterCapturedAt: record.rosterCapturedAt });
    if (options) publicRecord.attendanceRoster = deleteField();
  }
  batch.set(reference, publicRecord, options ? { mergeFields: Object.keys(publicRecord) } : undefined);
}
