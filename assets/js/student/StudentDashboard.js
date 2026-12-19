import { withButtonProgress } from '../controllers/ui/ButtonProgress.js';
import { EventRosterRepository } from '../controllers/events/EventRosterRepository.js';
import { FaceEnrollmentController } from '../controllers/accounts/FaceEnrollmentController.js';
import { profileFormState, sameProfileForm } from '../core/students/ProfileFormState.js';
import {
  DuringAttendancePolicy,
  duringStatusMarkup,
} from '../core/attendance/DuringAttendancePolicy.js';
import { PasswordRecoveryController } from '../controllers/accounts/PasswordRecoveryController.js';
import { DeviceSessionController } from '../controllers/accounts/DeviceSessionController.js';
import {
  D1_PRESENCE_ENABLED,
  PRESENCE_HEARTBEAT_MS,
  PresenceClient,
} from '../controllers/data/PresenceClient.js';
import {
  D1_DIRECTORY_ENABLED,
  StudentDirectoryClient,
} from '../controllers/data/StudentDirectoryClient.js';
import { refreshMascotContext } from '../controllers/ui/PresenceMascotController.js';
import { SessionToastFeedback } from '../controllers/ui/DashboardToastController.js';
import { AttendanceReadinessController } from '../controllers/attendance/AttendanceReadinessController.js';
import {
  attendanceTimeIssue,
  attendanceReviewLabel,
} from '../core/attendance/AttendanceTimePolicy.js';
import { ControllerScope } from '../core/shared/ControllerScope.js';
import { StableListRenderer } from '../core/shared/StableListRenderer.js';
import { CoursePolicy } from '../core/students/CoursePolicy.js';
import {
  ageLabel,
  hometownLabel,
  hometownForm,
  fillHometownForm,
} from '../core/students/StudentPersonalInfo.js';
import { GenderPolicy } from '../core/students/GenderPolicy.js';
import { PasswordResetApi } from '../controllers/accounts/PasswordResetApi.js';
import { signInWithEmailAndPassword as signInAfterPasswordReset } from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js';
import { EventAudiencePolicy } from '../controllers/events/EventAudiencePolicy.js';
import { StudentPasswordPolicy } from '../core/accounts/StudentPasswordPolicy.js';
import { StudentHistoryStatusPolicy } from '../controllers/students/StudentHistoryStatusPolicy.js';
import { StudentAttendancePresenter } from '../controllers/students/StudentAttendancePresenter.js';
import { StudentHistoryPresenter } from '../controllers/students/StudentHistoryPresenter.js';
import { SurveyConfirmationController } from '../controllers/surveys/SurveyConfirmationController.js';
import { StudentIdentityController } from '../controllers/students/StudentIdentityController.js';
import { StudentAttendanceController } from '../controllers/attendance/StudentAttendanceController.js?v=20261122-feature-folders';
import {
  currentUser,
  currentUserProfile,
  escapeHtml,
  formatBirthday,
  FineModalController,
  showDashboardToast,
  uploadFacePhotoToDrive,
  waitForFaceRegistration,
  openView,
  formatEventDate,
  formatEventTime,
  timePlusMinutes,
  formatTimeWindow,
  eventOpenDate,
  eventCloseDate,
  eventCheckInCloseDate,
  eventCheckoutCloseDate,
  isCheckoutAvailable,
  isEventFinished,
  attendanceDuration,
  getEventStatus,
  eventStatusBadge,
  getInitials,
  formatServiceMinutes,
  formatFineDate,
  formatFineTimestamp,
  getFineHistory,
  updateDashboardGreeting,
  createDeviceSessionToken,
  auth,
  db,
  signOut,
  collection,
  deleteField,
  doc,
  getDocFromServer,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
  sessionState,
} from '../dashboard.js?v=20261122-feature-folders';
import { ScopedSubscriptions } from '../core/shared/ScopedSubscriptions.js';
import { ROLE_VIEWS } from '../core/security/permissions.js?v=20261122-feature-folders';
import { DailyAttendanceClock } from '../controllers/attendance/DailyAttendanceClock.js';
import {
  AttendancePolicy,
  LateCheckInModal,
  AttendanceCheckInController,
  AttendanceRealtimeBridge,
} from '../controllers/attendance/AttendanceController.js?v=20261122-feature-folders';
import { AttendanceSummaryService } from '../controllers/reports/AttendanceSummaryService.js';
import { StudentAttendanceListController } from '../controllers/attendance/StudentAttendanceListController.js?v=20261122-feature-folders';
import { AttendanceToolbarController } from '../controllers/attendance/AttendanceToolbarController.js';
import { EventSchedulePresenter } from '../controllers/events/EventSchedulePresenter.js';
import { AttendanceViews } from '../controllers/attendance/AttendanceViews.js';
import { AttendanceAlertsController } from '../controllers/attendance/AttendanceAlertsController.js';
import { onAuthStateChanged } from '../dashboard.js?v=20261122-feature-folders';
import { StudentAttendanceSummaryController } from '../controllers/reports/StudentAttendanceSummaryController.js';
import {
  PushAttendanceNotifications,
  stopAttendancePush,
} from '../controllers/notifications/PushAttendanceNotifications.js';
const requiresPasswordChange = (profile) =>
  profile?.passwordResetRequired === true || profile?.mustChangePassword === true;
const historicalEventViews = ['dashboard', 'attendances', 'history', 'fines', 'profile'];

