import { CoursePolicy } from '../../core/students/CoursePolicy.js';
// One shared policy for visibility-independent attendance assignment.
export class EventAudiencePolicy {
  static sections = Object.freeze(['1A', '1B', '2A', '2B', '3A', '3B', '4A', '4B']);
  static courses = Object.freeze(['BS Info Tech', 'BSA', 'BSMB', 'BSFI']);
  static normalizeGroups(groups) {
    if (!groups || typeof groups !== 'object' || Array.isArray(groups))
      throw new Error('Choose valid courses and sections.');
    const entries = Object.entries(groups).sort(([a], [b]) => a.localeCompare(b));
    if (
      entries.some(
        ([course, sections]) =>
          !this.courses.includes(course) ||
          !Array.isArray(sections) ||
          !sections.length ||
          sections.some((section) => !this.sections.includes(section))
      )
    )
      throw new Error('Choose at least one valid section for each selected course.');
    return Object.fromEntries(
      entries.map(([course, sections]) => [course, [...new Set(sections)].sort()])
    );
  }
  static groupSections(event, course) {
    if (!event.audienceGroups) return this.selected(event);
    if (!Object.keys(event.audienceGroups).length)
      return this.courses.includes(CoursePolicy.normalize(course)) ? this.sections : [];
    return event.audienceGroups[CoursePolicy.normalize(course)] || [];
  }
  static sameGroups(groups, event) {
    return (
      JSON.stringify(groups === undefined ? null : this.normalizeGroups(groups)) ===
      JSON.stringify(
        event.audienceGroups === undefined ? null : this.normalizeGroups(event.audienceGroups)
      )
    );
  }
  static canConfirmLegacyCourses(event, groups, sections) {
    return Boolean(
      event &&
      !event.checkoutOnlyReopened &&
      event.audienceGroups === undefined &&
      groups !== undefined &&
      JSON.stringify([...new Set(sections)].sort()) ===
        JSON.stringify([...this.selected(event)].sort())
    );
  }
  static participantLines(event) {
    if (!event.audienceGroups) return [this.label(event)];
    if (!Object.keys(event.audienceGroups).length) return ['All students & courses'];
    const entries = Object.entries(event.audienceGroups);
    if (entries.length === 4 && entries.every(([, sections]) => sections.length === 8))
      return ['All students & courses'];
    return entries.map(
      ([course, sections]) =>
        (course === 'BS Info Tech' ? 'BSIT' : course) +
        ' ' +
        (sections.length === 8 ? 'All sections' : sections.join(', '))
    );
  }
  static rosterStudent(event, uid, profile = {}) {
    return {
      ...profile,
      uid,
      section: event.attendanceRoster?.[uid] ?? profile.section,
      course: event.rosterCourses?.[uid] ?? profile.course,
    };
  }
  static date(value) {
    return value?.toDate?.() || (value instanceof Date ? value : null);
  }
  static selected(event) {
    if (Array.isArray(event.audienceSections))
      return event.audienceSections.length ? event.audienceSections : this.sections;
    return !event.audience || event.audience === 'All students'
      ? this.sections
      : [event.audience.replace(/^Section /, '')];
  }
  static label(event) {
    if (event.audienceGroups) return this.participantLines(event).join(' · ');
    const sections = this.selected(event);
    return sections.length === 8 ? 'All students' : `Sections ${sections.join(', ')}`;
  }
  static matches(student, event) {
    return (
      this.selected(event).includes(student.section) &&
      this.groupSections(event, student.course).includes(student.section)
    );
  }
  static canAttend(student, event) {
    if (event.rosterPending || !student || student.active === false) return false;
    if (event.attendanceRoster) {
      if (Object.hasOwn(event.attendanceRoster, student.uid)) {
        return (
          !Array.isArray(event.audienceSections) ||
          this.matches(this.rosterStudent(event, student.uid, student), event)
        );
      }
      const joined = this.date(student.createdAt),
        captured = this.date(event.rosterCapturedAt);
      return Boolean(joined && captured && joined >= captured && this.matches(student, event));
    }
    return this.matches(student, event);
  }
  static addedAfterOpening(student, event) {
    if (!Array.isArray(event.audienceSections)) return false;
    const section = event.attendanceRoster?.[student.uid] ?? student.section;
    const course = event.rosterCourses?.[student.uid] ?? student.course;
    const assigned = this.date(
        event.audienceGroups
          ? event.audienceGroupAssignedAt?.[CoursePolicy.normalize(course)]?.[section]
          : event.sectionAssignedAt?.[section]
      ),
      opened = this.date(event.openAt);
    return Boolean(
      opened && ((assigned && assigned > opened) || this.date(student.createdAt) > opened)
    );
  }
  static assignmentForSave(students, sections, previous, options) {
    const groups = options.groups === undefined ? undefined : this.normalizeGroups(options.groups);
    const selected = [
      ...new Set(
        groups === undefined
          ? sections
          : Object.keys(groups).length
            ? Object.values(groups).flat()
            : this.sections
      ),
    ].sort();
    if (
      previous?.rosterId &&
      this.sameGroups(groups, previous) &&
      JSON.stringify(selected) === JSON.stringify([...this.selected(previous)].sort())
    ) {
      if (!previous.attendanceRoster || (previous.audienceGroups && !previous.rosterCourses))
        throw new Error('Saved participants are unavailable. Reload the event before saving.');
      return Object.fromEntries(
        [
          'audience',
          'audienceSections',
          'sectionAssignedAt',
          'audienceGroups',
          'audienceGroupAssignedAt',
          'attendanceRoster',
          'rosterCourses',
          'rosterId',
          'rosterVersion',
          'rosterCapturedAt',
        ]
          .filter((key) => Object.hasOwn(previous, key))
          .map((key) => [key, previous[key]])
      );
    }
    return this.assignment(students, sections, previous, options);
  }
  static assignment(students, sections, previous, { now = new Date(), timestamp, groups }) {
    const courseGroups = groups === undefined ? undefined : this.normalizeGroups(groups);
    if (courseGroups)
      sections = Object.keys(courseGroups).length
        ? Object.values(courseGroups).flat()
        : [...this.sections];
    const selected = [...new Set(sections)].sort();
    if (!selected.length || selected.some((section) => !this.sections.includes(section)))
      throw new Error('Select at least one valid section.');
    if (
      previous &&
      this.date(previous.checkOutClosesAt) &&
      this.date(previous.checkOutClosesAt) <= now &&
      !this.canConfirmLegacyCourses(previous, groups, selected)
    )
      throw new Error('Closed-event participant groups cannot be changed.');
    const closed = previous && this.date(previous.checkOutClosesAt) <= now;
    const candidates = closed
      ? students
          .filter((student) => Object.hasOwn(previous.attendanceRoster || {}, student.uid))
          .map((student) => ({ ...student, section: previous.attendanceRoster[student.uid] }))
      : students;
    const roster = Object.fromEntries(
      candidates
        .filter(
          (student) =>
            student.active !== false &&
            selected.includes(student.section) &&
            (courseGroups === undefined ||
              this.matches(student, { audienceSections: selected, audienceGroups: courseGroups }))
        )
        .map((student) => [student.uid, student.section])
    );
    if (Object.keys(roster).length > 5000)
      throw new Error('Select fewer sections: the event supports up to 5,000 participants.');
    // A legacy event may already have mismatched audience text. Trust its saved
    // roster when deciding which groups are genuinely new, not that text.
    const oldSections = previous
      ? Array.isArray(previous.audienceSections)
        ? this.selected(previous)
        : previous.attendanceRoster
          ? Object.values(previous.attendanceRoster)
          : []
      : [];
    const sectionAssignedAt = Object.fromEntries(
      selected.map((section) => [
        section,
        oldSections.includes(section)
          ? previous.sectionAssignedAt?.[section] || previous.rosterCapturedAt || timestamp()
          : timestamp(),
      ])
    );
    const courseFields =
      courseGroups === undefined
        ? {}
        : {
            audienceGroups: courseGroups,
            rosterCourses: Object.fromEntries(
              students
                .filter((student) => Object.hasOwn(roster, student.uid))
                .map((student) => [student.uid, CoursePolicy.normalize(student.course)])
            ),
            audienceGroupAssignedAt: Object.fromEntries(
              this.courses
                .filter(
                  (course) => this.groupSections({ audienceGroups: courseGroups }, course).length
                )
                .map((course) => [
                  course,
                  Object.fromEntries(
                    this.groupSections({ audienceGroups: courseGroups }, course).map((section) => [
                      section,
                      previous && this.groupSections(previous, course).includes(section)
                        ? previous.audienceGroupAssignedAt?.[course]?.[section] ||
                          previous.sectionAssignedAt?.[section] ||
                          previous.rosterCapturedAt ||
                          timestamp()
                        : timestamp(),
                    ])
                  ),
                ])
            ),
          };
    return {
      ...courseFields,
      audienceSections: selected.length === 8 ? [] : selected,
      audience:
        selected.length === 8
          ? 'All students'
          : selected.length === 1
            ? `Section ${selected[0]}`
            : 'Selected sections',
      attendanceRoster: roster,
      rosterCapturedAt: timestamp(),
      sectionAssignedAt,
      rosterVersion: (previous?.rosterVersion || 0) + 1,
    };
  }
}
