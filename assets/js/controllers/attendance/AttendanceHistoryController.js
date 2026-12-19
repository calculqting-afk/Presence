import { withButtonProgress } from '../ui/ButtonProgress.js';
import {
  collection,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  getDocsFromServer,
  onSnapshot,
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js';
import { AttendanceToolbarController } from './AttendanceToolbarController.js';
import { AttendanceSort } from './AttendanceSort.js';
import { CoursePolicy } from '../../core/students/CoursePolicy.js';
import { AttendanceViews } from './AttendanceViews.js';

export class AttendanceRepository {
  constructor(db, fetch = getDocsFromServer) {
    this.db = db;
    this.fetch = fetch;
  }
  reference({ from = '', to = '', event = '', eventIds, cursor = null, size = 100 }) {
    const constraints = [orderBy('eventDate', 'desc')];
    const ids = [...new Set(eventIds || (event && event !== 'all' ? [event] : []))];
    if (ids.length > 30) throw Error('Choose at most 30 event sessions.');
    if (ids.length)
      constraints.push(
        where('eventId', ids.length === 1 ? '==' : 'in', ids.length === 1 ? ids[0] : ids)
      );
    if (from) constraints.push(where('eventDate', '>=', from));
    if (to) constraints.push(where('eventDate', '<=', to));
    if (cursor) constraints.push(startAfter(cursor));
    constraints.push(limit(size));
    return query(collection(this.db, 'attendance'), ...constraints);
  }
  async page(options) {
    const snapshot = await this.fetch(this.reference(options));
    return {
      records: snapshot.docs.map((item) => ({ id: item.id, ...item.data() })),
      cursor: snapshot.docs.at(-1) || options.cursor,
      more: snapshot.docs.length === (options.size || 100),
    };
  }
  watch(options, receive, onError) {
    return onSnapshot(
      this.reference({ ...options, cursor: null }),
      { includeMetadataChanges: true },
      (snapshot) => {
        if (!snapshot.metadata.fromCache)
          receive(
            snapshot.docs.map((item) => ({ id: item.id, ...item.data() })),
            snapshot.docs.at(-1)
          );
      },
      onError
    );
  }
}

// Dates are server-filtered; other filters apply to the fetched window. Loading
// is explicit and bounded, including when searching sparse historical matches.
export class AttendanceHistoryController {
  constructor({
    repository,
    getStudents,
    getEvents,
    summary,
    render,
    notify,
    onStatus = () => {},
    pageSize = 20,
    requireEvent = false,
    prepareRecords = (records) => records,
  }) {
    Object.assign(this, {
      repository,
      getStudents,
      getEvents,
      summary,
      render,
      notify,
      onStatus,
      pageSize,
      requireEvent,
      prepareRecords,
    });
    this.records = [];
    this.generation = 0;
    this.page = 0;
    this.more = true;
  }
  initialize() {
    if (this.initialized) return;
    this.initialized = true;
    this.form = document.querySelector('#attendanceFilters');
    this.info = document.querySelector('#attendancePageInfo');
    this.previous = document.querySelector('#previousAttendancePage');
    this.next = document.querySelector('#nextAttendancePage');
    this.toolbar = new AttendanceToolbarController({
      form: this.form,
      prefix: 'attendance',
      onClear: () => {
        void this.reload();
      },
    });
    this.toolbar.initialize();
    this.onFilter = (event) => {
      event.preventDefault();
      void this.reload();
    };
    this.onPrevious = () => {
      this.page = Math.max(0, this.page - 1);
      this.draw();
    };
    // Searching and selecting from already-loaded history should feel instant.
    // Date windows are server-backed, so only they restart the subscription.
    this.onLocalFilter = () => {
      this.applied = { ...this.filters(), eventIds: this.applied?.eventIds };
      this.page = 0;
      this.draw();
    };
    this.onDateFilter = () => {
      void this.reload();
    };
    this.eventControl = document.querySelector('#adminAttendanceEventFilter');
    this.onEventFilter = () => {
      const selected = this.getEvents().find((event) => event.id === this.eventControl.value);
      if (selected?.date) {
        document.querySelector('#attendanceFromDate').value = selected.date;
        document.querySelector('#attendanceToDate').value = selected.date;
      }
      this.syncSessionControl(true);
      void this.reload();
    };
    this.localFilterControls = [
      { control: document.querySelector('#attendanceStudentSearch'), event: 'input' },
      { control: document.querySelector('#attendanceSection'), event: 'change' },
      { control: document.querySelector('#attendanceCourse'), event: 'change' },
      { control: document.querySelector('#attendanceStatus'), event: 'change' },
      { control: document.querySelector('#attendanceSort'), event: 'change' },
      { control: document.querySelector('#attendanceSession'), event: 'change' },
    ];
    this.dateFilterControls = ['#attendanceFromDate', '#attendanceToDate'].map((selector) =>
      document.querySelector(selector)
    );
    this.onNext = async () => {
      if (this.busy) return;
      if ((this.page + 1) * this.pageSize < this.pageItems().length) this.page++;
      else if (this.more) {
        const previousCount = this.pageItems().length;
        const pageWasFull = previousCount >= (this.page + 1) * this.pageSize;
        await this.load();
        if (pageWasFull && this.pageItems().length > (this.page + 1) * this.pageSize) this.page++;
      }
      this.draw();
    };
    this.quickFilters = document.querySelector('#attendanceQuickFilters');
    this.onQuickFilter = (event) => {
      const button = event.target.closest('[data-attendance-quick-status]');
      if (
        !button ||
        button.disabled ||
        !['', 'present', 'late', 'absent', 'review'].includes(button.dataset.attendanceQuickStatus)
      )
        return;
      document.querySelector('#attendanceStatus').value = button.dataset.attendanceQuickStatus;
      this.onLocalFilter();
    };
    this.quickFilters?.addEventListener('click', this.onQuickFilter);
    this.form.addEventListener('submit', this.onFilter);
    this.eventControl.addEventListener('change', this.onEventFilter);
    this.previous.addEventListener('click', this.onPrevious);
    this.next.addEventListener('click', this.onNext);
    this.localFilterControls.forEach(({ control, event }) =>
      control.addEventListener(event, this.onLocalFilter)
    );
    this.dateFilterControls.forEach((control) =>
      control.addEventListener('change', this.onDateFilter)
    );
  }
  filters() {
    const value = (id) => document.querySelector(id).value;
    return {
      from: value('#attendanceFromDate'),
      to: value('#attendanceToDate'),
      search: value('#attendanceStudentSearch').trim().toLowerCase(),
      section: value('#attendanceSection'),
      course: value('#attendanceCourse'),
      session: value('#attendanceSession') || 'both',
      event: value('#adminAttendanceEventFilter'),
      status: value('#attendanceStatus'),
      sort: value('#attendanceSort'),
    };
  }
  filtered(filters = this.applied || this.filters()) {
    const ids = this.selectedSessions(filters).map((event) => event.id);
    const students = new Map(this.getStudents().map((student) => [student.uid, student]));
    const events = new Map(this.getEvents().map((event) => [event.id, event]));
    return this.records.filter((record) => {
      const student = students.get(record.studentUid);
      const event = events.get(record.eventId);
      const section = event?.attendanceRoster?.[record.studentUid] ?? student?.section;
      const text = [
        student?.firstName,
        student?.middleName,
        student?.lastName,
        student?.accountId,
        student?.email,
        record.studentId,
      ]
        .join(' ')
        .toLowerCase();
      const review = !student || record.rosterUnverified || this.summary.needsReview(record, event);
      return (
        (!filters.search || text.includes(filters.search)) &&
        (!filters.section || section === filters.section) &&
        (!filters.course ||
          CoursePolicy.normalize(record.studentCourse || student?.course) === filters.course) &&
        (!filters.event || filters.event === 'all' || ids.includes(record.eventId)) &&
        this.matchesStatus(record, filters.status, review)
      );
    });
  }
  matchesStatus(record, status, review = this.reviewRequired(record)) {
    if (!status) return true;
    if (status === 'present')
      return (
        Boolean(record.checkedInAt || record.attendedAt) &&
        record.status !== 'absent' &&
        record.arrivalStatus === 'present'
      );
    if (status === 'absent') return record.status === 'absent' && !review;
    if (status === 'checked-in') return Boolean(record.checkedInAt || record.attendedAt);
    if (status === 'late') return record.arrivalStatus === 'late';
    if (status === 'review') return Boolean(review);
    if (status === 'completed') return Boolean(record.checkedOutAt) && !review;
    return !record.checkedOutAt && !review;
  }
  reviewRequired(record) {
    return (
      !this.getStudents().some((student) => student.uid === record.studentUid) ||
      record.rosterUnverified ||
      record.status === 'review' ||
      this.summary.needsReview(
        record,
        this.getEvents().find((event) => event.id === record.eventId)
      )
    );
  }
  updateQuickFilters() {
    const bar = document.querySelector('#attendanceQuickFilters');
    if (!bar) return;
    const filters = this.applied || this.filters();
    const chooseEvent = this.requireEvent && (!filters.event || filters.event === 'all');
    const records = chooseEvent ? [] : this.displayRecords({ ...filters, status: '' });
    bar.querySelectorAll('[data-attendance-quick-status]').forEach((button) => {
      const status = button.dataset.attendanceQuickStatus;
      button.setAttribute('aria-pressed', String((filters.status || '') === status));
      button.disabled = Boolean(this.busy || chooseEvent);
      button.querySelector('[data-quick-status-count]').textContent = records.filter((record) =>
        this.matchesStatus(record, status)
      ).length;
    });
    const note = document.querySelector('#attendanceQuickFilterNote');
    if (note)
      note.textContent = chooseEvent
        ? 'Choose an event to view attendance.'
        : 'Loaded session records · Counts may overlap.' +
          (this.more ? ' More records available.' : '');
  }
  sortForDisplay(records) {
    const sort = (this.applied || this.filters()).sort || 'check-in-desc';
    const byLastName = sort.startsWith('last-name-');
    const students = new Map(this.getStudents().map((student) => [student.uid, student]));
    const nameFor = (record) => {
      const student = students.get(record.studentUid);
      const names = byLastName
        ? [student?.lastName, student?.firstName, student?.middleName]
        : [student?.firstName, student?.middleName, student?.lastName];
      return [...names, record.studentId].filter(Boolean).join(' ').toLocaleLowerCase();
    };
    const compare = (first, second) =>
      AttendanceSort.compare(first, second, {
        sort,
        name: nameFor,
        key: (record) => String(record.id || `${record.eventId}:${record.studentUid}`),
      });
    if (!this.combined()) return [...records].sort(compare);
    const groups = new Map();
    for (const record of records) {
      const key = record.studentUid || record.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(record);
    }
    const representative = (group) => [...group].sort(compare)[0];
    return [...groups.values()]
      .sort((a, b) => compare(representative(a), representative(b)))
      .flatMap((group) =>
        group.sort((a, b) => {
          const events = this.getEvents();
          const first = events.find((event) => event.id === a.eventId),
            second = events.find((event) => event.id === b.eventId);
          return (
            (first ? AttendanceViews.time(first, 'openAt') : 0) -
              (second ? AttendanceViews.time(second, 'openAt') : 0) ||
            String(a.id).localeCompare(String(b.id))
          );
        })
      );
  }
  selectedSessions(filters = this.applied || this.filters()) {
    return AttendanceViews.selection(this.getEvents(), filters.event, filters.session);
  }
  combined() {
    return this.selectedSessions().length > 1;
  }
  syncSessionControl(reset = false) {
    const control = document.querySelector('#attendanceSession'),
      field = document.querySelector('#attendanceSessionField');
    const event = this.getEvents().find(
      (item) => item.id === document.querySelector('#adminAttendanceEventFilter').value
    );
    const sessions = event ? AttendanceViews.related(event, this.getEvents()) : [];
    if (field) field.hidden = sessions.length < 2;
    this.form?.classList.toggle('attendance-has-sessions', sessions.length > 1);
    if (sessions.length < 2 && control) control.value = 'both';
    if (reset && control && sessions.length > 1) {
      const current = AttendanceViews.state(sessions).current;
      control.value = current
        ? current.sessionPeriod ||
          (AttendanceViews.label(current) === 'Morning' ? 'morning' : 'afternoon')
        : 'both';
    }
  }
  async reload() {
    return withButtonProgress(
      () => this.form?.querySelector('[type=submit]'),
      async () => {
        this.syncSessionControl();
        const filters = this.filters();
        if (filters.from && filters.to && filters.from > filters.to) {
          this.notify('Invalid date range', 'The start date must not be after the end date.');
          return;
        }
        // Keep the selected event's session pair in one bounded query so switching
        // Morning/Afternoon/Both remains local and does not re-read the same event.
        this.applied = {
          ...filters,
          eventIds: this.selectedSessions({ ...filters, session: 'both' }).map((event) => event.id),
        };
        this.suspend();
        this.records = [];
        this.cursor = null;
        this.page = 0;
        this.more = true;
        this.verified = false;
        if (this.requireEvent && (!filters.event || filters.event === 'all')) {
          this.more = false;
          this.onStatus({ state: 'idle' });
          this.draw();
          return;
        }
        const generation = this.generation;
        await this.load();
        if (generation !== this.generation || !this.repository.watch) return;
        this.liveIds = new Set(this.records.map((record) => record.id));
        this.unsubscribe = this.repository.watch(
          this.applied,
          (records, cursor) => {
            if (generation !== this.generation) return;
            const ids = new Set(records.map((record) => record.id));
            const hasOlder = this.records.some((record) => !this.liveIds.has(record.id));
            const last = records.at(-1);
            const beyondBoundary = (record) =>
              last &&
              (record.eventDate < last.eventDate ||
                (record.eventDate === last.eventDate && record.id < last.id));
            const older = this.records.filter(
              (record) =>
                !ids.has(record.id) &&
                (!this.liveIds.has(record.id) ||
                  (hasOlder && records.length === 100 && beyondBoundary(record)))
            );
            if (!hasOlder) {
              this.cursor = cursor;
              this.more = records.length === 100;
            }
            this.records = [...records, ...older];
            this.liveIds = ids;
            this.draw();
          },
          (error) => {
            if (generation === this.generation) {
              this.onStatus({ state: 'error', error });
              this.notify('Live history unavailable', error.message);
            }
          }
        );
      }
    );
  }
  async load() {
    return withButtonProgress(
      () => this.next,
      async () => {
        if (this.busy || !this.more) return;
        const generation = this.generation;
        this.onStatus({ state: 'syncing' });
        this.busy = true;
        this.draw();
        try {
          const result = await this.repository.page({ ...this.applied, cursor: this.cursor });
          if (generation !== this.generation) return;
          const ids = new Set(this.records.map((record) => record.id));
          this.records.push(...result.records.filter((record) => !ids.has(record.id)));
          this.cursor = result.cursor;
          this.more = result.more;
          this.verified = true;
          this.onStatus({ state: 'live', syncedAt: new Date() });
        } catch (error) {
          if (generation === this.generation) {
            this.onStatus({ state: 'error', error });
            this.notify('History unavailable', error.message || 'Please retry.');
          }
        } finally {
          if (generation === this.generation) {
            this.busy = false;
            this.draw();
          }
        }
      }
    );
  }
  displayRecords(filters = this.applied || this.filters()) {
    return this.prepareRecords(this.filtered(filters), {
      busy: this.busy,
      partial: this.more,
      verified: this.verified,
      filters,
    }).filter((record) => this.matchesStatus(record, filters.status));
  }
  pageItems() {
    const records = this.displayRecords();
    if (!this.combined()) return records.map((record) => [record]);
    const groups = new Map();
    for (const record of records) {
      const key = record.studentUid || record.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(record);
    }
    return [...groups.values()];
  }
  draw() {
    this.updateQuickFilters();
    if (
      this.requireEvent &&
      (!(this.applied || this.filters()).event || (this.applied || this.filters()).event === 'all')
    ) {
      this.render([], { chooseEvent: true });
      this.info.textContent = '';
      document.querySelector('#attendancePagination').hidden = true;
      return;
    }
    const records = this.pageItems();
    this.page = Math.min(this.page, Math.max(0, Math.ceil(records.length / this.pageSize) - 1));
    const page = records.slice(this.page * this.pageSize, (this.page + 1) * this.pageSize);
    const shown = page.flat();
    this.render(shown, {
      busy: this.busy,
      partial: this.more,
      verified: this.verified,
      filtered: Object.values(this.applied || {}).some((value) => value && value !== 'all'),
    });
    this.info.textContent = this.busy
      ? 'Loading…'
      : `${records.length ? this.page * this.pageSize + 1 : 0}–${this.page * this.pageSize + page.length} of ${records.length} students${this.more ? ' · More available' : ''}`;
    this.info.setAttribute(
      'aria-label',
      `Page ${this.page + 1}, ${shown.length} shown, ${records.length} matches in ${this.records.length} loaded records${this.more ? ', additional records may match' : ', end of date range'}`
    );
    document.querySelector('#attendanceCurrentPage').textContent = this.page + 1;
    document.querySelector('#attendancePagination').hidden =
      !this.busy && !this.more && records.length === 0;
    document.querySelector('#attendancePaginationControls').hidden =
      !this.more && records.length <= this.pageSize;
    this.previous.disabled = this.busy || this.page === 0;
    this.next.disabled =
      this.busy || (!this.more && (this.page + 1) * this.pageSize >= records.length);
    this.next.textContent = (this.page + 1) * this.pageSize < records.length ? 'Next' : 'Load more';
  }
  suspend() {
    this.generation++;
    this.busy = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }
  dispose() {
    this.suspend();
    if (!this.initialized) return;
    this.toolbar.dispose();
    this.quickFilters?.removeEventListener('click', this.onQuickFilter);
    this.form.removeEventListener('submit', this.onFilter);
    this.eventControl.removeEventListener('change', this.onEventFilter);
    this.previous.removeEventListener('click', this.onPrevious);
    this.next.removeEventListener('click', this.onNext);
    this.localFilterControls?.forEach(({ control, event }) =>
      control.removeEventListener(event, this.onLocalFilter)
    );
    this.dateFilterControls?.forEach((control) =>
      control.removeEventListener('change', this.onDateFilter)
    );
    this.initialized = false;
  }
}
