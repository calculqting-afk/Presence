import { withButtonProgress } from '../ui/ButtonProgress.js';
import { deviceLocation, attendanceLocationIssue } from '../location/DeviceLocationService.js';

// Preparation only: never writes attendance or replaces final server/geofence checks.
export class AttendanceReadinessController {
  constructor({
    document = globalThis.document,
    window = globalThis.window,
    readFace,
    openFace,
    location = deviceLocation,
    native = () => globalThis.PresenceNative,
  } = {}) {
    Object.assign(this, { document, window, readFace, openFace, location, native });
  }
  require(event) {
    this.close(false);
    this.event = event;
    this.locationAt = 0;
    this.faceReady = false;
    this.connected = false;
    const dialog = this.document.createElement('dialog');
    this.dialog = dialog;
    dialog.className = 'attendance-readiness';
    dialog.setAttribute('aria-labelledby', 'readinessTitle');
    dialog.setAttribute('aria-describedby', 'readinessDescription');
    const checks = [
      ['internet', 'Internet', 'Checking connection…', ''],
      [
        'face',
        'Face registration',
        'Checking registration…',
        '<button type="button" data-action="face" hidden>Register face</button>',
      ],
      ['permission', 'Location access', 'Checking permission…', ''],
      [
        'gps',
        'GPS location',
        'Waiting for a location check',
        '<button type="button" data-action="location">Check location</button>',
      ],
    ]
      .map(
        ([name, label, status, action]) => `<li data-check="${name}" data-tone="checking">
      <span class="readiness-indicator" aria-hidden="true"></span>
      <div class="readiness-check-content"><strong>${label}</strong><span data-state="${name}" role="status">${status}</span>${action}</div>
    </li>`
      )
      .join('');
    dialog.innerHTML = `<header class="readiness-header">
      <h2 id="readinessTitle" tabindex="-1" autofocus>Ready to check in?</h2>
      <p id="readinessDescription">Attendance is saved only after the final checks.</p>
    </header>
    <div class="readiness-body"><ul class="readiness-list">${checks}</ul>
      <p class="readiness-note">${event.requiresGeofence ? 'Your event’s location boundary is verified in the next step.' : 'Location is not required for this event.'}</p>
    </div>
    <footer class="readiness-actions">
      <button type="button" data-action="cancel">Cancel</button>
      <button type="button" data-action="retry">Check again</button>
      <button type="button" data-action="continue" class="primary-button" disabled>Continue to check in</button>
    </footer>`;
    this.document.body.append(dialog);
    this.document.body.setAttribute('data-attendance-readiness', '');
    this.pending = new Promise((resolve) => {
      this.resolve = resolve;
    });
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close(false);
    });
    dialog.addEventListener('click', (e) => {
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (action === 'cancel') this.close(false);
      if (action === 'retry') void this.check(dialog);
      if (action === 'location') void this.checkLocation(dialog);
      if (action === 'face') {
        this.close(false);
        this.openFace();
      }
      if (action === 'continue' && this.ready()) this.close(true);
    });
    this.onOffline = () => {
      this.connected = false;
      this.state('internet', 'Offline — reconnect, then check again.', 'error');
      this.render();
    };
    this.onOnline = () => {
      if (this.dialog === dialog) void this.check(dialog);
    };
    this.onView = () => this.close(false);
    this.window.addEventListener('offline', this.onOffline);
    this.window.addEventListener('online', this.onOnline);
    this.window.addEventListener('presence:viewchange', this.onView);
    this.window.addEventListener('presence:readiness-back', this.onView);
    this.timer = this.window.setInterval(() => this.render(), 1000);
    dialog.showModal();
    void this.check(dialog);
    return this.pending;
  }
  state(name, text, tone = 'checking') {
    const node = this.dialog?.querySelector(`[data-state="${name}"]`);
    if (node) {
      node.textContent = text;
      const row = node.closest?.('[data-check]');
      if (row) row.dataset.tone = tone;
    }
  }
  ready() {
    return (
      this.window.navigator?.onLine !== false &&
      this.connected &&
      this.faceReady &&
      (!this.event.requiresGeofence || Date.now() - this.locationAt < 30000)
    );
  }
  render() {
    if (!this.dialog) return;
    this.dialog.querySelector('[data-action="continue"]').disabled = !this.ready();
    if (this.event.requiresGeofence && this.locationAt && Date.now() - this.locationAt >= 30000) {
      this.state('gps', 'Location check expired — check location again.', 'warning');
    }
  }
  async check(dialog) {
    return withButtonProgress(
      () => dialog?.querySelector('[data-action=retry]'),
      async () => {
        if (this.checking === dialog) return;
        this.checking = dialog;
        this.connected = this.faceReady = false;
        this.render();
        this.state('internet', 'Checking connection…');
        this.state('face', 'Checking registration…');
        try {
          if (this.window.navigator?.onLine === false) throw new Error('offline');
          const registered = await this.readFace();
          if (this.dialog !== dialog) return;
          this.connected = true;
          this.faceReady = registered === true;
          this.state('internet', 'Connected to the server', 'ready');
          this.state(
            'face',
            this.faceReady ? 'Registered' : 'Registration needed before check-in',
            this.faceReady ? 'ready' : 'error'
          );
          dialog.querySelector('[data-action="face"]').hidden = this.faceReady;
        } catch {
          if (this.dialog !== dialog) return;
          this.state(
            'internet',
            this.window.navigator?.onLine === false
              ? 'Offline — reconnect and try again.'
              : 'Cannot reach the server — check again.',
            'error'
          );
          this.state('face', 'Not verified — check again.', 'warning');
        } finally {
          if (this.checking === dialog) this.checking = null;
          if (this.dialog === dialog) {
            await this.checkPermission(dialog);
            this.render();
          }
        }
      }
    );
  }
  async checkPermission(dialog) {
    dialog.querySelector('[data-action="location"]').hidden = !this.event.requiresGeofence;
    if (!this.event.requiresGeofence) {
      this.state('permission', 'Not required for this event', 'neutral');
      this.state('gps', 'Not required for this event', 'neutral');
      return;
    }
    if (!this.locationAt)
      this.state('gps', 'Tap Check location to get a fresh reading.', 'neutral');
    try {
      const native = this.native();
      const result = native?.isNative
        ? await native.geolocation.checkPermissions()
        : await this.window.navigator.permissions.query({ name: 'geolocation' });
      if (this.dialog !== dialog) return;
      const state = native?.isNative ? result.location : result.state;
      this.state(
        'permission',
        state === 'granted'
          ? 'Allowed'
          : state === 'denied'
            ? 'Blocked — allow location in app or site settings.'
            : 'Allow access when you check location.',
        state === 'granted' ? 'ready' : state === 'denied' ? 'error' : 'neutral'
      );
    } catch {
      if (this.dialog === dialog)
        this.state('permission', 'Check location to verify access.', 'neutral');
    }
  }
  async checkLocation(dialog) {
    return withButtonProgress(
      () => dialog?.querySelector('[data-action=location]'),
      async () => {
        if (this.locating === dialog || !this.event.requiresGeofence) return;
        this.locating = dialog;
        this.locationAt = 0;
        this.render();
        const button = dialog.querySelector('[data-action="location"]');
        button.disabled = true;
        button.textContent = 'Checking location…';
        this.state('gps', 'Getting a fresh location…');
        try {
          const position = await this.location.read();
          if (this.dialog !== dialog) return;
          const { latitude, longitude, accuracy } = position.coords || {};
          const issue = attendanceLocationIssue(
            { latitude, longitude, accuracy },
            position.timestamp
          );
          if (issue) throw new Error(issue);
          this.locationAt = position.timestamp;
          this.state('permission', 'Allowed', 'ready');
          this.state('gps', `Location received · accuracy ±${Math.round(accuracy)} m`, 'ready');
        } catch (error) {
          if (this.dialog !== dialog) return;
          this.state('gps', error.message || 'Turn on device location and retry.', 'error');
          if (error.locationErrorCode === 1 || error.code === 1)
            this.state('permission', 'Blocked — allow location in app or site settings.', 'error');
        } finally {
          if (this.locating === dialog) this.locating = null;
          if (this.dialog === dialog) {
            button.disabled = false;
            button.textContent = 'Check location';
            this.render();
          }
        }
      }
    );
  }
  close(accepted = false) {
    if (!this.dialog) return;
    this.window.clearInterval(this.timer);
    this.window.removeEventListener('offline', this.onOffline);
    this.window.removeEventListener('online', this.onOnline);
    this.window.removeEventListener('presence:viewchange', this.onView);
    this.window.removeEventListener('presence:readiness-back', this.onView);
    this.document.body.removeAttribute('data-attendance-readiness');
    this.dialog.close();
    this.dialog.remove();
    this.dialog = null;
    const resolve = this.resolve;
    this.resolve = null;
    resolve?.(accepted);
  }
  dispose() {
    this.close(false);
  }
}