export class StudentDashboard {
  constructor({
    document = globalThis.document,
    window = globalThis.window,
    sessionStorage = globalThis.sessionStorage,
    metrics,
    loading,
  } = {}) {
    this.document = document;
    this.window = window;
    this.sessionStorage = sessionStorage;
    this.metrics = metrics;
    this.loading = loading;
    this.identity = new StudentIdentityController({ document, storage: sessionStorage });
    this.scope = new ControllerScope();
    this.lastMarkup = new WeakMap();
    this.listen = this.listen.bind(this);
    this.changeSubscriptions = this.changeSubscriptions.bind(this);
    this.updatePresence = this.updatePresence.bind(this);
    this.updatePhotoPreview = this.updatePhotoPreview.bind(this);
    this.prepareProfilePhoto = this.prepareProfilePhoto.bind(this);
    this.closeStudentProfileModal = this.closeStudentProfileModal.bind(this);
    this.openRequiredPasswordChangeModal = this.openRequiredPasswordChangeModal.bind(this);
    this.closeRequiredPasswordChangeModal = this.closeRequiredPasswordChangeModal.bind(this);
    this.renderEvents = this.renderEvents.bind(this);
    this.scheduleEventRender = this.scheduleEventRender.bind(this);
    this.scheduleEventStatusRefresh = this.scheduleEventStatusRefresh.bind(this);
    this.renderAttendanceSummary = this.renderAttendanceSummary.bind(this);
    this.renderMyAttendances = this.renderMyAttendances.bind(this);
    this.renderFines = this.renderFines.bind(this);
    this.renderProfile = this.renderProfile.bind(this);
    this.serviceRecordMarkup = this.serviceRecordMarkup.bind(this);
    this.openCommunityServiceModal = this.openCommunityServiceModal.bind(this);
    this.openAllStudentFinesModal = this.openAllStudentFinesModal.bind(this);
    this.closeCommunityServiceModal = this.closeCommunityServiceModal.bind(this);
    this.closeGeofenceError = this.closeGeofenceError.bind(this);
    this.showGeofenceError = this.showGeofenceError.bind(this);
    this.lockFaceRegistration = this.lockFaceRegistration.bind(this);
    this.unlockFaceRegistration = this.unlockFaceRegistration.bind(this);
    this.setFaceGuidance = this.setFaceGuidance.bind(this);
    this.handleInitializePresenceFocus = this.handleInitializePresenceFocus.bind(this);
    this.handleInitializePresencePagehide = this.handleInitializePresencePagehide.bind(this);
    this.handleStudentProfileContentClick = this.handleStudentProfileContentClick.bind(this);
    this.handleStudentProfileFormSubmit = this.handleStudentProfileFormSubmit.bind(this);
    this.handleProfilePhotoChange = this.handleProfilePhotoChange.bind(this);
    this.handleRemoveProfilePhotoClick = this.handleRemoveProfilePhotoClick.bind(this);
    this.handleProfileFirstNameInput = this.handleProfileFirstNameInput.bind(this);
    this.handleProfileLastNameInput = this.handleProfileLastNameInput.bind(this);
    this.handleStudentProfileModalClick = this.handleStudentProfileModalClick.bind(this);
    this.handleWireProfileActionsKeydown = this.handleWireProfileActionsKeydown.bind(this);
    this.handleRequiredPasswordChangeFormSubmit =
      this.handleRequiredPasswordChangeFormSubmit.bind(this);
    this.handleStudentFineListClick = this.handleStudentFineListClick.bind(this);
    this.handleStudentProfileContentClick2 = this.handleStudentProfileContentClick2.bind(this);
    this.handleAbsenceSummaryCardClick = this.handleAbsenceSummaryCardClick.bind(this);
    this.handleWireFineActionsKeydown = this.handleWireFineActionsKeydown.bind(this);
    this.handleGeofenceErrorModalClick = this.handleGeofenceErrorModalClick.bind(this);
    this.handleStudentEventHistoryClick = this.handleStudentEventHistoryClick.bind(this);
    this.handleStudentAttendanceListClick = this.handleStudentAttendanceListClick.bind(this);
  }
  dispose() {
    this.presenceDisposed = true;
    this.communityServiceModalController?.dispose?.();
    this.scope.dispose();
  }
  initialize() {
    if (!this.scope.initialize()) return;
    this.initializeState();
    this.initializePresence();
    this.wireProfileActions();
    this.wireFineActions();
    this.wireAttendanceActions();
    this.wireFaceRegistrationActions();
    this.applyProfile(currentUserProfile);
    this.studentSummary = new StudentAttendanceSummaryController({
      document: this.document,
      window: this.window,
      getState: () => ({
        student: { ...this.studentProfile, uid: currentUser.uid },
        events: this.events,
        attendance: this.attendance,
        view: this.view,
        verified: Boolean(
          this.eventsConfirmed &&
          this.attendanceConfirmed &&
          !this.attendanceHasPendingWrites &&
          this.window.navigator?.onLine !== false
        ),
      }),
      onTabChange: (name) => {
        this.correctionRequests?.onStudentView?.();
        if (name === 'requests')
          void this.initializeCorrectionRequests().catch(() => {
            showDashboardToast('Requests unavailable', 'Reload the page and try again.');
          });
      },
      requestCorrection: async (eventId, kind) => {
        try {
          await this.initializeCorrectionRequests();
          if (this.scope.initialized) this.correctionRequests?.openStudentForm(eventId, kind);
        } catch {
          showDashboardToast('Request unavailable', 'Reload the page and try again.');
        }
      },
    });
    this.studentSummary.initialize();
    this.scope.addCleanup(() => this.studentSummary.dispose());
    this.attendanceAlerts = new AttendanceAlertsController({
      uid: currentUser.uid,
      document: this.document,
      window: this.window,
      getState: () => ({
        student: { ...this.studentProfile, uid: currentUser.uid },
        events: this.events,
        attendance: this.attendance,
        ready:
          !requiresPasswordChange(this.studentProfile) &&
          this.eventsConfirmed &&
          this.attendanceConfirmed,
      }),
    });
    this.attendanceAlerts.initialize();
    this.scope.addCleanup(() => this.attendanceAlerts.dispose());
    this.attendancePush = new PushAttendanceNotifications({
      getUser: () => auth.currentUser,
      getStudent: () => this.studentProfile,
      notify: showDashboardToast,
      onOpen: (eventId) => {
        this.pushEventId = eventId;
        openView('events');
        this.openPushEvent();
        this.scheduleEventRender();
      },
    });
    void this.attendancePush.initialize().catch(() => {});
    this.scope.addCleanup(() => this.attendancePush.dispose());
    this.scope.addCleanup(
      onAuthStateChanged(auth, (user) => {
        if (!user || user.uid !== this.attendanceAlerts.uid) {
          void this.attendanceAlerts.stop().catch(() => {});
          void stopAttendancePush().catch(() => {});
        }
      })
    );
    this.startSubscriptions();
    void this.initializeCorrectionRequests().catch(() => {});
  }
  async initializeCorrectionRequests() {
    if (requiresPasswordChange(this.studentProfile || currentUserProfile)) return;
    const { CorrectionRequestsController } =
      await import('../controllers/attendance/CorrectionRequestsController.js');
    if (
      !this.scope.initialized ||
      this.correctionRequests ||
      requiresPasswordChange(this.studentProfile)
    )
      return;
    this.correctionRequests = new CorrectionRequestsController({
      onStudentSummary: () => this.studentSummary?.selectTab('summary'),
      root: this.document.querySelector('#studentCorrectionRequests'),
      db,
      user: currentUser,
      window: this.window,
      getView: () => this.view,
      getEvents: () => this.events,
      getStudent: () => ({ ...this.studentProfile, uid: currentUser.uid }),
      escapeHtml,
      notify: showDashboardToast,
    });
    this.correctionRequests.initialize();
    this.scope.addCleanup(() => this.correctionRequests?.dispose());
  }
  initializeState() {
    const dashboard = this;
    dashboard.subscriptions = new ScopedSubscriptions({
      isEnabled: (key) =>
        key === 'profile' ||
        !requiresPasswordChange(dashboard.studentProfile || currentUserProfile),
      onError: (error, key) => {
        dashboard.loading?.settle(key);
        if (['events', 'event-history'].includes(key)) {
          dashboard.eventsConfirmed = false;
          const source = dashboard.eventSources.get(key === 'events' ? 'current' : 'history');
          if (source) source.confirmed = false;
        }
        if (key === 'attendance') dashboard.attendanceConfirmed = false;
        dashboard.studentSummary?.render();
        console.error(key, error);
        showDashboardToast('Data sync unavailable', 'Check your connection and reload to retry.');
      },
    });
    dashboard.scope.listen(dashboard.window, 'presence:viewchange', dashboard.changeSubscriptions);
    dashboard.subscriptions.setVisible(!dashboard.document.hidden);
    dashboard.scope.listen(dashboard.document, 'visibilitychange', () => {
      dashboard.subscriptions.setVisible(!dashboard.document.hidden);
    });
    dashboard.scope.addCleanup(() => {
      dashboard.subscriptions.stop();
      dashboard.window.removeEventListener('presence:viewchange', dashboard.changeSubscriptions);
    });
    dashboard.events = [];
    dashboard.eventSources = new Map();
    dashboard.eventsById = new Map();
    dashboard.attendance = [];
    dashboard.attendanceConfirmed = false;
    dashboard.eventsConfirmed = false;
    dashboard.fines = [];
    dashboard.dismissedIds = new Set();
    dashboard.studentProfile = undefined;
    dashboard.summaryService = new AttendanceSummaryService({
      closeDate: eventCloseDate,
      checkoutCloseDate: eventCheckoutCloseDate,
    });
    dashboard.schedulePresenter = new EventSchedulePresenter({
      formatTime: formatEventTime,
      escapeHtml,
      addMinutes: timePlusMinutes,
      inlineParticipants: true,
    });
    dashboard.attendanceList = new StudentAttendanceListController({
      summary: dashboard.summaryService,
      getEvents: () => dashboard.events,
      render: dashboard.renderMyAttendances,
      notify: showDashboardToast,
    });
    dashboard.attendanceList.initialize();
    dashboard.pendingProfilePhoto = '';
    dashboard.presenceWriteErrorShown = false;
    dashboard.eventRenderFrame = undefined;
    dashboard.eventStatusTimer = undefined;
    dashboard.scope.addCleanup(() => {
      dashboard.attendanceRealtimeBridge.close();
      dashboard.window.clearTimeout(dashboard.eventStatusTimer);
      dashboard.window.cancelAnimationFrame(dashboard.eventRenderFrame);
      dashboard.window.clearInterval(sessionState.presenceHeartbeatTimer);
      sessionState.mediaStream?.getTracks().forEach((track) => track.stop());
    });
  }
  initializePresence() {
    const dashboard = this;
    sessionState.studentLoggedOut = false;
    dashboard.studentProfileModal = dashboard.document.querySelector('#studentProfileModal');
    dashboard.requiredPasswordChangeModal = dashboard.document.querySelector(
      '#requiredPasswordChangeModal'
    );
    dashboard.requiredPasswordChangeForm = dashboard.document.querySelector(
      '#requiredPasswordChangeForm'
    );
    dashboard.completeRequiredPasswordChange = dashboard.document.querySelector(
      '#completeRequiredPasswordChange'
    );
    dashboard.attendanceCheckInController = new AttendanceCheckInController({
      policy: new AttendancePolicy({
        eventOpenDate,
        eventCheckInCloseDate,
        eventCheckoutCloseDate,
      }),
      lateModal: new LateCheckInModal(dashboard.document.querySelector('#lateCheckInModal')),
    });
    dashboard.attendanceRealtimeBridge = new AttendanceRealtimeBridge();
    dashboard.storedPresenceSession = '';
    try {
      dashboard.storedPresenceSession =
        dashboard.sessionStorage.getItem('presenceDeviceSession') || '';
    } catch {}
    sessionState.presenceSessionId =
      (dashboard.storedPresenceSession.startsWith(`${currentUser.uid}_`)
        ? dashboard.storedPresenceSession
        : '') || `${currentUser.uid}_${createDeviceSessionToken()}`;
    try {
      dashboard.sessionStorage.setItem('presenceDeviceSession', sessionState.presenceSessionId);
    } catch {}
    dashboard.updatePresence('online');
    sessionState.presenceHeartbeatTimer = dashboard.window.setInterval(
      () => dashboard.updatePresence('online'),
      PRESENCE_HEARTBEAT_MS
    );
    dashboard.scope.listen(dashboard.window, 'focus', dashboard.handleInitializePresenceFocus);
    dashboard.scope.listen(
      dashboard.window,
      'pagehide',
      dashboard.handleInitializePresencePagehide
    );
  }
  wireProfileActions() {
    const dashboard = this;
    dashboard.scope.listen(
      dashboard.document.querySelector('#studentProfileContent'),
      'click',
      dashboard.handleStudentProfileContentClick
    );
    dashboard.scope.listen(
      dashboard.document.querySelector('#studentProfileForm'),
      'submit',
      dashboard.handleStudentProfileFormSubmit
    );
    dashboard.scope.listen(
      dashboard.document.querySelector('#profilePhoto'),
      'change',
      dashboard.handleProfilePhotoChange
    );
    dashboard.scope.listen(
      dashboard.document.querySelector('#removeProfilePhoto'),
      'click',
      dashboard.handleRemoveProfilePhotoClick
    );
    dashboard.scope.listen(
      dashboard.document.querySelector('#profileFirstName'),
      'input',
      dashboard.handleProfileFirstNameInput
    );
    dashboard.scope.listen(
      dashboard.document.querySelector('#profileLastName'),
      'input',
      dashboard.handleProfileLastNameInput
    );
    dashboard.document
      .querySelectorAll('[data-close-student-profile]')
      .forEach((button) =>
        dashboard.scope.listen(button, 'click', dashboard.closeStudentProfileModal)
      );
    dashboard.scope.listen(
      dashboard.studentProfileModal,
      'click',
      dashboard.handleStudentProfileModalClick
    );
    dashboard.scope.listen(
      dashboard.document,
      'keydown',
      dashboard.handleWireProfileActionsKeydown
    );
    dashboard.scope.listen(
      dashboard.requiredPasswordChangeForm,
      'submit',
      dashboard.handleRequiredPasswordChangeFormSubmit
    );
    dashboard.scope.listen(
      dashboard.document.querySelector('#requiredPasswordSignOut'),
      'click',
      async () => {
        if (dashboard.passwordRecovery?.active) {
          try {
            await signOut(auth);
            dashboard.passwordRecovery.dispose();
            try {
              dashboard.identity?.clear();
              dashboard.sessionStorage?.removeItem('presenceSession');
              dashboard.sessionStorage?.removeItem('presenceDeviceSession');
            } catch {
              /* Local storage failure must not prevent returning to login. */
            }
            dashboard.window.location.replace('../index.html');
          } catch {
            showDashboardToast('Unable to return to login', 'Please try again.');
          }
          return;
        }
        try {
          await stopAttendancePush(auth.currentUser);
          await DeviceSessionController.release(auth.currentUser);
          await signOut(auth);
          SessionToastFeedback.save(dashboard.sessionStorage, 'logout');
          dashboard.window.location.replace('../index.html');
        } catch {
          showDashboardToast('Unable to sign out', 'Please try again.');
        }
      }
    );
    dashboard.scope.listen(dashboard.requiredPasswordChangeModal, 'keydown', (event) => {
      if (event.key === 'Escape') event.preventDefault();
      if (event.key !== 'Tab') return;
      const controls = [
        ...dashboard.requiredPasswordChangeModal.querySelectorAll('input, button'),
      ].filter((node) => !node.disabled && !node.hidden);
      if (!controls.length) return;
      const first = controls[0],
        last = controls[controls.length - 1];
      if (event.shiftKey && dashboard.document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && dashboard.document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
  }
  wireFineActions() {
    const dashboard = this;
    dashboard.communityServiceModal = dashboard.document.querySelector(
      '#studentCommunityServiceModal'
    );
    dashboard.communityServiceModalContent = dashboard.document.querySelector(
      '#studentCommunityServiceModalContent'
    );
    dashboard.communityServiceModalController = new FineModalController({
      modal: dashboard.communityServiceModal,
      content: dashboard.communityServiceModalContent,
      title: dashboard.document.querySelector('#studentCommunityServiceModalTitle'),
      description: dashboard.document.querySelector('#studentCommunityServiceModalDescription'),
      closeSelector: '[data-close-community-service]',
      document: dashboard.document,
    });
    dashboard.scope.listen(
      dashboard.document.querySelector('#studentFineList'),
      'click',
      dashboard.handleStudentFineListClick
    );
    dashboard.scope.listen(
      dashboard.document.querySelector('#studentProfileContent'),
      'click',
      dashboard.handleStudentProfileContentClick2
    );
    dashboard.scope.listen(
      dashboard.document.querySelector('#absenceSummaryCard'),
      'click',
      dashboard.handleAbsenceSummaryCardClick
    );
    dashboard.scope.listen(dashboard.document, 'keydown', dashboard.handleWireFineActionsKeydown);
  }
  wireAttendanceActions() {
    const dashboard = this;
    dashboard.scope.mount(
      dashboard.document.body,
      'beforeend',
      `<div class="dashboard-modal-backdrop" id="geofenceErrorModal" hidden><section class="dashboard-modal" role="alertdialog" aria-modal="true" aria-labelledby="geofenceErrorTitle" aria-describedby="geofenceErrorMessage"><button class="modal-close" type="button" data-close-geofence-error aria-label="Close">×</button><span class="modal-icon danger presence-modal-logo" aria-hidden="true"></span><h2 id="geofenceErrorTitle">Attendance unavailable</h2><p id="geofenceErrorMessage"></p><div class="modal-actions"><button class="primary-button" type="button" data-close-geofence-error>Okay</button></div></section></div>`
    );
    dashboard.geofenceErrorModal = dashboard.document.querySelector('#geofenceErrorModal');
    dashboard.document
      .querySelectorAll('[data-close-geofence-error]')
      .forEach((element) => dashboard.scope.listen(element, 'click', dashboard.closeGeofenceError));
    dashboard.scope.listen(
      dashboard.geofenceErrorModal,
      'click',
      dashboard.handleGeofenceErrorModalClick
    );
    dashboard.attendanceReadiness = new AttendanceReadinessController({
      document: dashboard.document,
      window: dashboard.window,
      readFace: async () => {
        const snapshot = await getDocFromServer(doc(db, 'faceRegistrations', currentUser.uid));
        return snapshot.data()?.registered === true;
      },
      openFace: () => openView('face'),
    });
    dashboard.scope.addCleanup(() => dashboard.attendanceReadiness.dispose());
    dashboard.attendanceController = new StudentAttendanceController({
      readiness: dashboard.attendanceReadiness,
      getState: () => ({
        events: dashboard.events,
        attendance: dashboard.attendance,
        view: dashboard.view,
        userUid: auth.currentUser?.uid,
        sessionId: sessionState.presenceSessionId,
      }),
      setFaceRegistration: (registered) => {
        dashboard.faceAlreadyRegistered = registered;
      },
      showError: dashboard.showGeofenceError,
      bridge: dashboard.attendanceRealtimeBridge,
      checkIn: dashboard.attendanceCheckInController,
    });
    dashboard.scope.addCleanup(() => {
      dashboard.attendanceList.dispose();
      dashboard.attendanceController.dispose();
    });
    dashboard.historyRemovalConfirmation = new SurveyConfirmationController({
      document: dashboard.document,
      titleId: 'studentHistoryRemovalTitle',
      now: () => dashboard.window.performance?.now() ?? Date.now(),
    });
    dashboard.scope.addCleanup(() => dashboard.historyRemovalConfirmation.dispose());
    dashboard.scope.listen(
      dashboard.document.querySelector('#studentEventHistory'),
      'click',
      dashboard.handleStudentEventHistoryClick
    );
    dashboard.scope.listen(
      dashboard.document.querySelector('#studentAttendanceList'),
      'click',
      dashboard.handleStudentAttendanceListClick
    );
  }
  wireFaceRegistrationActions() {
    const dashboard = this;
    dashboard.startCameraButton = dashboard.document.querySelector('#startCamera');
    dashboard.cameraPlaceholder = dashboard.document.querySelector('#cameraPlaceholder');
    dashboard.faceCameraBox = dashboard.document.querySelector('#faceCameraBox');
    dashboard.faceGuidancePanel = dashboard.document.querySelector('#faceGuidancePanel');
    dashboard.faceGuidanceStep = dashboard.document.querySelector('#faceGuidanceStep');
    dashboard.faceGuidanceTitle = dashboard.document.querySelector('#faceGuidanceTitle');
    dashboard.faceGuidanceMessage = dashboard.document.querySelector('#faceGuidanceMessage');
    dashboard.faceEnrollment = new FaceEnrollmentController({
      document: dashboard.document,
      window: dashboard.window,
      getUser: () => auth.currentUser || currentUser,
      upload: (image) => uploadFacePhotoToDrive(image, dashboard.studentProfile),
      wait: waitForFaceRegistration,
      notify: showDashboardToast,
    });
    dashboard.scope.addCleanup(() => dashboard.faceEnrollment.dispose());
    dashboard.faceAlreadyRegistered = false;
    dashboard.scope.listen(
      dashboard.startCameraButton,
      'click',
      () => void dashboard.faceEnrollment.open()
    );
  }
  startSubscriptions() {
    const dashboard = this;
    dashboard.listen('profile', ['*'], doc(db, 'students', currentUser.uid), async (snapshot) => {
      if (!snapshot.exists()) {
        dashboard.sessionStorage.removeItem('presenceSession');
        await signOut(auth);
        dashboard.window.location.replace('../index.html');
        return;
      }
      dashboard.applyProfile(snapshot.data());
    });
    // Alerts need current/upcoming schedules, not every past event at sign-in.
    // History/summary views retain the complete query and existing behavior.
    const currentViews = ROLE_VIEWS.student.filter((view) => !historicalEventViews.includes(view));
    dashboard.listen(
      'events',
      currentViews,
      () =>
        query(
          collection(db, 'events'),
          where('rosterPrivacy', '==', true),
          where(
            'checkOutClosesAt',
            '>=',
            new Date(`${DailyAttendanceClock.dateKey()}T00:00:00+08:00`)
          )
        ),
      (snapshot) => dashboard.receiveEvents('current', snapshot)
    );
    dashboard.listen(
      'event-history',
      historicalEventViews,
      query(collection(db, 'events'), where('rosterPrivacy', '==', true), orderBy('openAt', 'asc')),
      (snapshot) => dashboard.receiveEvents('history', snapshot)
    );
    dashboard.listen(
      'attendance',
      ROLE_VIEWS.student,
      query(collection(db, 'attendance'), where('studentUid', '==', currentUser.uid)),
      (snapshot) => dashboard.receiveAttendance(snapshot)
    );
    dashboard.listen(
      'dismissed-history',
      ['history'],
      query(collection(db, 'dismissedHistory'), where('studentUid', '==', currentUser.uid)),
      (snapshot) => {
        dashboard.dismissedIds = new Set(snapshot.docs.map((item) => item.data().eventId));
        dashboard.scheduleEventRender();
      }
    );
    dashboard.listen(
      'fines',
      ['dashboard', 'fines', 'profile', 'more'],
      query(collection(db, 'fines'), where('studentUid', '==', currentUser.uid)),
      (snapshot) => {
        dashboard.fines = snapshot.docs.map((item) => ({
          id: item.id,
          ...item.data(),
        }));
        dashboard.renderFines();
        dashboard.renderProfile();
      }
    );
    dashboard.listen(
      'face',
      ['face', 'profile', 'events'],
      doc(db, 'faceRegistrations', currentUser.uid),
      (snapshot) => {
        if (snapshot.data()?.registered) {
          dashboard.document.querySelector('#faceStatus').textContent = 'Registered';
          dashboard.document.querySelector('#faceStatus').className = 'badge green';
          dashboard.lockFaceRegistration();
        } else {
          dashboard.unlockFaceRegistration();
        }
      }
    );
  }
  receiveAttendance(snapshot) {
    this.attendanceConfirmed = !snapshot.metadata?.fromCache;
    this.attendanceHasPendingWrites = Boolean(snapshot.metadata?.hasPendingWrites);
    const confirmed = new Map(this.attendance.map((record) => [record.id, record]));
    this.attendance = snapshot.docs.flatMap((item) => {
      const data = item.data();
      if (item.metadata?.hasPendingWrites && data.status === 'checked-in') {
        // A pending creation is not saved attendance. A competing retry must
        // retain the original confirmed record until the server resolves it.
        const previous = confirmed.get(item.id);
        return previous ? [previous] : [];
      }
      return [{ id: item.id, ...data }];
    });
    this.scheduleEventRender();
    this.renderMyAttendances();
    this.attendanceAlerts?.update();
  }
  receiveEvents(source, snapshot) {
    this.eventSources.set(source, {
      events: snapshot.docs.map((item) => ({
        id: item.id,
        ...item.data(),
        ...(item.data().rosterId ? { rosterPending: true } : {}),
      })),
      confirmed: !snapshot.metadata?.fromCache && !snapshot.metadata?.hasPendingWrites,
    });
    this.refreshEventSource();
    if (snapshot.docs.some((item) => item.data().rosterId)) void this.loadEventEligibility(source);
    this.loading?.settle('events');
    this.metrics?.finish('events-first-data');
  }
  async loadEventEligibility(source) {
    if (!currentUser) return;
    const snapshot = this.eventSources.get(source),
      uid = currentUser.uid;
    if (this.eventRosterRepository?.uid !== uid) {
      this.eventRosterRepository = new EventRosterRepository({
        uid,
        storage: this.sessionStorage,
        loadEligibility: (eventIds) =>
          new PasswordResetApi().call(
            '/v1/student/event-eligibility',
            auth.currentUser,
            { eventIds },
            { forceRefresh: false }
          ),
      });
    }
    try {
      const events = await this.eventRosterRepository.hydrate(snapshot.events);
      if (
        this.eventSources.get(source) !== snapshot ||
        currentUser?.uid !== uid ||
        !this.scope.initialized
      )
        return;
      snapshot.events = events;
      this.refreshEventSource();
    } catch (error) {
      if (this.eventSources.get(source) !== snapshot || !this.scope.initialized) return;
      const announce = snapshot.confirmed;
      snapshot.confirmed = false;
      this.refreshEventSource();
      if (announce) showDashboardToast('Unable to check event eligibility', error.message);
    }
  }
  refreshEventSource() {
    const source = this.eventSources.get(
      historicalEventViews.includes(this.view) ? 'history' : 'current'
    );
    this.events = (source?.events || [])
      .slice()
      .sort((a, b) => eventOpenDate(a) - eventOpenDate(b));
    this.eventsConfirmed =
      source?.confirmed === true && this.events.every((event) => !event.rosterPending);
    this.eventsById = new Map(this.events.map((event) => [event.id, event]));
    this.openPushEvent?.();
    this.correctionRequests?.refreshEvents();
    this.scheduleEventRender();
    this.renderMyAttendances();
    this.scheduleEventStatusRefresh();
    this.attendanceAlerts?.update();
  }
  applyProfile(profile) {
    if (!this.scope.initialized || !profile || !Object.keys(profile).length) return;
    this.studentProfile = CoursePolicy.profile(profile);
    if (requiresPasswordChange(this.studentProfile)) this.faceEnrollment?.close();
    if (requiresPasswordChange(this.studentProfile))
      void stopAttendancePush(auth.currentUser).catch(() => {});
    // Keep only the readable profile listener while the reset lock is active.
    if (this.subscriptions?.view != null) this.subscriptions.setView(this.subscriptions.view);
    if (requiresPasswordChange(this.studentProfile) && this.correctionRequests) {
      this.correctionRequests.dispose();
      this.correctionRequests = undefined;
    }
    this.studentSummary?.render();
    this.attendanceAlerts?.update();
    this.correctionRequests?.refreshEvents();
    this.identity.save(currentUser.uid, profile);
    this.renderProfile();
    this.scheduleEventRender();
    if (
      this.studentProfile.mustChangePassword === true ||
      this.studentProfile.passwordResetRequired === true ||
      this.requiredPasswordChangeBusy
    )
      this.openRequiredPasswordChangeModal();
    else this.closeRequiredPasswordChangeModal();
  }
  listen(key, views, reference, callback) {
    const dashboard = this;
    const receive = (snapshot) => {
      const result = callback(snapshot);
      if (key === 'profile' || !snapshot.metadata?.fromCache) dashboard.loading?.settle(key);
      return result;
    };
    return dashboard.subscriptions.register(key, views, (guard, onError) => {
      if (['events', 'event-history'].includes(key)) {
        const source = dashboard.eventSources.get(key === 'events' ? 'current' : 'history');
        if (source) source.confirmed = false;
        dashboard.eventsConfirmed = false;
      }
      const source = typeof reference === 'function' ? reference() : reference;
      return ['attendance', 'events', 'event-history'].includes(key)
        ? onSnapshot(source, { includeMetadataChanges: true }, guard(receive), onError)
        : onSnapshot(source, guard(receive), onError);
    });
  }
  changeSubscriptions(event) {
    const dashboard = this;
    dashboard.view = event.detail.viewName;
    if (dashboard.view !== 'face') dashboard.faceEnrollment?.close();
    if (dashboard.view !== 'history') dashboard.historyRemovalConfirmation?.finish(false);
    dashboard.subscriptions.setView(dashboard.view);
    dashboard.refreshEventSource();
    dashboard.scheduleEventRender();
    dashboard.renderMyAttendances();
    if (dashboard.view === 'fines') dashboard.renderFines();
  }
  updatePresence(status = 'online', silent = false) {
    if (this.requiredPasswordChangeBusy || this.subscriptions?.paused) return Promise.resolve();
    if (requiresPasswordChange(this.studentProfile || currentUserProfile)) return Promise.resolve();
    if (
      this.presenceDisposed ||
      sessionState.studentLoggedOut ||
      !currentUser?.uid ||
      auth.currentUser?.uid !== currentUser.uid ||
      !sessionState.presenceSessionId
    )
      return Promise.resolve();
    const pending = Promise.resolve(sessionState.presenceWrite)
      .catch(() => {})
      .then(() => {
        if (
          this.presenceDisposed ||
          sessionState.studentLoggedOut ||
          auth.currentUser?.uid !== currentUser.uid
        )
          return;
        return this.writePresence(status, silent);
      });
    sessionState.presenceWrite = pending;
    return pending;
  }
  async writePresence(status = 'online', silent = false) {
    const dashboard = this;
    if (requiresPasswordChange(dashboard.studentProfile || currentUserProfile)) return;
    if (D1_PRESENCE_ENABLED) {
      try {
        this.presenceClient ||= new PresenceClient();
        await this.presenceClient.write(auth.currentUser, status === 'online');
      } catch {
        if (!silent && !this.presenceWriteErrorShown) {
          this.presenceWriteErrorShown = true;
          showDashboardToast(
            'Live status unavailable',
            'Online status could not sync. Attendance remains separate; retry when connected.'
          );
        }
      }
      return; // Never duplicate D1 heartbeats into Firestore, including on failure.
    }
    const online = status === 'online';
    const statusPayload = {
      online,
      status,
      lastSeen: serverTimestamp(),
      offlineAt: online ? deleteField() : serverTimestamp(),
    };
    try {
      const accountSessionId = (await auth.currentUser.getIdTokenResult()).claims.presenceSession;
      await setDoc(
        doc(db, 'presenceSessions', sessionState.presenceSessionId),
        {
          studentUid: currentUser.uid,
          sessionId: sessionState.presenceSessionId,
          ...(accountSessionId ? { accountSessionId } : {}),
          ...statusPayload,
        },
        {
          merge: true,
        }
      );
    } catch (error) {
      console.error('PRESENCE UPDATE FAILED:', error);
      try {
        await setDoc(doc(db, 'presence', currentUser.uid), statusPayload, {
          merge: true,
        });
      } catch (fallbackError) {
        console.error('PRESENCE FALLBACK FAILED:', fallbackError);
        if (!silent && !dashboard.presenceWriteErrorShown) {
          dashboard.presenceWriteErrorShown = true;
          showDashboardToast(
            'Live status unavailable',
            fallbackError.code === 'permission-denied'
              ? 'Publish the latest database rules, then reload this device.'
              : 'This device could not sync its online status.'
          );
        }
      }
    }
  }
  updatePhotoPreview(photoDataUrl = '') {
    const dashboard = this;
    const image = dashboard.document.querySelector('#profilePhotoPreviewImage');
    const initials = dashboard.document.querySelector('#profilePhotoPreviewInitials');
    if (photoDataUrl) {
      image.src = photoDataUrl;
      image.hidden = false;
      initials.hidden = true;
    } else {
      image.removeAttribute('src');
      image.hidden = true;
      initials.hidden = false;
      initials.textContent = getInitials(
        dashboard.document.querySelector('#profileFirstName').value,
        dashboard.document.querySelector('#profileLastName').value
      );
    }
  }
  async prepareProfilePhoto(file) {
    const dashboard = this;
    if (!file.type.match(/^image\/(jpeg|png|webp)$/))
      throw new Error('Choose a JPG, PNG, or WebP image.');
    if (file.size > 8 * 1024 * 1024) throw new Error('Choose an image smaller than 8 MB.');
    const source = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Unable to read this image.'));
      reader.readAsDataURL(file);
    });
    const image = new Image();
    image.src = source;
    await image.decode();
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    const sourceX = (image.naturalWidth - side) / 2;
    const sourceY = (image.naturalHeight - side) / 2;
    const canvas = dashboard.document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 320;
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, 320, 320);
    context.drawImage(image, sourceX, sourceY, side, side, 0, 0, 320, 320);
    const compressed = canvas.toDataURL('image/jpeg', 0.82);
    if (compressed.length > 350000)
      throw new Error('The processed image is still too large. Try another photo.');
    return compressed;
  }
  closeStudentProfileModal() {
    const dashboard = this;
    dashboard.studentProfileModal.hidden = true;
  }
  openRequiredPasswordChangeModal() {
    const dashboard = this;
    if (!dashboard.requiredPasswordChangeModal.hidden) return;
    dashboard.requiredPasswordChangeForm.reset();
    dashboard.requiredPasswordChangeModal.hidden = false;
    dashboard.document.querySelector('.app-shell')?.setAttribute('inert', '');
    dashboard.document.querySelector('#requiredNewPassword').focus();
  }
  closeRequiredPasswordChangeModal() {
    const dashboard = this;
    dashboard.requiredPasswordChangeModal.hidden = true;
    dashboard.document.querySelector('.app-shell')?.removeAttribute('inert');
    dashboard.requiredPasswordChangeForm.reset();
  }
  currentEventsForStudent() {
    const dashboard = this;
    return AttendanceViews.groups(dashboard.events)
      .filter((sessions) => !AttendanceViews.state(sessions).closed)
      .map((sessions) => AttendanceViews.state(sessions).selected);
  }
  openPushEvent() {
    const event = this.eventsById?.get(this.pushEventId);
    // Resolve older notification targets through the history view only when needed.
    if (!event && this.pushEventId && this.view === 'events' && this.eventsConfirmed) {
      openView('attendances');
      return;
    }
    if (!event || !AttendanceViews.state(AttendanceViews.related(event, this.events)).closed)
      return;
    this.pushEventId = undefined;
    openView('attendances');
    const summary = this.studentSummary;
    if (!summary?.month) return;
    summary.selectTab('summary');
    summary.month.value = '';
    summary.render();
    summary.event.value = event.sessionGroupId || event.id;
    summary.session.value = AttendanceViews.label(event).toLowerCase();
    summary.page = 0;
    summary.render();
  }
  renderEvents() {
    const dashboard = this;
    refreshMascotContext(dashboard.document);
    if (!['dashboard', 'events', 'history'].includes(dashboard.view)) return;
    if (dashboard.view === 'history') {
      dashboard.renderAttendanceSummary();
      return;
    }
    const attendanceByEventId = new Map(
      dashboard.attendance.map((record) => [record.eventId, record])
    );
    const activeEvents = dashboard.currentEventsForStudent();
    const pushEvent = dashboard.eventsById?.get(dashboard.pushEventId);
    const pushGroup = pushEvent?.sessionGroupId || pushEvent?.id;
    if (pushGroup)
      activeEvents.sort(
        (a, b) =>
          Number((b.sessionGroupId || b.id) === pushGroup) -
          Number((a.sessionGroupId || a.id) === pushGroup)
      );
    const eventGrid = dashboard.document.querySelector('#studentEventGrid');
    const timeline = dashboard.document.querySelector('#studentEventTimeline');
    if (!activeEvents.length) {
      if (dashboard.view === 'events')
        dashboard.updateMarkup(
          eventGrid,
          '<div class="empty-state panel event-empty">No open or upcoming events.</div>'
        );
      if (dashboard.view === 'dashboard')
        dashboard.updateMarkup(
          timeline,
          '<div class="empty-state">No open or upcoming events.</div>'
        );
    } else {
      if (dashboard.view === 'events')
        dashboard.updateMarkup(
          eventGrid,
          activeEvents
            .map((event) => {
              const view = AttendanceViews.state(AttendanceViews.related(event, dashboard.events));
              const status = getEventStatus(event);
              const checkInResult =
                dashboard.attendanceCheckInController.policy.evaluateCheckIn(event);
              const attendanceRecord = attendanceByEventId.get(event.id);
              const eligible = EventAudiencePolicy.canAttend(
                { ...dashboard.studentProfile, uid: currentUser.uid },
                event
              );
              const attended = Boolean(attendanceRecord);
              const adminAbsent = attendanceRecord?.status === 'absent';
              const completed =
                attendanceRecord?.status === 'completed' || Boolean(attendanceRecord?.checkedOutAt);
              const checkoutOpen =
                !adminAbsent &&
                !completed &&
                isCheckoutAvailable(event) &&
                (eligible ||
                  Boolean(attendanceRecord?.checkedInAt || attendanceRecord?.attendedAt)) &&
                (!event.checkoutOnlyReopened ||
                  (attendanceRecord?.status === 'checked-in' &&
                    Boolean(attendanceRecord?.checkedInAt)));
              const checkInAvailable = eligible && !attended && checkInResult.available;
              const attendanceIssue = attendanceTimeIssue(attendanceRecord, event);
              const attendanceBadge = adminAbsent
                ? '<span class="badge orange">Absent — admin correction</span>'
                : attendanceIssue
                  ? `<span class="badge orange">${escapeHtml(attendanceReviewLabel(attendanceIssue))}</span>`
                  : completed
                    ? '<span class="badge green">Completed</span>'
                    : attended
                      ? `<span class="badge green">${checkoutOpen ? 'Checkout available' : 'Checked in'}</span>`
                      : checkInAvailable && checkInResult.arrivalStatus === 'late'
                        ? '<span class="badge orange">Late check-in available</span>'
                        : checkoutOpen
                          ? '<span class="badge blue">Checkout available</span>'
                          : eventStatusBadge(status);
              const description =
                event.description || event.notes || `Attendance event for ${event.audience}.`;
              const eligibilityNotice =
                !eligible && !event.rosterPending
                  ? `<p class="event-card-notice event-eligibility-warning">${
                      !adminAbsent &&
                      !completed &&
                      (attendanceRecord?.checkedInAt || attendanceRecord?.attendedAt)
                        ? 'You aren’t eligible for new check-ins. Your saved check-in can still finish checkout.'
                        : attended
                          ? 'You aren’t eligible for new check-ins. Recorded attendance is kept.'
                          : 'View only · You aren’t eligible to check in for this event.'
                    }</p>`
                  : '';
              const actionNotice = event.checkoutOnlyReopened
                ? '<p class="event-card-notice">Checkout reopened. Only students with an existing check-in can check out; new attendance cannot be recorded.</p>'
                : !attended && checkoutOpen
                  ? '<p class="event-card-notice">Check-in remains available as Late until checkout closes. You may also check out without checking in; that records partial attendance.</p>'
                  : checkInAvailable && checkInResult.arrivalStatus === 'late'
                    ? `<p class="event-card-notice">Check-in is late after ${escapeHtml(formatEventTime(event.checkInCutoff || event.timeOut))}. It remains available until checkout closes.</p>`
                    : '';
              let actionButtons =
                adminAbsent || attendanceIssue
                  ? '<button class="outline-button attendance-action-button" type="button" disabled>Contact an admin to review attendance</button>'
                  : completed
                    ? '<button class="outline-button attendance-action-button" type="button" disabled>✓ Attendance completed</button>'
                    : attended
                      ? `<button class="${checkoutOpen ? 'primary-button' : 'outline-button'} attendance-action-button" type="button" data-check-out-event="${escapeHtml(event.id)}" ${checkoutOpen ? '' : 'disabled'}>${checkoutOpen ? 'Check out' : '✓ Checked in'}</button>`
                      : `${checkInAvailable ? `<button class="primary-button attendance-action-button" type="button" data-attend-event="${escapeHtml(event.id)}">${checkInResult.arrivalStatus === 'late' ? 'Check in late' : 'Check in'}</button>` : ''}${checkoutOpen ? `<button class="outline-button attendance-action-button" type="button" data-check-out-event="${escapeHtml(event.id)}">Check out</button>` : ''}${!checkInAvailable && !checkoutOpen ? `<button class="outline-button attendance-action-button" type="button" disabled>${status === 'closed' ? 'Attendance unavailable' : 'Not open yet'}</button>` : ''}`;
              if (!eligible && !attended)
                actionButtons = `<button class="outline-button attendance-action-button" type="button" disabled>View only - attendance for ${escapeHtml(EventAudiencePolicy.label(event))}</button>`;
              if (event.checkoutOnlyReopened && !completed && !checkoutOpen && eligible)
                actionButtons =
                  '<button class="outline-button attendance-action-button" type="button" disabled>Reopened checkout requires a saved check-in</button>';
              if (!view.current && view.upcoming)
                actionButtons = `<button class="outline-button attendance-action-button" type="button" disabled>${AttendanceViews.label(view.upcoming)} not open yet — opens at ${escapeHtml(formatEventTime(view.upcoming.timeIn))}</button>`;
              if (eligible && DuringAttendancePolicy.state(event, attendanceRecord) === 'open')
                actionButtons += `<button class="primary-button attendance-action-button" type="button" data-during-attendance="${escapeHtml(event.id)}">Confirm during attendance</button>`;
              return `<article class="event-card" data-event-group="${escapeHtml(event.sessionGroupId || event.id)}"><div class="event-accent"></div><div class="event-body"><div class="event-card-kicker"><span class="event-type-badge">${escapeHtml(event.type || 'School Event')}</span><span class="event-date">${escapeHtml(formatEventDate(event.date))}</span></div><h3>${escapeHtml(AttendanceViews.title(event))}</h3><div class="event-description"><strong>Description</strong>${escapeHtml(description)}</div>${dashboard.schedulePresenter.render(event, dashboard.events)}${eligibilityNotice}${actionNotice}${duringStatusMarkup(event, attendanceRecord, escapeHtml)}${eligible && event.hasSurvey && !event.surveyArchived ? `<div class="survey-student-tools"><button class="outline-button" type="button" data-survey-event="${escapeHtml(event.id)}">Open / resume survey</button></div>` : ''}<div class="event-card-actions">${!eligible && !attended ? '<span class="badge blue">View only</span>' : attendanceBadge}<div class="event-card-attendance-actions">${actionButtons}</div></div></div></article>`;
            })
            .join('')
        );
      if (dashboard.view === 'events' && pushGroup) {
        const card = [...eventGrid.querySelectorAll('[data-event-group]')].find(
          (node) => node.dataset.eventGroup === pushGroup
        );
        if (card) {
          card.setAttribute('tabindex', '-1');
          card.scrollIntoView?.({ block: 'center' });
          card.focus?.({ preventScroll: true });
          dashboard.pushEventId = undefined;
        }
      }
      if (dashboard.view === 'dashboard')
        dashboard.updateMarkup(
          timeline,
          `<div class="timeline">${activeEvents
            .slice(0, 4)
            .map(
              (event) =>
                `<div class="timeline-item"><span class="timeline-time">${escapeHtml(formatEventTime(event.timeIn))}</span><div class="timeline-main"><strong>${escapeHtml(AttendanceViews.title(event))}</strong><small>${escapeHtml(formatEventDate(event.date))} · ${escapeHtml(formatTimeWindow(event))}</small></div>${attendanceByEventId.get(event.id)?.status === 'absent' ? '<span class="badge orange">Absent</span>' : attendanceByEventId.has(event.id) ? '<span class="badge green">Attended</span>' : eventStatusBadge(getEventStatus(event))}</div>`
            )
            .join('')}</div>`
        );
    }
    if (dashboard.view === 'events') dashboard.attendanceController.syncLoadingButtons();
    dashboard.renderAttendanceSummary();
  }
  scheduleEventRender() {
    const dashboard = this;
    if (dashboard.eventRenderFrame) return;
    dashboard.eventRenderFrame = dashboard.window.requestAnimationFrame(() => {
      dashboard.eventRenderFrame = undefined;
      dashboard.renderEvents();
    });
  }
  updateMarkup(target, markup) {
    if (this.lastMarkup.get(target) === markup) return false;
    StableListRenderer.render(target, markup, 'data-event-group');
    this.lastMarkup.set(target, markup);
    return true;
  }
  scheduleEventStatusRefresh() {
    const dashboard = this;
    dashboard.window.clearTimeout(dashboard.eventStatusTimer);
    const now = Date.now();
    const nextStatusChange = Math.min(
      ...dashboard.events
        .flatMap((event) => [
          eventOpenDate(event).getTime(),
          eventCheckInCloseDate(event).getTime(),
          eventCloseDate(event).getTime(),
          eventCheckoutCloseDate(event).getTime(),
        ])
        .filter((time) => time > now)
    );
    if (!Number.isFinite(nextStatusChange)) return;
    dashboard.eventStatusTimer = dashboard.window.setTimeout(
      () => {
        dashboard.renderEvents();
        dashboard.renderMyAttendances();
        dashboard.scheduleEventStatusRefresh();
      },
      Math.max(0, nextStatusChange - now) + 50
    );
  }
  renderAttendanceSummary() {
    const dashboard = this;
    if (!['dashboard', 'history'].includes(dashboard.view)) return;
    const result = dashboard.summaryService.summarize(
      {
        ...dashboard.studentProfile,
        uid: currentUser.uid,
      },
      dashboard.events,
      dashboard.attendance,
      {
        coverageConfirmed: dashboard.attendanceConfirmed,
      }
    );
    const { attendedIds, absences, presentDays } = result;
    const closedEvents = dashboard.events.filter(
      (event) =>
        AttendanceViews.state(AttendanceViews.related(event, dashboard.events)).closed &&
        (attendedIds.has(event.id) ||
          dashboard.summaryService.eligibility(
            {
              ...dashboard.studentProfile,
              uid: currentUser.uid,
            },
            event
          ) !== 'excluded')
    );
    dashboard.document.querySelector('#eventsAttendedCount').textContent = result.attendedCount;
    const currentEvents = dashboard.currentEventsForStudent();
    dashboard.document.querySelector('#currentEventsCount').textContent = currentEvents.length;
    dashboard.document.querySelector('#absenceCount').textContent = absences.length;
    dashboard.document.querySelector('#daysPresentCount').textContent = presentDays;
    dashboard.document.querySelector('#eventsAttendedMeta').textContent = result.attendedCount
      ? `${result.attendedCount} attendance record${result.attendedCount === 1 ? '' : 's'}`
      : 'No attendance recorded yet';
    dashboard.document.querySelector('#currentEventsMeta').textContent = currentEvents.length
      ? `${currentEvents.length} active or upcoming event${currentEvents.length === 1 ? '' : 's'}`
      : 'No active or upcoming events';
    dashboard.document.querySelector('#absenceMeta').textContent =
      `${absences.length} confirmed absence${absences.length === 1 ? '' : 's'}`;
    const attention = dashboard.document.querySelector('#attendanceAttention');
    const attentionMeta = dashboard.document.querySelector('#attendanceAttentionMeta');
    if (attention && attentionMeta) {
      const messages = [];
      if (result.review.length)
        messages.push(
          `${result.review.length} checkout${result.review.length === 1 ? ' needs' : 's need'} review`
        );
      if (result.unverified.length)
        messages.push(
          `${result.unverified.length} historical event${result.unverified.length === 1 ? '' : 's'} unverified`
        );
      attentionMeta.textContent = messages.join(' · ');
      attention.hidden = !messages.length;
    }
    dashboard.document
      .querySelector('#absenceSummaryCard')
      .setAttribute(
        'aria-label',
        absences.length
          ? `View details for ${absences.length} absence${absences.length === 1 ? '' : 's'}`
          : 'View absence details'
      );
    dashboard.document.querySelector('#daysPresentMeta').textContent = presentDays
      ? `${presentDays} unique event day${presentDays === 1 ? '' : 's'}`
      : 'Based on attended events';
    if (dashboard.view !== 'history') return;
    const historyAttendance = StudentHistoryStatusPolicy.index(
      dashboard.attendance,
      currentUser.uid
    );
    const reviewIds = new Set(result.review.map((record) => record.eventId));
    const absenceIds = new Set(absences.map((event) => event.id));
    const records = closedEvents
      .filter((event) => !dashboard.dismissedIds.has(event.id))
      .map((event) => ({
        event,
        attendance: historyAttendance.get(event.id),
        coverageConfirmed: dashboard.attendanceConfirmed,
        status: attendedIds.has(event.id)
          ? reviewIds.has(event.id)
            ? 'Needs review'
            : 'Attended'
          : absenceIds.has(event.id)
            ? 'Absent'
            : 'Eligibility unverified',
      }));
    const history = dashboard.document.querySelector('#studentEventHistory');
    history.innerHTML = StudentHistoryPresenter.render(records, {
      escapeHtml,
      formatDate: formatEventDate,
    });
  }
  renderMyAttendances() {
    const dashboard = this;
    dashboard.studentSummary?.render();
    if (dashboard.view !== 'attendances') return;
    const container = dashboard.document.querySelector('#studentAttendanceList');
    const records = dashboard.attendanceList.select(
      dashboard.attendance.slice().sort((first, second) => {
        const firstTime = first.checkedInAt?.seconds || first.attendedAt?.seconds || 0;
        const secondTime = second.checkedInAt?.seconds || second.attendedAt?.seconds || 0;
        return secondTime - firstTime;
      })
    );
    if (!records.length) {
      StableListRenderer.render(
        container,
        AttendanceToolbarController.emptyState({
          filtered: dashboard.attendance.length > 0,
        })
      );
      return;
    }
    StableListRenderer.render(
      container,
      records
        .map((record) => {
          const event = dashboard.eventsById.get(record.eventId) || record;
          const checkedInAt = record.checkedInAt || record.attendedAt;
          const completed = Boolean(record.checkedOutAt);
          const readyToCheckOut =
            !completed && record.status === 'checked-in' && isCheckoutAvailable(event);
          const hasVerifiedCheckIn = Boolean(checkedInAt);
          const partial = record.status === 'checkout-only' || (!hasVerifiedCheckIn && completed);
          const timeIssue = attendanceTimeIssue(record, event);
          const status =
            record.status === 'absent'
              ? 'Absent — admin correction'
              : timeIssue
                ? attendanceReviewLabel(timeIssue)
                : partial
                  ? 'Partial attendance — check-in missed'
                  : completed
                    ? 'Completed'
                    : !hasVerifiedCheckIn
                      ? 'Check-in incomplete'
                      : dashboard.summaryService.needsReview(record, event)
                        ? 'Needs review — missed checkout'
                        : readyToCheckOut
                          ? 'Ready to check out'
                          : 'Checked in';
          const color =
            timeIssue || partial || readyToCheckOut || status.startsWith('Needs review')
              ? 'orange'
              : completed
                ? 'green'
                : status === 'Checked in'
                  ? 'blue'
                  : 'gray';
          return StudentAttendancePresenter.render(
            { record, event, status, color, readyToCheckOut },
            {
              escapeHtml,
              formatTime: formatEventTime,
              addMinutes: timePlusMinutes,
              formatDuration: attendanceDuration,
            }
          );
        })
        .join('')
    );
    dashboard.attendanceController.syncLoadingButtons();
  }
  renderFines() {
    const dashboard = this;
    const container = dashboard.document.querySelector('#studentFineList');
    const fineWarning = dashboard.document.querySelector('#studentFineWarning');
    const hasPendingFine = dashboard.fines.some((fine) => fine.status !== 'Completed');
    fineWarning.hidden = !hasPendingFine;
    fineWarning.closest('.nav-button').classList.toggle('has-pending-fines', hasPendingFine);
    for (const warning of dashboard.document.querySelectorAll?.(
      '[data-student-more-fine-warning]'
    ) || [])
      warning.hidden = !hasPendingFine;
    if (!dashboard.fines.length) {
      container.innerHTML = '<div class="empty-state panel">You have no assigned fines.</div>';
      return;
    }
    const groupedFines = Array.from(
      dashboard.fines
        .reduce((groups, fine) => {
          const reasonKey = String(fine.eventName || 'Attendance absence')
            .trim()
            .toLowerCase();
          const group = groups.get(reasonKey) || [];
          group.push(fine);
          groups.set(reasonKey, group);
          return groups;
        }, new Map())
        .values()
    );
    container.innerHTML = groupedFines
      .map((group) => {
        const firstFine = group[0];
        const totalMinutes = group.reduce(
          (total, fine) => total + (Number(fine.serviceMinutes) || 0),
          0
        );
        const status = group.every((fine) => fine.status === 'Completed') ? 'Completed' : 'Pending';
        const latestAssigned = group.reduce((latest, fine) => {
          const latestTime = latest?.assignedAt?.toDate?.()?.getTime?.() || 0;
          const fineTime = fine.assignedAt?.toDate?.()?.getTime?.() || 0;
          return fineTime > latestTime ? fine : latest;
        }, firstFine);
        const serviceLabel =
          status === 'Completed' ? 'Completed' : `${formatServiceMinutes(totalMinutes)} remaining`;
        const fineIds = group.map((fine) => fine.id).join(',');
        const needsReview = status !== 'Completed';
        const warningBadge = needsReview
          ? '<span class="community-service-warning" role="status"><span aria-hidden="true">!!</span> Needs review</span>'
          : '';
        return `<button class="history-event-card community-service-card${needsReview ? ' needs-settlement' : ''}" type="button" data-open-community-service="${escapeHtml(fineIds)}" aria-label="View attendance-fine details for ${escapeHtml(firstFine.eventName || 'attendance absence')}${needsReview ? ', needs review' : ''}"><div class="history-card-top"><span class="event-type-badge">Attendance fine</span><span class="community-service-card-statuses">${warningBadge}<span class="badge orange">${escapeHtml(serviceLabel)}</span></span></div><h3>${escapeHtml(firstFine.eventName || 'Attendance absence')}</h3><p>${group.length === 1 ? escapeHtml(firstFine.reason || 'No reason provided.') : `${group.length} attendance records combined`}</p><div class="event-detail-boxes"><div><span>Status</span><strong>${escapeHtml(status)}</strong></div><div><span>Assigned</span><strong>${escapeHtml(formatFineDate(latestAssigned.assignedAt))}</strong></div></div><span class="community-service-card-action">View attendance-fine record <span aria-hidden="true">→</span></span></button>`;
      })
      .join('');
  }
  renderProfile() {
    const dashboard = this;
    const container = dashboard.document.querySelector('#studentProfileContent');
    const badge = dashboard.document.querySelector('#profileStatusBadge');
    if (!dashboard.studentProfile) return;
    const fullName = [
      dashboard.studentProfile.firstName,
      dashboard.studentProfile.middleName,
      dashboard.studentProfile.lastName,
    ]
      .filter(Boolean)
      .join(' ');
    const initials = getInitials(
      dashboard.studentProfile.firstName,
      dashboard.studentProfile.lastName
    );
    badge.textContent = 'Profile active';
    badge.className = 'badge green';
    badge.hidden = true;
    dashboard.document.querySelectorAll('[data-student-name]').forEach((element) => {
      element.textContent = fullName;
    });
    dashboard.document.querySelectorAll('[data-student-meta]').forEach((element) => {
      element.textContent = `${dashboard.studentProfile.course || 'Course pending'} · Section ${dashboard.studentProfile.section}`;
    });
    dashboard.document.querySelectorAll('[data-student-initials]').forEach((element) => {
      element.textContent = initials;
      element.hidden = Boolean(dashboard.studentProfile.photoDataUrl);
    });
    dashboard.document.querySelectorAll('[data-student-photo]').forEach((element) => {
      if (dashboard.studentProfile.photoDataUrl)
        element.src = dashboard.studentProfile.photoDataUrl;
      else element.removeAttribute('src');
      element.hidden = !dashboard.studentProfile.photoDataUrl;
    });
    dashboard.document.querySelectorAll('[data-student-first-name]').forEach((element) => {
      element.textContent = dashboard.studentProfile.firstName;
    });
    updateDashboardGreeting(dashboard.studentProfile.firstName || 'Student');
    const profileVisual = dashboard.studentProfile.photoDataUrl
      ? `<img src="${escapeHtml(dashboard.studentProfile.photoDataUrl)}" alt="${escapeHtml(fullName)} profile photo">`
      : escapeHtml(initials);
    const fineCount = dashboard.fines.length;
    const row = (label, value, className = '') =>
      `<div class="student-profile-row ${className}"><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`;
    const group = (title, rows, className = '') =>
      `<section class="student-profile-group ${className}" aria-label="${title}"><h4>${title}</h4><dl>${rows.join('')}</dl></section>`;
    container.innerHTML = `<article class="student-profile-card student-profile-compact">
      <header class="student-profile-header">
        <div class="student-profile-identity"><div class="profile-avatar">${profileVisual}</div><div class="student-profile-name"><span class="badge green student-profile-active">Active</span><h3>${escapeHtml(fullName)}</h3><p>Student ID <strong>${escapeHtml(dashboard.studentProfile.accountId)}</strong></p></div></div>
        <button class="primary-button" type="button" id="editStudentProfile">Edit profile</button>
      </header>
      <div class="student-profile-groups-grid">
        ${group('Academic information', [row('Course', dashboard.studentProfile.course || 'Not assigned'), row('Section', dashboard.studentProfile.section || 'Not assigned')])}
        ${group('Contact information', [row('Phone', dashboard.studentProfile.phone || 'Not provided', 'student-profile-phone'), row('Email', dashboard.studentProfile.email || 'Not provided', 'student-profile-email')])}
        ${group('Personal information', [row('Gender', GenderPolicy.label(dashboard.studentProfile.gender)), row('Birthday', formatBirthday(dashboard.studentProfile.birthday)), row('Age', ageLabel(dashboard.studentProfile.birthday)), row('Hometown', hometownLabel(dashboard.studentProfile), 'student-profile-hometown')], 'student-profile-personal')}
      </div>
      <footer class="student-profile-actions"><button class="outline-button" type="button" id="checkStudentFines"><span>Attendance fines${fineCount ? ` (${fineCount})` : ''}<small>View your fine details</small></span><span aria-hidden="true">→</span></button></footer>
    </article>`;
  }
  serviceRecordMarkup(fine) {
    const dashboard = this;
    const serviceStatus = fine.status === 'Completed' ? 'Completed' : 'Pending';
    const history = getFineHistory(fine)
      .slice()
      .reverse()
      .map((entry) => {
        const action =
          entry.action === 'Added'
            ? `Additional service: ${formatServiceMinutes(entry.addedMinutes)}`
            : entry.action === 'Updated'
              ? 'Service requirement updated'
              : `Assigned: ${formatServiceMinutes(entry.newMinutes || fine.serviceMinutes)}`;
        return `<li><strong>${escapeHtml(action)}</strong><span>${escapeHtml(formatFineTimestamp(entry.recordedAt))}</span>${entry.reason ? `<small>Reason: ${escapeHtml(entry.reason)}</small>` : ''}</li>`;
      })
      .join('');
    return `<article class="community-service-record"><div class="community-service-record-top"><strong>${escapeHtml(fine.eventName || 'Attendance absence')}</strong><span class="badge ${serviceStatus === 'Completed' ? 'green' : 'orange'}">${escapeHtml(serviceStatus)}</span></div><div class="fine-detail-grid"><div><span>Service required</span><strong>${escapeHtml(formatServiceMinutes(fine.serviceMinutes))}</strong></div><div><span>Assigned</span><strong>${escapeHtml(formatFineDate(fine.assignedAt))}</strong></div><div class="fine-detail-full"><span>Reason</span><strong>${escapeHtml(fine.reason || 'No reason provided.')}</strong></div></div>${history ? `<h4>Service history</h4><ol class="fine-history-list">${history}</ol>` : ''}</article>`;
  }
  openCommunityServiceModal(fineIds, trigger) {
    const dashboard = this;
    const selectedFines = fineIds
      .split(',')
      .map((id) => dashboard.fines.find((fine) => fine.id === id))
      .filter(Boolean);
    if (!selectedFines.length) return;
    const currentService = selectedFines.filter((fine) => fine.status !== 'Completed');
    const pastService = selectedFines.filter((fine) => fine.status === 'Completed');
    dashboard.communityServiceModalController.open({
      title: 'Attendance fine details',
      description: 'Review the attendance-fine records for this event.',
      markup: `<section class="community-service-section"><div class="community-service-section-heading"><h3>Current records</h3><p>Records that still need attention.</p></div>${currentService.length ? currentService.map(dashboard.serviceRecordMarkup).join('') : '<div class="community-service-empty">No current attendance-fine records for this event.</div>'}</section><section class="community-service-section"><div class="community-service-section-heading"><h3>Reviewed records</h3><p>Completed attendance-fine records and their notes.</p></div>${pastService.length ? pastService.map(dashboard.serviceRecordMarkup).join('') : '<div class="community-service-empty">No reviewed attendance-fine records for this event yet.</div>'}</section>`,
      trigger,
    });
  }
  openAllStudentFinesModal(trigger) {
    const dashboard = this;
    const currentRecords = dashboard.fines.filter((fine) => fine.status !== 'Completed');
    const reviewedRecords = dashboard.fines.filter((fine) => fine.status === 'Completed');
    dashboard.communityServiceModalController.open({
      title: 'Your attendance fines',
      description: 'Review all attendance-fine records assigned to your profile.',
      markup: `<section class="community-service-section"><div class="community-service-section-heading"><h3>Current records</h3><p>Attendance-fine records that still need attention.</p></div>${currentRecords.length ? currentRecords.map(dashboard.serviceRecordMarkup).join('') : '<div class="community-service-empty">No current attendance fines recorded.</div>'}</section><section class="community-service-section"><div class="community-service-section-heading"><h3>Reviewed records</h3><p>Attendance-fine records marked as completed.</p></div>${reviewedRecords.length ? reviewedRecords.map(dashboard.serviceRecordMarkup).join('') : '<div class="community-service-empty">No reviewed attendance fines recorded.</div>'}</section>`,
      trigger,
    });
  }
  closeCommunityServiceModal() {
    const dashboard = this;
    dashboard.communityServiceModalController.close();
  }
  closeGeofenceError() {
    const dashboard = this;
    dashboard.geofenceErrorModal.hidden = true;
  }
  showGeofenceError(title, message) {
    const dashboard = this;
    dashboard.document.querySelector('#geofenceErrorTitle').textContent = title;
    dashboard.document.querySelector('#geofenceErrorMessage').textContent = message;
    dashboard.geofenceErrorModal.hidden = false;
  }
  lockFaceRegistration() {
    this.faceAlreadyRegistered = true;
    this.cameraPlaceholder.hidden = false;
    this.faceGuidancePanel.hidden = false;
    this.setFaceGuidance(
      'complete',
      '✓',
      'Photo registered',
      'Your registration photo is saved. Ask an administrator to reset it if you need a replacement.'
    );
    this.startCameraButton.disabled = true;
    this.startCameraButton.textContent = 'Photo registered';
  }
  unlockFaceRegistration() {
    this.faceAlreadyRegistered = false;
    this.cameraPlaceholder.hidden = false;
    this.faceGuidancePanel.hidden = true;
    this.startCameraButton.disabled = false;
    this.startCameraButton.textContent = 'Start camera';
    this.faceCameraBox.dataset.guidance = 'idle';
  }
  setFaceGuidance(state, step, title, message) {
    const dashboard = this;
    dashboard.faceCameraBox.dataset.guidance = state;
    dashboard.faceGuidanceStep.textContent = step;
    dashboard.faceGuidanceTitle.textContent = title;
    dashboard.faceGuidanceMessage.textContent = message;
  }
  handleInitializePresenceFocus() {
    const dashboard = this;
    return dashboard.updatePresence('online');
  }
  handleInitializePresencePagehide() {
    const dashboard = this;
    if (!sessionState.studentLoggedOut) dashboard.updatePresence('offline', true);
  }
  handleStudentProfileContentClick(event) {
    const dashboard = this;
    if (!event.target.closest('#editStudentProfile') || !dashboard.studentProfile) return;
    dashboard.document.querySelector('#profileAccountId').value =
      dashboard.studentProfile.accountId || '';
    dashboard.document.querySelector('#profileFirstName').value =
      dashboard.studentProfile.firstName || '';
    dashboard.document.querySelector('#profileMiddleName').value =
      dashboard.studentProfile.middleName || '';
    dashboard.document.querySelector('#profileLastName').value =
      dashboard.studentProfile.lastName || '';
    dashboard.document.querySelector('#profileBirthday').value =
      dashboard.studentProfile.birthday || '';
    dashboard.document.querySelector('#profileGender').value = GenderPolicy.normalize(
      dashboard.studentProfile.gender
    );
    fillHometownForm(dashboard.document, 'profile', dashboard.studentProfile);
    dashboard.document.querySelector('#profileCourse').value = CoursePolicy.normalize(
      dashboard.studentProfile.course
    );
    dashboard.document.querySelector('#profileSection').value =
      dashboard.studentProfile.section || '1A';
    dashboard.document.querySelector('#profileEmail').value = dashboard.studentProfile.email || '';
    dashboard.document.querySelector('#profilePhone').value = dashboard.studentProfile.phone || '';
    dashboard.document.querySelector('#profilePhoto').value = '';
    dashboard.pendingProfilePhoto = dashboard.studentProfile.photoDataUrl || '';
    dashboard.updatePhotoPreview(dashboard.pendingProfilePhoto);
    dashboard.studentProfileBaseline = profileFormState(
      dashboard.document,
      'student',
      dashboard.pendingProfilePhoto
    );
    dashboard.studentProfileModal.hidden = false;
    dashboard.document.querySelector('#profileFirstName').focus();
  }
  async handleStudentProfileFormSubmit(event) {
    return withButtonProgress(
      () => event.target?.querySelector?.('[type="submit"]'),
      async () => {
        const dashboard = this;
        event.preventDefault();
        const newAccountId = dashboard.document.querySelector('#profileAccountId').value.trim();
        if (!/^[A-Za-z0-9._-]+$/.test(newAccountId)) {
          showDashboardToast(
            'Invalid Student ID',
            'Use only letters, numbers, periods, underscores, or dashes.'
          );
          return;
        }
        const oldAccountId = dashboard.studentProfile.accountId;
        if (newAccountId !== oldAccountId) {
          showDashboardToast(
            'Contact an administrator',
            'A Super Admin or Head Admin must correct your login Student ID.'
          );
          return;
        }
        if (dashboard.profileSaveBusy) return;
        const formState = profileFormState(
          dashboard.document,
          'student',
          dashboard.pendingProfilePhoto
        );
        if (sameProfileForm(dashboard.studentProfileBaseline, formState)) {
          showDashboardToast('No changes to save', 'Your profile is already up to date.');
          return;
        }
        dashboard.profileSaveBusy = true;
        try {
          const updateData = {
            ...hometownForm(dashboard.document, 'profile'),
            firstName: dashboard.document.querySelector('#profileFirstName').value.trim(),
            middleName: dashboard.document.querySelector('#profileMiddleName').value.trim(),
            lastName: dashboard.document.querySelector('#profileLastName').value.trim(),
            birthday: dashboard.document.querySelector('#profileBirthday').value,
            gender: GenderPolicy.normalize(
              dashboard.document.querySelector('#profileGender').value
            ),
            course: CoursePolicy.normalize(
              dashboard.document.querySelector('#profileCourse').value
            ),
            section: dashboard.document.querySelector('#profileSection').value,
            email: dashboard.document.querySelector('#profileEmail').value.trim(),
            phone: dashboard.document.querySelector('#profilePhone').value.trim(),
            photoDataUrl: dashboard.pendingProfilePhoto,
            updatedAt: serverTimestamp(),
          };
          await setDoc(doc(db, 'students', currentUser.uid), updateData, { merge: true });
          if (D1_DIRECTORY_ENABLED) {
            void new StudentDirectoryClient()
              .sync(auth.currentUser, currentUser.uid)
              .catch(() => {});
          }
          dashboard.closeStudentProfileModal();
          dashboard.studentProfileBaseline = formState;
          showDashboardToast('Profile updated', 'Your changes are now live.');
        } catch (error) {
          showDashboardToast(
            'Unable to update profile',
            error.code === 'permission-denied'
              ? 'Publish the latest database rules first.'
              : error.message
          );
        } finally {
          dashboard.profileSaveBusy = false;
        }
      }
    );
  }
  async handleProfilePhotoChange(event) {
    const dashboard = this;
    const [file] = event.target.files;
    if (!file) return;
    try {
      dashboard.pendingProfilePhoto = await dashboard.prepareProfilePhoto(file);
      dashboard.updatePhotoPreview(dashboard.pendingProfilePhoto);
    } catch (error) {
      event.target.value = '';
      showDashboardToast('Unable to use photo', error.message);
    }
  }
  handleRemoveProfilePhotoClick() {
    const dashboard = this;
    dashboard.pendingProfilePhoto = '';
    dashboard.document.querySelector('#profilePhoto').value = '';
    dashboard.updatePhotoPreview();
  }
  handleProfileFirstNameInput() {
    const dashboard = this;
    if (!dashboard.pendingProfilePhoto) dashboard.updatePhotoPreview();
  }
  handleProfileLastNameInput() {
    const dashboard = this;
    if (!dashboard.pendingProfilePhoto) dashboard.updatePhotoPreview();
  }
  handleStudentProfileModalClick(event) {
    const dashboard = this;
    if (event.target === dashboard.studentProfileModal) dashboard.closeStudentProfileModal();
  }
  handleWireProfileActionsKeydown(event) {
    const dashboard = this;
    if (event.key === 'Escape' && !dashboard.studentProfileModal.hidden)
      dashboard.closeStudentProfileModal();
  }
  async restorePasswordSession(
    email,
    password,
    { rebind = (user) => DeviceSessionController.rebind(user) } = {}
  ) {
    const expectedUid = auth.currentUser?.uid;
    if (!expectedUid || !email)
      throw new Error('Sign in again using your new password to finish setup.');
    const credential = await signInAfterPasswordReset(auth, email, password);
    if (credential.user?.uid !== expectedUid)
      throw new Error('Your account changed. Sign in again to finish setup.');
    // A password update can replace the token used by Firestore. Re-establish
    // the same installation's signed device authority before any profile write.
    const user = await rebind(credential.user);
    if (user?.uid !== expectedUid)
      throw new Error('Your device session could not be restored. Sign in again.');
    return user;
  }
  async handleRequiredPasswordChangeFormSubmit(event) {
    return withButtonProgress(
      () => this.completeRequiredPasswordChange,
      async () => {
        const dashboard = this;
        event.preventDefault();
        if (dashboard.requiredPasswordChangeBusy || dashboard.passwordRecovery?.active) return;
        const newPassword = dashboard.document.querySelector('#requiredNewPassword').value;
        const confirmPassword = dashboard.document.querySelector('#requiredConfirmPassword').value;
        const passwordError = StudentPasswordPolicy.newPasswordError(
          newPassword,
          dashboard.studentProfile || currentUserProfile
        );
        if (passwordError) {
          showDashboardToast('Invalid password', passwordError);
          dashboard.document.querySelector('#requiredNewPassword').focus();
          return;
        }
        if (newPassword !== confirmPassword) {
          showDashboardToast(
            'Passwords do not match',
            'Enter the same new password in both fields.'
          );
          dashboard.document.querySelector('#requiredConfirmPassword').focus();
          return;
        }
        dashboard.requiredPasswordChangeBusy = true;
        dashboard.completeRequiredPasswordChange.disabled = true;
        dashboard.document.querySelector('#requiredPasswordSignOut').disabled = true;
        dashboard.completeRequiredPasswordChange.textContent = 'Saving password…';
        const finishSync = DeviceSessionController.pausePasswordSync(
          dashboard.subscriptions,
          dashboard.window
        );
        const expectedUid = auth.currentUser?.uid,
          email = auth.currentUser?.email;
        let signInAfter = 0;
        const recover = (saved, error) => {
          dashboard.passwordRecovery ||= new PasswordRecoveryController({
            document: dashboard.document,
            window: dashboard.window,
            notify: showDashboardToast,
          });
          dashboard.scope?.addCleanup?.(() => dashboard.passwordRecovery?.dispose());
          dashboard.passwordRecovery.enter({
            saved,
            error,
            retry: async () => {
              if (auth.currentUser && auth.currentUser.uid !== expectedUid)
                throw Error('Your account changed. Return to login to continue.');
              await new Promise((resolve) =>
                dashboard.window.setTimeout(
                  resolve,
                  Math.max(0, signInAfter * 1000 + 200 - Date.now())
                )
              );
              if (!dashboard.passwordRecovery?.active) return;
              const credential = await signInAfterPasswordReset(auth, email, newPassword);
              if (credential.user?.uid !== expectedUid)
                throw Error('Your account changed. Return to login to continue.');
              if (!dashboard.passwordRecovery?.active) return;
              if (dashboard.document.body.hasAttribute?.('data-device-session-enabled'))
                await DeviceSessionController.rebind(credential.user);
              if (!dashboard.passwordRecovery?.active) return;
              dashboard.window.location.reload();
            },
          });
        };
        let passwordUpdated = false;
        try {
          if (dashboard.studentProfile.passwordResetRequired === true) {
            const email = auth.currentUser.email;
            dashboard.passwordResetApi ||= new PasswordResetApi();
            const result = await dashboard.passwordResetApi.complete(auth.currentUser, newPassword);
            signInAfter = result.signInAfter || 0;
            passwordUpdated = true;
            await new Promise((resolve) =>
              dashboard.window.setTimeout(
                resolve,
                Math.max(0, result.signInAfter * 1000 + 200 - Date.now())
              )
            );
            await signInAfterPasswordReset(auth, email, newPassword);
            if (dashboard.document.body.hasAttribute?.('data-device-session-enabled'))
              await DeviceSessionController.rebind(auth.currentUser);
            dashboard.window.location.reload();
            return;
          } else {
            const user = auth.currentUser || currentUser;
            const email = user.email;
            dashboard.passwordResetApi ||= new PasswordResetApi();
            const result = await dashboard.passwordResetApi.completeFirstLogin(user, newPassword);
            signInAfter = result.signInAfter || 0;
            passwordUpdated = true;
            await new Promise((resolve) =>
              dashboard.window.setTimeout(
                resolve,
                Math.max(0, result.signInAfter * 1000 + 200 - Date.now())
              )
            );
            if (dashboard.document.body.hasAttribute?.('data-device-session-enabled')) {
              await dashboard.restorePasswordSession(email, newPassword);
            } else await signInAfterPasswordReset(auth, email, newPassword);
            dashboard.window.location.reload();
            return;
          }
        } catch (error) {
          if (
            passwordUpdated ||
            !Number.isFinite(error.status) ||
            error.status >= 500 ||
            error.status === 408
          ) {
            recover(passwordUpdated, error);
            return;
          }
          if (!passwordUpdated) {
            // A failed request can be ambiguous after a password update. Resume
            // only if the backend confirms this device session still has authority.
            try {
              const status = await dashboard.passwordResetApi.call(
                '/v1/session/status',
                auth.currentUser,
                {}
              );
              finishSync(status.current === true);
            } catch {}
          }
          const message = passwordUpdated
            ? 'Password changed. Sign in with the new password to continue.'
            : error.code === 'auth/requires-recent-login'
              ? 'Please sign out and sign in again, then create your new password immediately.'
              : error.code === 'auth/weak-password'
                ? 'Use a stronger password with at least 8 characters.'
                : error.message || 'Your password could not be changed.';
          showDashboardToast('Unable to finish password change', message);
        } finally {
          dashboard.requiredPasswordChangeBusy = false;
          dashboard.document.querySelector('#requiredPasswordSignOut').disabled = false;
          dashboard.completeRequiredPasswordChange.disabled =
            dashboard.passwordRecovery?.active === true;
          dashboard.completeRequiredPasswordChange.textContent = dashboard.passwordRecovery?.saved
            ? 'Password saved'
            : 'Save new password';
        }
      }
    );
  }
  handleStudentFineListClick(event) {
    const dashboard = this;
    const button = event.target.closest('[data-open-community-service]');
    if (button) dashboard.openCommunityServiceModal(button.dataset.openCommunityService, button);
  }
  handleStudentProfileContentClick2(event) {
    const dashboard = this;
    const button = event.target.closest('#checkStudentFines');
    if (button) dashboard.openAllStudentFinesModal(button);
  }
  handleAbsenceSummaryCardClick() {
    const dashboard = this;
    const hasPendingFine = dashboard.fines.some((fine) => fine.status !== 'Completed');
    openView(hasPendingFine ? 'fines' : 'history');
  }
  handleWireFineActionsKeydown(event) {
    const dashboard = this;
    if (event.key === 'Escape' && !dashboard.communityServiceModal.hidden)
      dashboard.closeCommunityServiceModal();
  }
  handleGeofenceErrorModalClick(event) {
    const dashboard = this;
    if (event.target === dashboard.geofenceErrorModal) dashboard.closeGeofenceError();
  }
  async handleStudentEventHistoryClick(clickEvent) {
    return withButtonProgress(
      () => clickEvent.target?.closest?.('button'),
      async () => {
        const dashboard = this;
        const button = clickEvent.target.closest('[data-dismiss-history]');
        if (
          !button ||
          dashboard.historyRemovalBusy ||
          !dashboard.scope.initialized ||
          dashboard.view !== 'history'
        )
          return;
        const eventId = button.dataset.dismissHistory;
        const event = dashboard.events.find((item) => item.id === eventId);
        if (!event || !isEventFinished(event) || dashboard.dismissedIds.has(eventId)) return;
        const uid = currentUser?.uid;
        if (!uid) return;
        const originalLabel = button.textContent;
        dashboard.historyRemovalBusy = true;
        button.disabled = true;
        try {
          const confirmed = await dashboard.historyRemovalConfirmation.open(false, {
            title: 'Remove from your history?',
            message: `Hide “${event.name || 'this event'}” from your event history? Your attendance records and the school event will NOT be deleted. Wait five seconds, then confirm to continue.`,
            label: 'Remove from history',
            countdown: 5,
          });
          if (
            !confirmed ||
            !dashboard.scope.initialized ||
            dashboard.view !== 'history' ||
            currentUser?.uid !== uid
          )
            return;
          const latestEvent = dashboard.events.find((item) => item.id === eventId);
          if (!latestEvent || !isEventFinished(latestEvent) || dashboard.dismissedIds.has(eventId))
            return;
          button.textContent = 'Removing…';
          await setDoc(doc(db, 'dismissedHistory', `${uid}_${eventId}`), {
            studentUid: uid,
            eventId,
            dismissedAt: serverTimestamp(),
          });
          if (!dashboard.scope.initialized) return;
          dashboard.dismissedIds.add(eventId);
          dashboard.scheduleEventRender();
          showDashboardToast(
            'History entry removed',
            'Hidden from your history. Your attendance record is unchanged.'
          );
        } catch (error) {
          if (dashboard.scope.initialized)
            showDashboardToast(
              'Unable to remove history entry',
              'The removal could not be confirmed. Check your connection and refresh before retrying.'
            );
        } finally {
          dashboard.historyRemovalBusy = false;
          button.disabled = false;
          button.textContent = originalLabel;
        }
      }
    );
  }
  async handleStudentAttendanceListClick(clickEvent) {
    const dashboard = this;
    const button = clickEvent.target.closest('[data-check-out-attendance]');
    if (!button) return;
    const record = dashboard.attendance.find(
      (item) => item.id === button.dataset.checkOutAttendance
    );
    const event = dashboard.events.find((item) => item.id === record?.eventId);
    await dashboard.attendanceController.checkOutAttendance(record, event, button);
  }
}
