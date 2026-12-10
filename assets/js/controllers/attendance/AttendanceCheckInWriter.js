export class AttendanceCheckInWriter {
  constructor(dependencies) {
    Object.assign(this, dependencies);
  }
  async write(reference, payload) {
    const batch = this.writeBatch(this.db);
    batch.set(reference, payload);
    batch.set(this.doc(this.db, 'attendancePushOutbox', reference.id + '_in'), {
      attendanceId: reference.id,
      studentUid: payload.studentUid,
      eventId: payload.eventId,
      method: 'student_button',
      requestedAt: this.serverTimestamp(),
      dueAt: 0,
    });
    await batch.commit();
    // The private job is already durable. A lost wake-up is recovered by cron;
    // push delivery must never delay or change the acknowledged attendance UI.
    void Promise.resolve()
      .then(() => this.wake?.(payload.eventId))
      .catch(() => {});
  }
}
