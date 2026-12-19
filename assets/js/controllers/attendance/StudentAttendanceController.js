import { withButtonProgress } from '../ui/ButtonProgress.js';
import { attendanceMilliseconds } from '../../core/attendance/AttendanceTimePolicy.js';
import {
  getDocFromCache,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js';
import { AttendanceCheckInWriter } from './AttendanceCheckInWriter.js';
import {
  currentUser,
  currentUserProfile,
  showDashboardToast,
  openView,
  isCheckoutAvailable,
  db,
  doc,
  getDocFromServer,
  serverTimestamp,
  setDoc,
} from '../../dashboard.js?v=20261122-feature-folders';
const GEOFENCE_GPS_ALLOWANCE_CAP_METERS = 20;
import { AttendanceSubmissionService } from './AttendanceSubmissionService.js?v=20261122-feature-folders';
import { GeofenceBoundary } from '../location/GeofenceBoundary.js';
import { ButtonLoadingController } from '../ui/ButtonLoadingController.js';
import { deviceLocation, attendanceLocationIssue } from '../location/DeviceLocationService.js';
import { EventAudiencePolicy } from '../events/EventAudiencePolicy.js';
import { PasswordResetApi } from '../accounts/PasswordResetApi.js';
import { DuringAttendancePolicy } from '../../core/attendance/DuringAttendancePolicy.js';

export class StudentAttendanceController {
  constructor({ getState, setFaceRegistration, showError, bridge, checkIn, readiness }) {
    Object.assign(this, { getState, setFaceRegistration, showError, bridge, checkIn, readiness });
    this.locationSamples = new WeakMap();
    this.checkInWriter = new AttendanceCheckInWriter({
      db,
      doc,
      writeBatch,
      serverTimestamp,
      wake: (eventId, action = 'in') => {
        this.pushApi ||= new PasswordResetApi({
          url: 'https://presence-notifications.mikhailovna2007.workers.dev',
        });
        return this.pushApi.call(
          '/v1/attendance/receipt',
          currentUser,
          { eventId, ...(action === 'out' ? { action } : {}) },
          { forceRefresh: false }
        );
      },
    });
    this.submission = new AttendanceSubmissionService({
      read: getDocFromServer,
      readAcknowledged: getDocFromCache,
      write: async (reference, payload, options) => {
        const location = payload.checkInLocation || payload.checkOutLocation;
        if (location) {
          this.securityApi ||= new PasswordResetApi();
          const eventId = payload.eventId || reference.id.slice(currentUser.uid.length + 1);
          await this.securityApi.call('/v1/student/attendance-location', currentUser, {
            eventId,
            action: payload.checkInLocation ? 'in' : 'out',
            location,
            sampledAt: this.locationSamples.get(location),
          });
        }
        return payload.status === 'checked-in' && !options?.merge
          ? this.checkInWriter.write(reference, payload)
          : ['completed', 'checkout-only'].includes(payload.status)
            ? this.checkInWriter.writeCheckout(
                reference,
                payload,
                options,
                currentUser.uid,
                reference.id.slice(currentUser.uid.length + 1)
              )
            : setDoc(reference, payload, options);
      },
      onWaiting: () =>
        showDashboardToast(
          'Waiting for the server',
          'Attendance is still awaiting a server response. Keep this page open and do not submit again.'
        ),
    });
    this.checkoutBusy = new Set();
    this.loading = new ButtonLoadingController();
    this.grid = document.querySelector('#studentEventGrid');
    this.listener = (event) => {
      if (this.busy) return;
      this.busy = true;
      void this.handleEventClick(event)
        .catch((error) => showDashboardToast('Attendance unavailable', error.message))
        .finally(() => {
          this.busy = false;
        });
    };
    this.grid.addEventListener('click', this.listener);
    this.duringGeneration = 0;
    this.ownerWindow = document.defaultView || globalThis.window;
    this.invalidateDuring = () => {
      this.duringGeneration++;
    };
    for (const type of [
      'presence:viewchange',
      'presence:device-signing-out',
      'presence:password-session-start',
    ])
      this.ownerWindow?.addEventListener?.(type, this.invalidateDuring);
    document.addEventListener?.('visibilitychange', this.invalidateDuring);
  }

  dispose() {
    this.disposed = true;
    for (const type of [
      'presence:viewchange',
      'presence:device-signing-out',
      'presence:password-session-start',
    ])
      this.ownerWindow?.removeEventListener?.(type, this.invalidateDuring);
    document.removeEventListener?.('visibilitychange', this.invalidateDuring);
    this.grid.removeEventListener('click', this.listener);
    this.loading.dispose();
  }

  syncLoadingButtons() {
    for (const button of document.querySelectorAll?.(
      '[data-attend-event], [data-check-out-event], [data-check-out-attendance]'
    ) || []) {
      let key;
      if (button.dataset.checkOutAttendance) {
        const record = this.getState().attendance.find(
          (item) => item.id === button.dataset.checkOutAttendance
        );
        if (record) key = `out:${record.eventId}`;
      } else
        key = button.dataset.checkOutEvent
          ? `out:${button.dataset.checkOutEvent}`
          : `in:${button.dataset.attendEvent}`;
      this.loading.attach(key, button);
    }
  }

  getCurrentCheckInLocation() {
    return deviceLocation.read();
  }

  async verifiedGeofenceLocation(event) {
    let geofenceSnapshot;
    try {
      geofenceSnapshot = await getDocFromServer(doc(db, 'eventGeofences', event.id));
    } catch (error) {
      const locationError = new Error('The attendance area could not be loaded. Please try again.');
      locationError.geofenceIssue = 'configuration';
      locationError.cause = error;
      throw locationError;
    }

    const geofence = geofenceSnapshot.data();
    let boundary;
    try {
      if (!geofenceSnapshot.exists() || geofence?.enabled !== true)
        throw new Error('Missing boundary');
      boundary = GeofenceBoundary.create(geofence);
    } catch {
      const locationError = new Error(
        "This event's attendance area needs to be configured by an administrator."
      );
      locationError.geofenceIssue = 'configuration';
      throw locationError;
    }

    let position = await this.getCurrentCheckInLocation();
    // A phone's first fix can drift while GPS warms up. Retry an outside fix
    // before rejecting it, retaining the most precise sample rather than
    // accepting whichever coordinate happens to fall inside the boundary.
    for (let attempt = 0; attempt < 2; attempt++) {
      const coords = position.coords || {};
      const issue = attendanceLocationIssue(coords, position.timestamp);
      if (
        !issue &&
        boundary.evaluate(coords, Math.min(coords.accuracy, GEOFENCE_GPS_ALLOWANCE_CAP_METERS))
          .inside
      )
        break;
      const candidate = await this.getCurrentCheckInLocation();
      if (
        issue ||
        (!attendanceLocationIssue(candidate?.coords, candidate?.timestamp) &&
          candidate.coords.accuracy < coords.accuracy)
      )
        position = candidate;
    }
    const readingIssue = attendanceLocationIssue(position.coords, position.timestamp);
    if (readingIssue) throw Object.assign(new Error(readingIssue), { geofenceIssue: 'location' });
    const { latitude, longitude, accuracy: accuracyMeters } = position.coords;
    const allowanceMeters = Math.min(accuracyMeters, GEOFENCE_GPS_ALLOWANCE_CAP_METERS);
    const result = boundary.evaluate({ latitude, longitude }, allowanceMeters);
    const { distanceMeters } = result;
    if (!result.inside) {
      const locationError = new Error('You are outside the attendance area.');
      locationError.geofenceIssue = 'outside';
      locationError.distanceMeters = Math.round(distanceMeters);
      locationError.radiusMeters = Math.round(result.radiusMeters || 0);
      locationError.boundaryType = result.type;
      locationError.accuracyMeters = accuracyMeters;
      throw locationError;
    }

    const location = {
      latitude,
      longitude,
      accuracy: accuracyMeters,
      distanceMeters: Math.round(distanceMeters),
    };
    this.locationSamples.set(location, position.timestamp);
    return location;
  }

  submissionErrorMessage(error, action = 'check-in') {
    if (error.code !== 'permission-denied')
      return error.message || 'Attendance could not be recorded. Please try again.';
    if (error.attendanceStage === 'preflight')
      return 'Firestore blocked the attendance-record check before saving. Publish the latest attendance read rules and confirm your student account is active.';
    if (action === 'checkout')
      return 'The server could not authorize checkout. Refresh and try again. If this continues, ask an Attendance Manager to review your account, saved check-in, event checkout window, and location requirements. Your check-in has not been changed.';
    return 'Firestore rejected the attendance save. Confirm the server attendance window, your participant-roster access, face registration, and deployed rules.';
  }

  showLocationError(error) {
    if (error.locationErrorCode === 1) this.showError('Allow location for Presence', error.message);
    else this.showError('Location unavailable', error.message);
  }

  validateCheckoutRecord(snapshot, eventId) {
    const saved = snapshot.exists() ? snapshot.data() : null;
    if (
      !saved ||
      saved.studentUid !== currentUser.uid ||
      saved.eventId !== eventId ||
      saved.status !== 'checked-in' ||
      !saved.checkedInAt ||
      saved.checkedOutAt
    ) {
      throw new Error(
        'A matching saved check-in is required before checkout. Refresh your attendance records or ask an Attendance Manager to review the record.'
      );
    }
    if (attendanceMilliseconds(saved.checkedInAt) >= Date.now())
      throw new Error(
        'Checkout must be later than check-in. Wait and try again, or ask an Attendance Manager to review the saved time.'
      );
  }

  async requireFaceRegistration() {
    const faceRegistration = await getDocFromServer(doc(db, 'faceRegistrations', currentUser.uid));
    const registered = faceRegistration.data()?.registered === true;
    this.setFaceRegistration(registered);
    if (!registered)
      throw new Error('Facial recognition is required before attendance can be recorded.');
  }

  outsideGeofenceMessage(error, action) {
    if (error.boundaryType === 'polygon')
      return `You are ${error.distanceMeters} m outside the attendance boundary; your GPS accuracy is ±${error.accuracyMeters} m. Move inside the venue and try to ${action} again.`;
    return `You are ${error.distanceMeters} m from the attendance area. The allowed radius is ${error.radiusMeters} m; your GPS accuracy is ±${error.accuracyMeters} m. Move closer to the venue and try to ${action} again.`;
  }

  async checkOutAttendance(record, event, button) {
    if (!record && event?.checkoutOnlyReopened === true) {
      showDashboardToast(
        'Saved check-in required',
        'This session was reopened for checkout only. Ask an Attendance Manager to review missing attendance.'
      );
      return;
    }
    if (
      !record &&
      Array.isArray(event?.audienceSections) &&
      !EventAudiencePolicy.canAttend({ ...currentUserProfile, uid: currentUser.uid }, event)
    ) {
      showDashboardToast('View-only event', 'Your section is not assigned to take attendance.');
      return;
    }
    const eventId = event?.id || record?.eventId;
    if (this.checkoutBusy.has(eventId)) return;
    if (!event || !isCheckoutAvailable(event)) {
      showDashboardToast(
        'Checkout unavailable',
        "Checkout is available from Time Out until the event's checkout cutoff."
      );
      return;
    }
    const loadingKey = `out:${eventId}`;
    this.loading.start(loadingKey, button, 'Checking out…');
    this.syncLoadingButtons();
    this.checkoutBusy.add(eventId);
    try {
      const checkoutOnly = !record;
      if (checkoutOnly) await this.requireFaceRegistration();
      let checkOutLocation;
      if (event.requiresGeofence) {
        this.loading.update(loadingKey, 'Verifying location…');
        checkOutLocation = await this.verifiedGeofenceLocation(event);
      }
      if (!isCheckoutAvailable(event))
        throw new Error(
          'The checkout window closed while checking your location. Ask an Attendance Manager to review your record.'
        );
      const attendanceReference = doc(db, 'attendance', `${currentUser.uid}_${eventId}`);
      this.loading.update(loadingKey, 'Saving attendance…');
      const result = await this.submission.submit({
        reference: attendanceReference,
        matches: (data) =>
          data.studentUid === currentUser.uid &&
          data.eventId === eventId &&
          Boolean(data.checkedOutAt),
        validatePrevious: (snapshot) => {
          if (checkoutOnly && snapshot.exists())
            throw new Error('An attendance record already exists. Refresh before trying again.');
          if (!checkoutOnly) this.validateCheckoutRecord(snapshot, eventId);
        },
        payload: checkoutOnly
          ? {
              studentUid: currentUser.uid,
              studentId: currentUserProfile.accountId || '',
              eventId,
              eventName: event.name || 'Attendance event',
              eventType: event.type || 'School Event',
              eventDescription: event.description || '',
              eventDate: event.date || '',
              timeIn: event.timeIn || '',
              timeOut: event.timeOut || '',
              location: event.location || '',
              audience: event.audience || 'All students',
              ...(checkOutLocation ? { checkOutLocation } : {}),
              checkedOutAt: serverTimestamp(),
              status: 'checkout-only',
              arrivalStatus: 'absent',
            }
          : {
              ...(checkOutLocation ? { checkOutLocation } : {}),
              checkedOutAt: serverTimestamp(),
              status: 'completed',
            },
        options: checkoutOnly ? {} : { merge: true },
      });
      if (result.state === 'busy') {
        button.disabled = false;
        return;
      }
      if (result.state === 'unknown') {
        showDashboardToast(
          'Checkout status unknown',
          'The connection failed before checkout could be confirmed. Refresh to check the saved record before retrying.'
        );
        button.disabled = false;
        return;
      }
      if (result.state === 'confirmation-pending') {
        this.loading.finish(loadingKey, 'Saved · refresh');
        showDashboardToast(
          'Checkout saved — confirmation pending',
          'The server accepted your checkout. Do not submit again; refresh when your connection recovers.'
        );
        return;
      }
      const savedRecord = result.snapshot;
      this.loading.finish(loadingKey, 'Checked out');
      this.bridge.publish(savedRecord.id, savedRecord.data());
      showDashboardToast(
        'Checkout recorded',
        checkoutOnly
          ? 'Your checkout was recorded. It will be shown as partial attendance because there was no check-in.'
          : 'Your attendance record now includes your checkout time.',
        { attendanceSuccess: result.state !== 'existing' }
      );
    } catch (error) {
      if (error.geofenceIssue === 'location') {
        this.showLocationError(error);
      } else if (error.geofenceIssue === 'outside') {
        this.showError(
          'You are outside the attendance area',
          this.outsideGeofenceMessage(error, 'check out')
        );
      } else if (error.geofenceIssue === 'configuration') {
        this.showError('Attendance area unavailable', error.message);
      } else {
        console.error('Checkout submission failed', {
          code: error.code,
          stage: error.attendanceStage,
        });
        showDashboardToast('Unable to check out', this.submissionErrorMessage(error, 'checkout'));
      }
      button.disabled = false;
    } finally {
      this.loading.reset(loadingKey);
      this.checkoutBusy.delete(eventId);
    }
  }
  async handleEventClick(clickEvent) {
    return withButtonProgress(
      () => clickEvent.target?.closest?.('[data-during-attendance]'),
      async () => {
        const initialState = this.getState();
        const { events, attendance } = initialState;
        const duringButton = clickEvent.target.closest('[data-during-attendance]');
        if (duringButton) {
          const event = events.find((item) => item.id === duringButton.dataset.duringAttendance);
          const record = attendance.find(
            (item) => item.eventId === event?.id && item.studentUid === currentUser.uid
          );
          if (DuringAttendancePolicy.state(event, record) !== 'open') return;
          const generation = this.duringGeneration,
            checkpointId = event.duringAttendance.id;
          const ownerUid = initialState.userUid,
            ownerSessionId = initialState.sessionId;
          const active = () => {
            const state = this.getState();
            return (
              !this.disposed &&
              !document.hidden &&
              this.duringGeneration === generation &&
              state.view === 'events' &&
              state.userUid === currentUser.uid &&
              state.userUid === ownerUid &&
              state.sessionId === ownerSessionId
            );
          };
          const canSubmit = () => {
            const state = this.getState(),
              latest = state.events.find((item) => item.id === event.id);
            const saved = state.attendance.find(
              (item) => item.eventId === event.id && item.studentUid === currentUser.uid
            );
            return (
              active() &&
              latest?.duringAttendance?.id === checkpointId &&
              DuringAttendancePolicy.state(latest, saved) === 'open'
            );
          };
          if (!canSubmit()) return;
          duringButton.disabled = true;
          try {
            await this.requireFaceRegistration();
            if (!canSubmit()) return;
            const location = event.requiresGeofence
              ? await this.verifiedGeofenceLocation(event)
              : undefined;
            if (!canSubmit()) return;
            this.securityApi ||= new PasswordResetApi();
            const result = await this.securityApi.call(
              '/v1/student/during-attendance',
              currentUser,
              {
                eventId: event.id,
                checkpointId,
                ...(location ? { location, sampledAt: this.locationSamples.get(location) } : {}),
              }
            );
            if (!active()) return; // A sent request still reconciles through the attendance listener.
            showDashboardToast(
              'During attendance confirmed',
              result.existing
                ? 'Your confirmation was already saved.'
                : 'Your presence checkpoint was saved. Check-in and checkout are unchanged.'
            );
            try {
              const snapshot = await getDocFromServer(
                doc(db, 'attendance', `${currentUser.uid}_${event.id}`)
              );
              if (snapshot.exists()) this.bridge.publish(snapshot.id, snapshot.data());
            } catch {
              /* The acknowledged write reconciles through the attendance listener. */
            }
          } catch (error) {
            if (active())
              showDashboardToast(
                'During attendance unavailable',
                error.message || 'Please retry or ask an administrator to scan your QR.'
              );
          } finally {
            duringButton.disabled = false;
          }
          return;
        }
        const checkOutButton = clickEvent.target.closest('[data-check-out-event]');
        if (checkOutButton) {
          const event = events.find((item) => item.id === checkOutButton.dataset.checkOutEvent);
          const record = attendance.find(
            (item) => item.eventId === event?.id && item.studentUid === currentUser.uid
          );
          await this.checkOutAttendance(record, event, checkOutButton);
          return;
        }
        const button = clickEvent.target.closest('[data-attend-event]');
        if (!button) return;
        const selectedEvent = events.find((event) => event.id === button.dataset.attendEvent);
        if (!selectedEvent) return;
        if (this.readiness && !(await this.readiness.require(selectedEvent))) return;
        const loadingKey = `in:${selectedEvent.id}`;
        if (!this.loading.start(loadingKey, button, 'Checking in…')) return;
        this.syncLoadingButtons();
        try {
          await this.performCheckIn(selectedEvent, button, loadingKey);
        } finally {
          this.loading.reset(loadingKey);
        }
      }
    );
  }

  async performCheckIn(selectedEvent, button, loadingKey) {
    if (
      Array.isArray(selectedEvent.audienceSections) &&
      !EventAudiencePolicy.canAttend({ ...currentUserProfile, uid: currentUser.uid }, selectedEvent)
    ) {
      showDashboardToast('View-only event', 'Your section is not assigned to take attendance.');
      return;
    }
    let faceRegistration;
    try {
      faceRegistration = await getDocFromServer(doc(db, 'faceRegistrations', currentUser.uid));
    } catch {
      this.showError(
        'Facial recognition could not be verified',
        'Presence must verify your facial recognition before attendance can be recorded. Check your connection and try again.'
      );
      return;
    }
    const registered = faceRegistration.data()?.registered === true;
    this.setFaceRegistration(registered);
    if (!registered) {
      this.showError(
        'Facial recognition required',
        'You have not completed facial recognition yet. You must register your face first before you can take attendance. The Face Registration page is now open.'
      );
      openView('face');
      return;
    }
    let checkInResult = await this.checkIn.begin(selectedEvent, button);
    if (!checkInResult.available) {
      if (!checkInResult.cancelled)
        showDashboardToast(
          'Attendance unavailable',
          'Attendance is allowed from Time In until Time Out. Check-ins after the cutoff are marked Late.'
        );
      return;
    }
    button.disabled = true;
    try {
      let checkInLocation;
      if (selectedEvent.requiresGeofence) {
        this.loading.update(loadingKey, 'Verifying location…');
        showDashboardToast(
          'Checking your location',
          'Allow location access to confirm you are in the attendance area.'
        );
        checkInLocation = await this.verifiedGeofenceLocation(selectedEvent);
      }
      // GPS can take 15 seconds. Re-evaluate and request late consent if the
      // cutoff was crossed; never silently submit the original Present label.
      if (this.checkIn.policy) {
        const latest = this.checkIn.policy.evaluateCheckIn(selectedEvent);
        if (latest.arrivalStatus !== checkInResult.arrivalStatus && latest.available)
          checkInResult = await this.checkIn.begin(selectedEvent, button);
        else checkInResult = latest;
        if (!checkInResult.available) {
          button.disabled = false;
          if (!checkInResult.cancelled)
            showDashboardToast(
              'Attendance window closed',
              'The window closed while verifying your location. Ask an Attendance Manager to review your attendance.'
            );
          return;
        }
      }
      const attendanceReference = doc(db, 'attendance', `${currentUser.uid}_${selectedEvent.id}`);
      this.loading.update(loadingKey, 'Saving attendance…');
      const attendancePayload = {
        studentUid: currentUser.uid,
        studentId: currentUserProfile.accountId || '',
        eventId: selectedEvent.id,
        eventName: selectedEvent.name || 'Attendance event',
        eventType: selectedEvent.type || 'School Event',
        eventDescription: selectedEvent.description || '',
        eventDate: selectedEvent.date || '',
        timeIn: selectedEvent.timeIn || '',
        timeOut: selectedEvent.timeOut || '',
        location: selectedEvent.location || '',
        audience: selectedEvent.audience || 'All students',
        ...(checkInLocation ? { checkInLocation } : {}),
        attendedAt: serverTimestamp(),
        checkedInAt: serverTimestamp(),
        status: 'checked-in',
        arrivalStatus: checkInResult.arrivalStatus,
      };
      const result = await this.submission.submitCheckIn({
        reference: attendanceReference,
        payload: attendancePayload,
        matches: (data) =>
          data.studentUid === currentUser.uid &&
          data.eventId === selectedEvent.id &&
          Boolean(data.checkedInAt),
      });
      if (result.state === 'busy') {
        button.disabled = false;
        return;
      }
      if (result.state === 'unknown') {
        showDashboardToast(
          'Attendance status unknown',
          'The connection failed before attendance could be confirmed. Refresh to check the saved record before retrying.'
        );
        button.disabled = false;
        return;
      }
      if (result.state === 'confirmation-pending') {
        this.loading.finish(loadingKey, 'Saved · refresh');
        showDashboardToast(
          'Attendance saved — confirmation pending',
          'The server accepted your attendance. Do not submit again; refresh when your connection recovers.'
        );
        return;
      }
      const savedRecord = result.snapshot;
      this.loading.finish(loadingKey, 'Checked in');
      if (savedRecord) this.bridge.publish(savedRecord.id, savedRecord.data());
      const arrivalStatus = savedRecord
        ? savedRecord.data().arrivalStatus
        : checkInResult.arrivalStatus;
      if (result.state === 'existing')
        showDashboardToast(
          'Attendance already recorded',
          'Your existing check-in was preserved; no duplicate was created.'
        );
      else
        showDashboardToast(
          arrivalStatus === 'late' ? 'Late attendance recorded' : 'Attendance recorded',
          arrivalStatus === 'late'
            ? 'Your attendance was saved as Late.'
            : 'Your attendance was saved successfully.',
          { attendanceSuccess: true }
        );
    } catch (error) {
      if (error.geofenceIssue === 'location') {
        this.showLocationError(error);
      } else if (error.geofenceIssue === 'outside') {
        this.showError(
          'You are outside the attendance area',
          this.outsideGeofenceMessage(error, 'check in')
        );
      } else if (error.geofenceIssue === 'configuration') {
        this.showError('Attendance area unavailable', error.message);
      } else {
        console.error('Attendance submission failed', {
          code: error.code,
          stage: error.attendanceStage,
        });
        showDashboardToast('Attendance rejected', this.submissionErrorMessage(error));
      }
      button.disabled = false;
    }
  }
}
