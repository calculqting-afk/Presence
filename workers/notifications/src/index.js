import { WorkerEntrypoint } from 'cloudflare:workers';
import { PushGateway } from './firebase.js';
import { PushService } from './service.js';
import { endpoint } from './http.js';
import { AttendanceReceiptService } from './attendance-receipts.js';
const service = (env) => new PushService(new PushGateway(env.PUSH_FIREBASE_SERVICE_ACCOUNT));
// RPC methods are service-binding only; they are not HTTP endpoints. The public
// fetch exposes authenticated device registration, an own-receipt wake and health.
export default class Notifications extends WorkerEntrypoint {
  fetch(request) {
    return endpoint({ service })(request, this.env);
  }
  async scheduled() {
    if (this.env.PUSH_ENABLED !== 'true' || !this.env.PUSH_FIREBASE_SERVICE_ACCOUNT) return;
    await service(this.env).tick(this.env.SELF);
  }
  async syncEvent(id) {
    if (this.env.PUSH_ENABLED === 'true') await service(this.env).syncEvent(id);
  }
  async runJob(id) {
    if (this.env.PUSH_ENABLED === 'true')
      await service(this.env).runJob(id, (job, shard) => this.env.SELF.deliver(job, shard, 0));
  }
  async deliver(job, shard, depth = 0) {
    if (this.env.PUSH_ENABLED !== 'true') return false;
    return service(this.env).deliver(
      job,
      shard,
      (id, part, next) => this.env.SELF.deliver(id, part, next),
      depth
    );
  }
  async runReceipt(id) {
    if (this.env.PUSH_ENABLED !== 'true') return false;
    return new AttendanceReceiptService(
      new PushGateway(this.env.PUSH_FIREBASE_SERVICE_ACCOUNT)
    ).run(id);
  }
  async drainReceipts(depth = 0) {
    if (this.env.PUSH_ENABLED !== 'true' || !Number.isInteger(depth) || depth < 0 || depth >= 12)
      return;
    const db = new PushGateway(this.env.PUSH_FIREBASE_SERVICE_ACCOUNT);
    const jobs = await db.query(
      'attendancePushOutbox',
      [['dueAt', 'LESS_THAN_OR_EQUAL', Date.now()]],
      { order: 'dueAt', limit: 24 }
    );
    await Promise.allSettled(jobs.map((job) => this.env.SELF.runReceipt(job.id)));
    if (jobs.length === 24) await this.env.SELF.drainReceipts(depth + 1);
  }
}
