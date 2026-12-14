import { EventAudiencePolicy } from './EventAudiencePolicy.js';

export class EventAudienceController {
  constructor({ document, scope }) {
    this.select = document.querySelector('#eventAudience');
    this.group = document.querySelector('#eventSectionChoices');
    this.boxes = [...document.querySelectorAll('[data-event-section]')];
    this.courseBoxes = [...document.querySelectorAll('[data-event-course]')];
    this.allCourses = document.querySelector('[data-event-all-courses]');
    this.summary = document.querySelector('[data-event-audience-summary]');
    this.courseSummaries = [...document.querySelectorAll('[data-event-course-summary]')];
    this.sectionToggles = [...document.querySelectorAll('[data-event-toggle-sections]')];
    this.sectionBodies = [...document.querySelectorAll('[data-event-course-body]')];
    for (const toggle of this.sectionToggles)
      scope.listen(toggle, 'click', () => {
        const body = this.sectionBodies.find(
          (item) => item.dataset.eventCourseBody === toggle.dataset.eventToggleSections
        );
        if (body) this.expand(toggle.dataset.eventToggleSections, body.hidden);
      });
    this.confirmed = true;
    scope.listen(this.select, 'change', () => {
      this.confirmed = true;
      this.render();
    });
    scope.listen(this.allCourses, 'change', () => {
      this.confirmed = true;
      this.courseBoxes.forEach((box) => {
        box.checked = this.allCourses.checked;
      });
      this.render();
    });
    for (const box of this.courseBoxes)
      scope.listen(box, 'change', () => {
        this.confirmed = true;
        this.expand(box.value, box.checked);
        this.render();
      });
    for (const box of this.boxes)
      scope.listen(box, 'change', () => {
        this.confirmed = true;
        this.render();
      });
    for (const box of document.querySelectorAll('[data-event-all-sections]'))
      scope.listen(box, 'change', () => {
        this.confirmed = true;
        this.boxes
          .filter((section) => section.dataset.eventCourseSection === box.dataset.eventAllSections)
          .forEach((section) => {
            section.checked = box.checked;
          });
        this.render();
      });
    this.allSections = [...document.querySelectorAll('[data-event-all-sections]')];
    this.render();
  }
  expand(course, expanded) {
    const body = this.sectionBodies.find((item) => item.dataset.eventCourseBody === course);
    if (body) body.hidden = !expanded;
    const toggle = this.sectionToggles.find((item) => item.dataset.eventToggleSections === course);
    toggle?.setAttribute('aria-expanded', String(expanded));
  }
  render() {
    if (this.group) this.group.hidden = this.select.value !== 'Selected sections';
    for (const courseBox of this.courseBoxes) {
      const sections = this.boxes.filter(
        (box) => box.dataset.eventCourseSection === courseBox.value
      );
      sections.forEach((box) => {
        box.disabled = !courseBox.checked;
      });
      const all = this.allSections?.find((box) => box.dataset.eventAllSections === courseBox.value);
      const summary = this.courseSummaries.find(
        (item) => item.dataset.eventCourseSummary === courseBox.value
      );
      if (summary) {
        const selected = sections.filter((box) => box.checked).map((box) => box.value);
        summary.textContent = !courseBox.checked
          ? 'Not selected'
          : selected.length === sections.length
            ? 'All sections'
            : selected.length
              ? selected.join(', ')
              : 'Choose sections';
      }
      if (all) {
        all.disabled = !courseBox.checked;
        all.checked = sections.every((box) => box.checked);
        all.indeterminate = !all.checked && sections.some((box) => box.checked);
      }
    }
    if (this.allCourses) {
      this.allCourses.checked = this.courseBoxes.every((box) => box.checked);
      this.allCourses.indeterminate =
        !this.allCourses.checked && this.courseBoxes.some((box) => box.checked);
    }
    if (this.summary) {
      try {
        this.summary.textContent = this.confirmed
          ? EventAudiencePolicy.label({ audienceGroups: this.readGroups() })
          : EventAudiencePolicy.label(this.original);
      } catch {
        this.summary.textContent = 'Choose courses and at least one section for each.';
      }
    }
  }
  readGroups() {
    if (!this.confirmed) return undefined;
    if (this.select.value === 'All students') return {};
    const groups = Object.fromEntries(
      this.courseBoxes
        .filter((box) => box.checked)
        .map((box) => [
          box.value,
          this.boxes
            .filter(
              (section) => section.dataset.eventCourseSection === box.value && section.checked
            )
            .map((section) => section.value),
        ])
    );
    if (!Object.keys(groups).length) throw new Error('Select at least one course and section.');
    return EventAudiencePolicy.normalizeGroups(groups);
  }
  read() {
    if (!this.confirmed) return EventAudiencePolicy.selected(this.original);
    const groups = this.readGroups();
    return Object.keys(groups).length
      ? [...new Set(Object.values(groups).flat())].sort()
      : [...EventAudiencePolicy.sections];
  }
  set(event) {
    this.original = event;
    this.confirmed = !event || event.audienceGroups !== undefined;
    const all =
      !event ||
      (event.audienceGroups
        ? Object.keys(event.audienceGroups).length === 0
        : EventAudiencePolicy.selected(event).length === 8);
    this.select.value = all ? 'All students' : 'Selected sections';
    for (const box of this.courseBoxes)
      box.checked =
        all || (event.audienceGroups ? Object.hasOwn(event.audienceGroups, box.value) : true);
    for (const box of this.boxes)
      box.checked =
        all ||
        EventAudiencePolicy.groupSections(event, box.dataset.eventCourseSection).includes(
          box.value
        );
    const firstSelected = this.courseBoxes.find((box) => box.checked)?.value;
    for (const box of this.courseBoxes) this.expand(box.value, box.value === firstSelected);
    this.render();
  }
}
