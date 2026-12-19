import { beginButtonProgress } from '../ui/ButtonProgress.js';
import { DeviceSessionController } from '../accounts/DeviceSessionController.js';
import {
  EmailAuthProvider,
  reauthenticateWithCredential,
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js';

export function hasRecentAdminLogin(claims, now = Date.now()) {
  const seconds = now / 1000;
  const time =
    claims?.firebase?.sign_in_provider === 'custom' ? claims.presenceAuthTime : claims?.auth_time;
  return Number.isFinite(time) && time <= seconds && seconds - time < 240;
}

// The UI uses four minutes, leaving a minute for writes to reach the server.
// Firestore Rules independently enforce five minutes using the signed token.
export class AdminRecentLogin {
  constructor({
    getUser,
    document = globalThis.document,
    window = globalThis.window,
    getSubscriptions = () => undefined,
    reauthenticate = reauthenticateWithCredential,
    rebind = (user) => DeviceSessionController.rebind(user),
    credential = EmailAuthProvider.credential,
    now = Date.now,
  }) {
    Object.assign(this, {
      getUser,
      document,
      window,
      getSubscriptions,
      reauthenticate,
      rebind,
      credential,
      now,
    });
  }
  async require() {
    const user = this.getUser();
    if (!user?.email) throw Error('Sign in again before continuing.');
    const token = await user.getIdTokenResult(true);
    if (hasRecentAdminLogin(token.claims, this.now())) return;
    if (this.pending) throw Error('Finish the current password confirmation first.');
    this.pending = true;
    try {
      await this.confirm(user);
    } finally {
      this.pending = false;
    }
  }
  confirm(user) {
    return new Promise((resolve, reject) => {
      const previousFocus = this.document.activeElement;
      const overlay = this.document.createElement('div');
      overlay.className = 'dashboard-modal-backdrop';
      overlay.style.zIndex = '10000';
      overlay.innerHTML = `<section class="dashboard-modal" role="dialog" aria-modal="true" aria-labelledby="adminRecentLoginTitle">
        <span class="modal-icon presence-modal-logo" aria-hidden="true"></span>
        <h2 id="adminRecentLoginTitle">Confirm your admin password</h2>
        <p>For your account’s security, confirm your password before continuing.</p>
        <form><div class="field"><label for="adminRecentLoginPassword">Your admin password</label>
        <input id="adminRecentLoginPassword" type="password" autocomplete="current-password" required></div>
        <p data-error role="alert"></p><div class="modal-actions">
        <button class="outline-button" type="button" data-cancel>Cancel</button>
        <button class="primary-button" type="submit">Confirm</button></div></form></section>`;
      const form = overlay.querySelector('form'),
        input = overlay.querySelector('input');
      const buttons = [...overlay.querySelectorAll('button')];
      let busy = false;
      const finish = (error) => {
        input.value = '';
        overlay.remove();
        this.document.removeEventListener('keydown', keyboard, true);
        previousFocus?.focus();
        error ? reject(error) : resolve();
      };
      const cancel = () => {
        if (!busy) finish(Error('Password confirmation cancelled. No changes were made.'));
      };
      const keyboard = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopImmediatePropagation();
          cancel();
        }
        if (event.key === 'Tab') {
          const controls = [input, ...buttons].filter((node) => !node.disabled);
          const first = controls[0],
            last = controls.at(-1);
          if (event.shiftKey && this.document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && this.document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }
      };
      overlay.querySelector('[data-cancel]').addEventListener('click', cancel);
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy || !input.value) return;
        busy = true;
        const endProgress = beginButtonProgress(form.querySelector('[type=submit]'));
        buttons.forEach((button) => {
          button.disabled = true;
        });
        let finishSync, sessionReady;
        try {
          if (this.getUser()?.uid !== user.uid) throw Error('Session changed. Sign in again.');
          const subscriptions = this.getSubscriptions();
          sessionReady = !subscriptions?.passwordSyncPaused;
          finishSync = DeviceSessionController.pausePasswordSync(subscriptions, this.window);
          await this.reauthenticate(user, this.credential(user.email, input.value));
          sessionReady = false;
          if (this.document.body.hasAttribute?.('data-device-session-enabled'))
            await this.rebind(user);
          input.value = '';
          const renewed = this.getUser();
          if (renewed?.uid !== user.uid) throw Error('Sign in again before continuing.');
          const fresh = await renewed.getIdTokenResult(true);
          if (
            this.getUser()?.uid !== user.uid ||
            !hasRecentAdminLogin(fresh.claims, this.now()) ||
            (this.document.body.hasAttribute?.('data-device-session-enabled') &&
              !fresh.claims.presenceSession)
          )
            throw Error('Sign in again before continuing.');
          sessionReady = true;
          finish();
        } catch {
          input.value = '';
          overlay.querySelector('[data-error]').textContent =
            sessionReady === false
              ? 'Password confirmed, but the session could not be restored. Retry or sign in again.'
              : 'Unable to confirm your password. Retry or cancel.';
          busy = false;
          buttons.forEach((button) => {
            button.disabled = false;
          });
          input.focus();
        } finally {
          endProgress();
          finishSync?.(sessionReady === true && this.getUser()?.uid === user.uid);
        }
      });
      this.document.addEventListener('keydown', keyboard, true);
      this.document.body.append(overlay);
      input.focus();
    });
  }
}
