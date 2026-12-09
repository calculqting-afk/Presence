// The server remains authoritative. Only new check-ins use write-first submission;
// checkout keeps preflight validation, and failed writes always reconcile safely.
export class AttendanceSubmissionService {
  constructor({ read, write, readAcknowledged, onWaiting = () => {}, waitMs = 12000 }) {
    Object.assign(this, { read, write, readAcknowledged, onWaiting, waitMs });
    this.pending = new Set();
  }
  submit(request) {
    return this.submitRecord(request, false);
  }
  async submitCheckIn(request) {
    if (
      request.payload?.status !== 'checked-in' ||
      request.validatePrevious ||
      Object.keys(request.options || {}).length
    )
      throw new Error('The fast check-in path accepts only a new, unmerged check-in.');
    return this.submitRecord(request, true);
  }
  async submitRecord(
    { reference, matches, payload, options, validatePrevious = () => {} },
    writeFirst
  ) {
    if (this.pending.has(reference.id)) return { state: 'busy' };
    this.pending.add(reference.id);
    try {
      if (!writeFirst) {
        let previous;
        try {
          previous = await this.read(reference);
        } catch (error) {
          error.attendanceStage = 'preflight';
          throw error;
        }
        if (previous.exists() && matches(previous.data()))
          return { state: 'existing', snapshot: previous };
        validatePrevious(previous);
      }
      const timer = setTimeout(() => this.onWaiting(reference), this.waitMs);
      try {
        await this.write(reference, payload, options);
      } catch (error) {
        // Another tab may have won the write, or the acknowledgement was lost.
        try {
          const saved = await this.read(reference);
          if (saved.exists() && matches(saved.data()))
            return { state: 'existing', snapshot: saved };
        } catch {
          if (['unavailable', 'deadline-exceeded', 'network-request-failed'].includes(error.code))
            return { state: 'unknown' };
        }
        error.attendanceStage = 'write';
        throw error;
      } finally {
        clearTimeout(timer);
      }
      if (writeFirst) {
        try {
          const cached = await this.readAcknowledged?.(reference);
          if (
            cached?.exists() &&
            cached.metadata?.hasPendingWrites === false &&
            matches(cached.data())
          )
            return { state: 'saved', snapshot: cached };
        } catch {
          // The write was accepted. The existing listener supplies exact server
          // timestamps if the local cache is unavailable or has another pending write.
        }
        return { state: 'acknowledged' };
      }
      try {
        const saved = await this.read(reference);
        if (saved.exists() && matches(saved.data())) return { state: 'saved', snapshot: saved };
      } catch {
        /* The acknowledged write succeeded even if the extra read failed. */
      }
      return { state: 'confirmation-pending' };
    } finally {
      this.pending.delete(reference.id);
    }
  }
}
