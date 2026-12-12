export class AttendanceCheckInWriter {
  constructor(dependencies) {
    Object.assign(this, dependencies);
  }
  async write(reference, payload) {
    return this.writeAction(
      reference,
      payload,
      undefined,
      payload.studentUid,
      payload.eventId,
      'in'
    );
  }
  async writeCheckout(reference, payload, options, studentUid, eventId) {
    return this.writeAction(reference, payload, options, studentUid, eventId, 'out');
  }
  async writeAction(reference, payload, options, studentUid, eventId, action) {
    const batch = this.writeBatch(this.db);
    if (options) batch.set(reference, payload, options);
    else batch.set(reference, payload);
    batch.set(this.doc(this.db, 'attendancePushOutbox', reference.id + '_' + action), {
      attendanceId: reference.id,
      studentUid,
      eventId,
      ...(action === 'out' ? { action } : {}),
      method: 'student_button',
      requestedAt: this.serverTimestamp(),
      dueAt: 0,
    });
    await batch.commit();
    // The private job is already durable. A lost wake-up is recovered by cron;
    // push delivery must never delay or change the acknowledged attendance UI.
    void Promise.resolve()
      .then(() => (action === 'in' ? this.wake?.(eventId) : this.wake?.(eventId, action)))
      .catch(() => {});
  }
}
