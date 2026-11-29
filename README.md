Presence


 Presence is a web and Android attendance management system that helps schools record student participation and manage school activities. It provides students and administrators with one place to access attendance records, events, announcements, surveys, and account services.

The main functions of Presence are:

- Account management: Students sign in to their accounts, while authorized administrators manage registrations, approvals, roles, and password recovery.

- Event management: Administrators create events, set attendance schedules, select participating students or sections, and assign attendance locations.

- GPS attendance: Students check in and check out during the scheduled times. When an event requires location verification, the system checks a fresh GPS reading against the assigned area.

- QR attendance: Students display their personal QR code. An administrator selects the event, scans the code, verifies the student’s identity, and confirms attendance.

- During attendance: Administrators can enable an optional checkpoint to confirm that checked-in students are still present during an event.

- Attendance records: Students view their attendance history, while administrators review participation, arrival status, and attendance reports.

- Correction requests: Students submit requests for attendance issues, and authorized administrators review and approve or decline them.

- Fines and community service: Administrators assign and manage attendance-related requirements. Students can view their requirements and progress.

- Event surveys: Administrators publish surveys for selected event sessions and review responses. Students answer available surveys and resume saved progress.

- Notifications: The system provides reminders and updates about events and attendance.

- Security and activity tracking: Account permissions control access to features, while administrative activity records help track important changes.

- Android updates: The app checks for new versions and lets users download and install available updates.
- Frontend modules in `assets/js/controllers/` are grouped by feature (attendance, reports, accounts, admin, dashboard, data, events, fines, location, notifications, students, surveys and UI). Shared policies in `assets/js/core/` are grouped by accounts, attendance, dashboard, security, shared utilities and students.

- Face recognition registration (academic prototype): Face Registration checks one face, camera quality and basic liveness before preparing a UID-linked template. Existing Drive photos can be prepared without replacement. Administrators review templates from Modify Students → Profile → Review face recognition. GPS and QR attendance keep their current behavior; live face attendance is not included.
- Face enrollment backend activation: deploy the updated Google Apps Script face-upload source, preserving its existing Script Properties, then deploy the Worker with FACE_PHOTO_SERVICE_URL pointing to that script and the same existing FACE_REGISTRATION_SECRET. Deploy the new Firestore Rules and index configuration before activation. These source changes alone do not update the deployed services. Templates are backend-only; administrators approve identity separately.
- Face models are pinned to Human.js 3.3.6 and load only when requested. Basic liveness and head movement are prototype checks; test actual phones, lighting and spoof attempts before use.
