import { CorrectionRequestReader } from './CorrectionRequestReader.js';
import { renderAdminNavigationBadge } from '../dashboard/AdminNavigationBadges.js';
import {
  collection,
  doc,
  query,
  where,
  onSnapshot,
  getDocFromServer,
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js';
import { CorrectionRequestService, CORRECTION_KINDS } from './CorrectionRequestService.js';
import { AttendanceViews } from './AttendanceViews.js';
import { EventAudiencePolicy } from '../events/EventAudiencePolicy.js';
import { ButtonLoadingController } from '../ui/ButtonLoadingController.js';
import { CorrectionRequestFilters } from './CorrectionRequestFilters.js';

export class CorrectionRequestsController {
  constructor({
    root,
    badge,
    db,
    user,
    role = 'student',
    getEvents,
    getStudent,
    getStudents = () => [],
    onApprove,
    escapeHtml,
    notify,
    window = root?.ownerDocument?.defaultView,
    getView = () => 'correction-requests',
    getUser = () => user,
    requestRepository,
    getCachedDetail = () => null,
    onStudentSummary = () => {},
  }) {
    Object.assign(this, {
      getCachedDetail,
      onStudentSummary,
      getUser,
      requestRepository,
      window,
      getView,
      root,
      badge,
      db,
      user,
      role,
      getEvents,
      getStudent,
      getStudents,
      onApprove,
      escapeHtml,
      notify,
    });
    this.admin = role !== 'student';
    this.requests = [];
    this.declineDrafts = new Map();
    this.openDeclines = new Set();
    this.service = new CorrectionRequestService({ db, user, role });
    this.loading = new ButtonLoadingController({ document: root?.ownerDocument });
  }
  initialize() {
    if (this.initialized || !this.root) return;
    this.initialized = true;
    const e = this.escapeHtml;
    this.root.innerHTML = `${this.admin ? '<p class="admin-suite-notice">Requests do not change attendance until an admin saves a verified correction. Existing fines are reviewed separately.</p>' : ''}${
      this.admin
        ? `<form data-request-id-form class="correction-request-id-search"><label class="field">Search all requests by Student ID<input type="search" name="studentId" data-request-id placeholder="Enter complete Student ID" maxlength="100"></label><button class="primary-button" type="submit" data-request-id-submit>Search Student ID</button></form><details class="admin-suite-filter-group"><summary>Filter loaded requests</summary><div class="correction-request-filters"><label class="field request-search-field">Search loaded requests<input type="search" data-request-search placeholder="Name, ID or email in loaded results"></label><label class="field">Section in loaded requests<select data-request-section><option value="">All sections</option></select></label><label class="field">Status<select data-request-filter><option value="pending">Pending</option><option value="all">All requests</option><option value="approved">Approved</option><option value="declined">Declined</option></select></label><button class="outline-button" type="button" data-clear-request-filters>Clear</button></div></details>`
        : this.studentWorkspace(e)
    }${this.admin ? '<p data-request-sync role="status">Loading requests…</p><div data-request-list></div><div class="correction-request-pages"><p data-request-loaded></p><button class="outline-button" type="button" data-request-refresh>Refresh</button><button class="primary-button" type="button" data-request-more hidden>Load more</button></div>' : ''}`;
    this.onSubmit = (event) => {
      event.preventDefault();
      void this.submit(event);
    };
    this.onClick = (event) => {
      void this.click(event);
    };
    this.onFilter = () => {
      if (this.admin)
        void this.reader.search(
          this.reader.studentId,
          this.root.querySelector('[data-request-filter]').value
        );
      else this.render();
    };
    this.onInput = (event) => {
      const decline = event.target.closest?.('[data-decline-request]');
      if (decline && this.admin) {
        this.declineDrafts.set(decline.dataset.declineRequest, decline.elements.reason.value);
        this.updateDeclineForm(decline);
      }
      if (event.target.matches?.('[data-request-search]')) this.render();
      if (!this.admin && event.target.matches?.('[name="reason"]')) this.updateStudentContext();
    };
    this.onChange = (event) => {
      if (event.target.matches?.('[data-request-section]')) this.render();
      if (!this.admin && event.target.matches?.('[data-request-event]')) {
        this.pendingStudentSession = null;
        this.updateStudentContext();
      }
    };
    this.root.addEventListener('submit', this.onSubmit);
    this.root.addEventListener('click', this.onClick);
    this.root.addEventListener('input', this.onInput);
    this.root.addEventListener('change', this.onChange);
    this.root.querySelector('[data-request-filter]')?.addEventListener('change', this.onFilter);
    if (this.admin) {
      this.reader = new CorrectionRequestReader({
        controller: this,
        repository: this.requestRepository,
      });
      this.reader.initialize();
    } else {
      this.onStudentView = () => {
        const active =
          this.getView() === 'attendances' && !this.root.hidden && !this.root.ownerDocument?.hidden;
        if (active && !this.unsubscribe) this.subscribe();
        else if (!active && this.unsubscribe) {
          this.subscriptionGeneration = (this.subscriptionGeneration || 0) + 1;
          this.unsubscribe();
          this.unsubscribe = null;
          this.available = false;
        }
      };
      this.window?.addEventListener('presence:viewchange', this.onStudentView);
      this.root.ownerDocument?.addEventListener('visibilitychange', this.onStudentView);
      this.onStudentView();
    }
    this.refreshEvents();
  }
  studentWorkspace(e) {
    return `<section data-request-history-panel><button class="link-button student-request-back" type="button" data-request-summary>← Attendance summary</button><div class="student-request-page-heading"><div><h3>Correction requests</h3><p>Track your requests and admin decisions.</p></div><button class="primary-button" type="button" data-request-new>＋ New request</button></div><p data-request-sync role="status" aria-live="polite">Loading requests…</p><div data-request-list></div><p class="student-request-note">A request decision does not itself confirm that attendance was changed. Existing fines are reviewed separately.</p></section>
      <section data-request-form-panel hidden><button class="link-button student-request-back" type="button" data-request-cancel>← Correction requests</button><div class="student-request-page-heading"><div><h3>Request a correction</h3><p>Tell the administrator what needs checking.</p></div></div><p class="student-request-notice">Attendance changes only after an admin saves a verified correction.</p><form data-request-form class="correction-request-form"><label class="field full">Event and session<select name="eventId" required data-request-event></select></label><p class="student-request-selection full" data-request-selected-event>Choose a closed session assigned to you.</p><label class="field full">Problem<select name="kind">${Object.entries(
        CORRECTION_KINDS
      )
        .map(([value, label]) => `<option value="${value}">${e(label)}</option>`)
        .join(
          ''
        )}</select></label><label class="field full">Reason<textarea name="reason" minlength="5" maxlength="1000" required placeholder="Explain what happened and what the administrator should check." aria-describedby="studentRequestReasonHelp"></textarea></label><div class="student-request-reason-meta full"><span id="studentRequestReasonHelp">Include the approximate time, if known. 5–1000 characters.</span><span data-request-reason-count>0 / 1000</span></div><details class="student-request-rules full"><summary>Request rules</summary><p>Choose a closed session assigned to you. One request is kept per session, including its final decision. Contact an admin if further review is needed. Existing fines are reviewed separately.</p></details><div class="student-request-form-actions full"><button class="outline-button" type="button" data-request-cancel>Cancel</button><button class="primary-button" type="submit">Submit request</button></div></form></section>`;
  }
  showStudentScreen(name) {
    if (this.admin) return;
    const form = this.root?.querySelector?.('[data-request-form-panel]');
    const history = this.root?.querySelector?.('[data-request-history-panel]');
    if (form) form.hidden = name !== 'form';
    if (history) history.hidden = name === 'form';
  }
  openStudentForm(eventId, kind) {
    if (!this.initialized || this.admin || this.busy) return;
    this.showStudentScreen('form');
    this.pendingStudentSession = eventId ? { eventId, kind } : null;
    this.completeStudentPrefill();
    this.updateStudentContext();
  }
  completeStudentPrefill() {
    if (!this.available || !this.pendingStudentSession || this.busy) return;
    const { eventId, kind } = this.pendingStudentSession;
    this.pendingStudentSession = null;
    this.focusSession(eventId, kind);
  }
  updateStudentContext() {
    if (this.admin) return;
    const select = this.root?.querySelector?.('[data-request-event]');
    const selected = this.root?.querySelector?.('[data-request-selected-event]');
    const event = this.getEvents?.().find((item) => item.id === select?.value);
    if (selected)
      selected.textContent = event
        ? `${AttendanceViews.title(event)} · ${AttendanceViews.label(event)} · ${event.date} · Closed session`
        : 'Choose a closed session assigned to you.';
    const count = this.root?.querySelector?.('[data-request-reason-count]');
    if (count)
      count.textContent = `${this.root.querySelector('[name="reason"]')?.value?.length || 0} / 1000`;
  }
  subscribe() {
    if (this.admin) {
      void this.reader?.load(true);
      return;
    }
    const generation = (this.subscriptionGeneration = (this.subscriptionGeneration || 0) + 1);
    this.unsubscribe?.();
    const reference = query(
      collection(this.db, 'attendanceCorrectionRequests'),
      where('studentUid', '==', this.user.uid)
    );
    this.unsubscribe = onSnapshot(
      reference,
      { includeMetadataChanges: true },
      (snapshot) => {
        if (
          !this.initialized ||
          generation !== this.subscriptionGeneration ||
          snapshot.metadata?.hasPendingWrites
        )
          return;
        this.available = true;
        this.requests = snapshot.docs
          .map((item) => ({ ...item.data(), id: item.id }))
          .sort((a, b) => (b.submittedAt?.seconds || 0) - (a.submittedAt?.seconds || 0));
        this.root.querySelector('[data-request-sync]').textContent = snapshot.metadata?.fromCache
          ? 'Cached requests — reconnect to verify the latest decisions.'
          : 'Requests synced.';
        this.render();
        this.completeStudentPrefill();
      },
      () => {
        if (!this.initialized || generation !== this.subscriptionGeneration) return;
        this.available = false;
        this.pendingStudentSession = null;
        this.root.querySelector('[data-request-sync]').textContent =
          'Requests unavailable. Publish the latest Firestore rules and reload, or check your connection.';
        this.root.querySelector('[data-request-list]').textContent = 'Could not verify requests.';
        this.updateBadge(0);
      }
    );
    this.refreshEvents();
  }
  refreshEvents() {
    if (!this.initialized || this.admin) return;
    const select = this.root.querySelector('[data-request-event]'),
      previous = select.value,
      e = this.escapeHtml;
    const events = this.events().filter(
      (event) =>
        Date.now() > AttendanceViews.time(event, 'checkOutClosesAt') &&
        EventAudiencePolicy.canAttend(this.getStudent(), event) &&
        !this.requests.some((item) => item.eventId === event.id)
    );
    select.innerHTML =
      '<option value="">Choose an event/session…</option>' +
      events
        .map(
          (event) =>
            `<option value="${e(event.id)}">${e(`${AttendanceViews.title(event)} — ${AttendanceViews.label(event)} · ${event.date}`)}</option>`
        )
        .join('');
    if (events.some((event) => event.id === previous)) select.value = previous;
    this.updateStudentContext();
  }
  updateBadge(count) {
    if (this.admin)
      renderAdminNavigationBadge(this.root?.ownerDocument, 'correction-requests', count);
    if (!this.badge) return;
    this.badge.hidden = count === 0;
    this.badge.textContent = count > 99 ? '99+' : String(count);
    this.badge
      .closest('button')
      ?.setAttribute('aria-label', `Correction Requests${count ? `, ${count} pending` : ''}`);
  }
  focusSession(eventId, kind) {
    if (!this.initialized || this.admin || !this.available || this.busy) {
      this.notify('Requests unavailable', 'Wait for correction requests to sync, then try again.');
      return false;
    }
    if (this.requests.some((item) => item.eventId === eventId)) {
      this.showStudentScreen('history');
      this.root.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      this.notify(
        'Request already submitted',
        'View the saved request and its decision below. Contact an admin for further review.'
      );
      return false;
    }
    this.refreshEvents();
    const select = this.root.querySelector('[data-request-event]');
    if (![...select.options].some((option) => option.value === eventId)) {
      this.notify(
        'Session unavailable',
        'This closed session is not available for a correction request.'
      );
      return false;
    }
    this.showStudentScreen('form');
    select.value = eventId;
    if (CORRECTION_KINDS[kind]) this.root.querySelector('[name="kind"]').value = kind;
    this.root.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    this.updateStudentContext();
    this.root.querySelector('[name="reason"]').focus();
    return true;
  }
  students() {
    return this.admin && this.reader?.supportsMetadata
      ? this.reader.detailValues('students')
      : this.getStudents();
  }
  events() {
    return this.admin && this.reader?.supportsMetadata
      ? this.reader.detailValues('events')
      : this.getEvents();
  }
  render() {
    if (!this.initialized || !this.available) return;
    if (this.busy) {
      this.renderPending = true;
      return;
    }
    this.refreshFilters();
    for (const form of this.root.querySelectorAll?.('[data-decline-request]') || [])
      this.declineDrafts.set(form.dataset.declineRequest, form.elements.reason.value);
    const e = this.escapeHtml,
      filters = {
        status: this.root.querySelector('[data-request-filter]')?.value || 'all',
        search: this.root.querySelector('[data-request-search]')?.value || '',
        section: this.root.querySelector('[data-request-section]')?.value || '',
      };
    if (!this.admin)
      this.updateBadge(this.requests.filter((item) => item.status === 'pending').length);
    this.root.querySelector('[data-request-list]').innerHTML =
      this.requests
        .filter((item) =>
          CorrectionRequestFilters.matches(
            item,
            this.students().find((student) => student.uid === item.studentUid),
            filters
          )
        )
        .map((item) => {
          const event = this.events().find((event) => event.id === item.eventId);
          const student = this.students().find((student) => student.uid === item.studentUid);
          const time = (value) =>
            value?.toDate?.()?.toLocaleString('en-PH', {
              timeZone: 'Asia/Manila',
              month: 'short',
              day: 'numeric',
              year: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            }) || 'Time unavailable';
          const person = student
            ? [student.firstName, student.middleName, student.lastName].filter(Boolean).join(' ')
            : item.studentUid;
          const year = CorrectionRequestFilters.year(student?.section);
          if (!this.admin) return this.studentCard(item, event);
          const decision =
            item.status !== 'pending'
              ? `<div class="correction-request-decision"><strong>Decision</strong><p class="correction-request-reason">${e(item.decisionReason)}</p><small>Reviewed by ${e(item.reviewedByName || 'Administrator')} · ${e(time(item.reviewedAt))}</small></div>`
              : this.admin
                ? `<aside class="correction-request-review"><div class="correction-review-actions"><button class="primary-button" type="button" data-review-request="${e(item.id)}">Review and correct</button><button class="correction-decline-toggle" type="button" data-toggle-decline="${e(item.id)}" aria-expanded="${this.openDeclines.has(item.id)}">Decline</button></div><section class="correction-decline-panel" ${this.openDeclines.has(item.id) ? '' : 'hidden'}><div class="correction-decline-heading"><strong>Decline this request</strong><p>Explain the decision clearly to the student.</p></div><form data-decline-request="${e(item.id)}" class="correction-decline-form"><label class="field">Reason <span class="correction-decline-required">Required</span><textarea name="reason" minlength="5" maxlength="1000" rows="3" placeholder="Explain why this request cannot be approved…" required></textarea></label><div class="correction-decline-help"><span>5–1,000 characters</span><span data-decline-count>0 / 1,000</span></div><p class="correction-decline-note">This reason appears with the student’s request. Attendance stays unchanged.</p><div class="correction-decline-actions"><button class="outline-button" type="button" data-cancel-decline="${e(item.id)}">Cancel</button><button class="correction-decline-confirm" type="submit" disabled>Confirm decline</button></div></form></section></aside>`
                : '<p class="correction-request-waiting">Awaiting admin review. Your saved attendance is unchanged.</p>';
          return `<article class="community-service-record correction-request-card"><div class="community-service-record-top"><strong>${e(event ? `${AttendanceViews.title(event)} — ${AttendanceViews.label(event)} · ${event.date}` : `Event ${item.eventId}`)}</strong><span class="badge ${item.status === 'approved' ? 'green' : item.status === 'pending' ? 'blue' : 'orange'}">${e(item.status)}</span></div>${this.admin ? `<div class="correction-request-person"><strong>${e(person)}</strong><span>${e(student?.accountId || item.studentUid)} · ${e(student?.section ? `Section ${student.section}` : 'Section unavailable')}${year ? ` · Year ${e(year)}` : ''}</span></div>` : ''}<div class="correction-request-body${this.admin && item.status === 'pending' ? ' has-review' : ''}"><div class="correction-request-content"><strong>${e(CORRECTION_KINDS[item.kind] || item.kind)}</strong><p class="correction-request-reason">${e(item.reason)}</p><small>Submitted: ${e(time(item.submittedAt))}</small></div>${decision}</div></article>`;
        })
        .join('') ||
      (this.admin
        ? '<p>No matches in the loaded requests. Load more, adjust filters, or search by Student ID.</p>'
        : '<p>No matching correction requests.</p>');
    for (const form of this.root.querySelectorAll?.('[data-decline-request]') || []) {
      form.elements.reason.value = this.declineDrafts.get(form.dataset.declineRequest) || '';
      this.updateDeclineForm(form);
    }
    this.refreshEvents();
    this.reader?.draw();
  }
  updateDeclineForm(form) {
    const reason = form.elements.reason.value;
    const count = form.querySelector('[data-decline-count]');
    if (count) count.textContent = `${reason.length} / 1,000`;
    const button = form.querySelector('[type="submit"]');
    if (button) button.disabled = this.busy || reason.trim().length < 5 || reason.length > 1000;
  }
  studentCard(item, event) {
    const e = this.escapeHtml;
    const date = (value) =>
      value?.toDate?.()?.toLocaleString('en-PH', {
        timeZone: 'Asia/Manila',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }) || 'Time unavailable';
    const status =
      { approved: 'Approved', declined: 'Declined', pending: 'Pending review' }[item.status] ||
      item.status;
    const tone =
      item.status === 'approved' ? 'green' : item.status === 'declined' ? 'orange' : 'blue';
    const title = event ? AttendanceViews.title(event) : `Event ${item.eventId}`;
    const details = event
      ? `${AttendanceViews.label(event)} · ${event.date}`
      : 'Event details unavailable';
    return `<article class="community-service-record correction-request-card student-correction-card">
      <div class="student-correction-heading"><div><h4>${e(title)}</h4><p>${e(details)}</p></div><span class="badge ${tone}">${e(status)}</span></div>
      <div class="student-correction-sections">
        <section class="student-correction-section"><h5>Your request</h5><span class="student-correction-kind">${e(CORRECTION_KINDS[item.kind] || item.kind)}</span><p class="correction-request-reason">${e(item.reason)}</p><small>Submitted · ${e(date(item.submittedAt))} (PH)</small></section>
        <details class="student-correction-section student-correction-outcome"><summary>View admin decision</summary>${
          item.status === 'pending'
            ? '<p class="correction-request-reason">Awaiting admin review.</p><small>Your attendance has not changed.</small>'
            : `<p class="correction-request-reason">${e(item.decisionReason || 'No decision note provided.')}</p><small>Reviewed by <strong>${e(item.reviewedByName || 'Administrator')}</strong><br>${e(date(item.reviewedAt))} (PH)</small>`
        }</details>
      </div></article>`;
  }
  refreshFilters() {
    if (!this.admin) return;
    const select = this.root.querySelector('[data-request-section]');
    if (!select) return;
    const sections = [
      ...new Set(
        this.students()
          .map((student) => student.section)
          .filter(Boolean)
      ),
    ].sort();
    if (select.value && !sections.includes(select.value)) sections.push(select.value);
    const signature = sections.join('|');
    if (signature === this.sectionSignature) return;
    this.sectionSignature = signature;
    const previous = select.value;
    select.innerHTML =
      '<option value="">All sections</option>' +
      sections
        .map(
          (section) =>
            `<option value="${this.escapeHtml(section)}">Section ${this.escapeHtml(section)}</option>`
        )
        .join('');
    select.value = previous;
  }
  async submit(event) {
    const form = event.target;
    if (this.admin && form.matches('[data-request-id-form]')) {
      await this.reader.search(
        form.elements.studentId.value,
        this.root.querySelector('[data-request-filter]').value
      );
      return;
    }
    const button = form.querySelector('[type="submit"]');
    if (this.busy || !button) return;
    this.busy = true;
    this.loading.start(
      'request-save',
      button,
      this.admin ? 'Saving decision…' : 'Submitting request…'
    );
    try {
      if (form.matches('[data-request-form]')) {
        await this.service.create({
          eventId: form.elements.eventId.value,
          kind: form.elements.kind.value,
          reason: form.elements.reason.value,
        });
        if (this.initialized) {
          form.reset();
          this.showStudentScreen('history');
          this.updateStudentContext();
        }
        this.notify(
          'Request submitted',
          'Your attendance is unchanged until an administrator saves a verified correction.'
        );
      } else if (form.dataset.declineRequest && this.admin) {
        await this.service.decline(form.dataset.declineRequest, form.elements.reason.value);
        this.notify(
          'Request declined',
          'The decision was saved. Attendance and fines are unchanged.'
        );
        this.declineDrafts.delete(form.dataset.declineRequest);
        await this.reader?.decisionSaved(
          form.dataset.declineRequest,
          'declined',
          form.elements.reason.value
        );
      }
    } catch (error) {
      this.notify('Request not saved', error.message);
    } finally {
      this.busy = false;
      this.loading.reset('request-save');
      if (this.renderPending && this.initialized) {
        this.renderPending = false;
        this.render();
      }
      this.reader?.draw();
    }
  }
  async click(event) {
    if (this.admin && !this.busy) {
      const toggle = event.target.closest('[data-toggle-decline], [data-cancel-decline]');
      if (toggle) {
        const id = toggle.dataset.toggleDecline || toggle.dataset.cancelDecline;
        if (!this.requests.some((item) => item.id === id && item.status === 'pending')) return;
        const open = !toggle.dataset.cancelDecline && !this.openDeclines.has(id);
        if (open) this.openDeclines.add(id);
        else this.openDeclines.delete(id);
        const review = toggle.closest('.correction-request-review');
        const panel = review.querySelector('.correction-decline-panel');
        panel.hidden = !open;
        review.querySelector('[data-toggle-decline]').setAttribute('aria-expanded', String(open));
        if (open) panel.querySelector('textarea').focus();
        return;
      }
    }
    if (!this.admin) {
      if (this.busy) return;
      if (event.target.closest('[data-request-summary]')) {
        this.pendingStudentSession = null;
        this.onStudentSummary();
        return;
      }
      if (event.target.closest('[data-request-new]')) {
        this.openStudentForm();
        return;
      }
      if (event.target.closest('[data-request-cancel]')) {
        this.pendingStudentSession = null;
        this.showStudentScreen('history');
        return;
      }
    }
    if (this.admin && this.busy) return;
    if (this.admin && event.target.closest('[data-request-more]')) {
      await this.reader.load();
      return;
    }
    if (this.admin && event.target.closest('[data-request-refresh]')) {
      await this.reader.search(this.reader.studentId, this.reader.status, true);
      return;
    }
    if (event.target.closest('[data-clear-request-filters]')) {
      for (const selector of [
        '[data-request-search]',
        '[data-request-section]',
        '[data-request-id]',
      ]) {
        const field = this.root.querySelector(selector);
        if (field) field.value = '';
      }
      const status = this.root.querySelector('[data-request-filter]');
      if (status) status.value = 'pending';
      if (this.admin) await this.reader.search('', 'pending');
      else this.render();
      return;
    }
    const button = event.target.closest('[data-review-request]');
    if (!button || !this.admin || this.busy) return;
    const item = this.requests.find((item) => item.id === button.dataset.reviewRequest);
    if (!item || item.status !== 'pending') return;
    const generation = this.reader?.generation;
    this.busy = true;
    this.loading.start('request-review', button, 'Loading attendance…');
    try {
      const details = await this.reader?.reviewDetails(item);
      if (this.reader && (generation !== this.reader.generation || !this.reader.active())) return;
      const snapshot = await getDocFromServer(
        doc(this.db, 'attendance', `${item.studentUid}_${item.eventId}`)
      );
      if (
        !this.initialized ||
        (this.reader && (generation !== this.reader.generation || !this.reader.active()))
      )
        return;
      this.onApprove(
        {
          ...(snapshot.exists() ? snapshot.data() : {}),
          studentUid: item.studentUid,
          eventId: item.eventId,
          correctionRequestId: item.id,
          correctionRequestReason: item.reason,
        },
        details
      );
    } catch (error) {
      this.notify('Review unavailable', error.message);
    } finally {
      this.busy = false;
      this.loading.reset('request-review');
      if (this.renderPending && this.initialized) {
        this.renderPending = false;
        this.render();
      }
    }
  }
  dispose() {
    this.window?.removeEventListener('presence:viewchange', this.onStudentView);
    this.root?.ownerDocument?.removeEventListener('visibilitychange', this.onStudentView);
    this.initialized = false;
    this.reader?.dispose();
    this.unsubscribe?.();
    this.updateBadge(0);
    this.loading.dispose();
    this.openDeclines.clear();
    this.root?.removeEventListener('submit', this.onSubmit);
    this.root?.removeEventListener('click', this.onClick);
    this.root?.removeEventListener('input', this.onInput);
    this.root?.removeEventListener('change', this.onChange);
    this.root?.querySelector('[data-request-filter]')?.removeEventListener('change', this.onFilter);
  }
}
