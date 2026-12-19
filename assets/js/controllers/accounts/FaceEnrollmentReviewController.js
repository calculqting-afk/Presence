import { withButtonProgress } from '../ui/ButtonProgress.js';
import { FaceEnrollmentApi } from './FaceEnrollmentApi.js';

// Photo viewer only. Cache is scoped to the signed-in actor and two students.
export class FaceEnrollmentReviewController {
  constructor({
    document = globalThis.document,
    window = globalThis.window,
    getUser,
    api = new FaceEnrollmentApi({ getUser }),
    now = Date.now,
  } = {}) {
    Object.assign(this, { document, window, getUser, api, now });
    this.generation = 0;
    this.cache = new Map();
    this.cooldowns = {};
    this.onSignOut = () => {
      this.invalidate();
      this.close();
    };
    this.window.addEventListener?.('presence:device-signing-out', this.onSignOut);
  }
  valid(generation) {
    if (this.dialog && this.getUser()?.uid !== this.actorUid) {
      this.invalidate();
      this.close();
      this.cooldowns = {};
      this.limitActor = null;
    }
    return this.dialog && generation === this.generation;
  }
  async open(student) {
    this.close();
    const generation = this.generation;
    this.actorUid = this.getUser()?.uid;
    if (this.limitActor !== this.actorUid) {
      this.invalidate();
      this.cooldowns = {};
    }
    this.limitActor = this.actorUid;
    if (!student?.uid || !this.actorUid) return;
    this.student = student;
    const dialog = this.document.createElement('dialog');
    dialog.className = 'face-enrollment-dialog face-enrollment-review';
    dialog.setAttribute('aria-label', 'View registered photo');
    dialog.innerHTML = `<header><div><span class="face-enrollment-eyebrow">STUDENT PHOTO</span><h2>Registered photo</h2></div><button type="button" class="outline-button" data-close aria-label="Close registered photo">×</button></header><div class="face-review-content"><div class="face-review-overview"><div class="face-review-photo"><img alt="Student’s registered photo" hidden></div><section class="face-review-info"><p data-student class="face-review-student"></p><span data-badge class="face-review-badge" hidden></span><p data-status role="status" aria-live="polite"></p><p class="face-enrollment-note">Photo registration does not independently verify identity. Use Reset face registration from the student profile if a replacement is needed.</p></section></div></div><footer class="face-review-footer"><span class="face-enrollment-note" data-freshness></span><button type="button" class="outline-button" data-refresh>Refresh</button><button type="button" class="outline-button" data-retry hidden>Retry</button><button type="button" class="primary-button" data-done>Done</button></footer>`;
    dialog.querySelector('[data-student]').textContent =
      [student.firstName, student.middleName, student.lastName].filter(Boolean).join(' ') +
      ' · ' +
      student.accountId;
    this.dialog = dialog;
    this.previousFocus = this.document.activeElement;
    this.document.body.append(dialog);
    dialog.querySelector('[data-close]').onclick = () => this.close();
    dialog.querySelector('[data-done]').onclick = () => this.close();
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      this.close();
    });
    dialog.querySelector('[data-refresh]').onclick = () => void this.load(generation, true);
    dialog.querySelector('[data-retry]').onclick = () => void this.load(generation, true);
    dialog.showModal();
    await this.load(generation);
  }
  message(text) {
    if (this.dialog) this.dialog.querySelector('[data-status]').textContent = text;
  }
  invalidate(uid, close = false) {
    for (const key of uid ? [uid] : [...this.cache.keys()]) {
      const entry = this.cache.get(key);
      if (entry) this.window.clearTimeout(entry.timer);
      this.cache.delete(key);
    }
    if (close && this.dialog && (!uid || this.student?.uid === uid)) this.close();
  }
  remember(uid, state, photo) {
    this.invalidate(uid);
    const entry = { state, photo, at: this.now() };
    this.cache.set(uid, entry);
    entry.timer = this.window.setTimeout(() => {
      if (this.cache.get(uid) === entry) this.invalidate(uid);
    }, 60000);
    while (this.cache.size > 2) this.invalidate(this.cache.keys().next().value);
    return entry;
  }
  remaining() {
    return Math.max(0, Math.ceil(((this.cooldowns.view || 0) - this.now()) / 1000));
  }
  retry(generation) {
    this.window.clearTimeout(this.retryTimer);
    if (!this.valid(generation)) return;
    const seconds = this.remaining(),
      button = this.dialog.querySelector('[data-retry]');
    button.hidden = false;
    button.disabled = this.busy || seconds > 0;
    button.textContent = seconds ? `Retry (${seconds}s)` : 'Retry';
    if (seconds) {
      this.message(`Viewing limit reached. Retry in ${seconds} seconds.`);
      this.retryTimer = this.window.setTimeout(() => this.retry(generation), 1000);
    }
  }
  async load(generation, force = false) {
    return withButtonProgress(
      () => this.dialog?.querySelector('[data-refresh]'),
      async () => {
        if (!this.valid(generation) || this.busy) return;
        const uid = this.student.uid;
        if (force) this.invalidate(uid);
        const cached = this.cache.get(uid),
          reuse = cached && this.now() - cached.at >= 0 && this.now() - cached.at < 60000;
        if (!reuse && this.remaining()) {
          this.retry(generation);
          return;
        }
        this.window.clearTimeout(this.retryTimer);
        this.dialog.querySelector('[data-retry]').hidden = true;
        this.busy = true;
        this.dialog.querySelector('[data-refresh]').disabled = true;
        const image = this.dialog.querySelector('img');
        image.removeAttribute('src');
        image.hidden = true;
        this.message('Loading registered photo…');
        try {
          const state = reuse ? cached.state : await this.api.call('read', { studentUid: uid });
          if (!this.valid(generation)) return;
          if (!state.registered) throw Error('This student has no saved registration photo.');
          const photo = reuse
            ? cached.photo
            : await this.api.call('reference', { studentUid: uid });
          if (!this.valid(generation)) return;
          if (state.fileId && state.fileId !== photo.fileId)
            throw Error('Registered photo changed. Refresh to load the latest photo.');
          if (!reuse) this.remember(uid, state, photo);
          image.src = photo.image;
          image.hidden = false;
          const badge = this.dialog.querySelector('[data-badge]');
          badge.hidden = false;
          badge.dataset.state = 'ready';
          badge.textContent = 'Photo registered';
          this.message('Registration photo saved.');
          this.dialog.querySelector('[data-freshness]').textContent = reuse
            ? 'Recent check · cached up to 60s'
            : 'Checked just now';
        } catch (error) {
          if (this.valid(generation)) {
            this.invalidate(uid);
            if (error.status === 429)
              this.cooldowns.view =
                this.now() +
                Math.max(1, Math.min(3600, Number(error.retryAfterSeconds) || 60)) * 1000;
            this.message(error.message);
            this.dialog.querySelector('[data-retry]').hidden = false;
          }
        } finally {
          if (this.valid(generation)) {
            this.busy = false;
            this.dialog.querySelector('[data-refresh]').disabled = false;
            if (!this.dialog.querySelector('[data-retry]').hidden) this.retry(generation);
          }
        }
      }
    );
  }
  close() {
    this.window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.generation++;
    this.busy = false;
    this.student = null;
    if (this.dialog) {
      this.dialog.querySelector('img').removeAttribute('src');
      this.dialog.close();
      this.dialog.remove();
      this.dialog = null;
      this.previousFocus?.focus?.();
    }
  }
  dispose() {
    this.invalidate();
    this.close();
    this.cooldowns = {};
    this.limitActor = null;
    this.window.removeEventListener?.('presence:device-signing-out', this.onSignOut);
  }
}
