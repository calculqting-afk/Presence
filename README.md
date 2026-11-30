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

- Face registration (academic prototype): successful enrollment automatically creates a ready UID-linked template; routine administrator approval is not required. Live captures retain camera checks; existing Drive photos require consent and keep their original source without claiming past liveness. Older pending enrollments can finish from Face Registration. Manage face registration provides optional identity verification and suspension for exceptions. A UID links the account, not proof of the person. GPS and QR attendance keep their current behavior; live face attendance is not included.
- Face enrollment backend activation: the automatic enrollment flow requires the updated Worker. Preserve the configured Apps Script URL and existing secrets. Existing face-template Rules and indexes remain applicable; this change does not require an Apps Script update or database migration. Templates are backend-only; optional administrator identity verification remains separate from automatic registration.
- Face models are pinned to Human.js 3.3.6 and load only when requested. Basic liveness and head movement are prototype checks; test actual phones, lighting and spoof attempts before use.
- Legacy face templates remain usable after migration. The temporary bulk migration tool has been retired.
- Face management reuses up to two students' saved photos and template status in memory for 60 seconds, with Refresh for current data. Saves, suspension, reset, logout and account changes invalidate the cache. Viewing, saving and review use separate request limits; retries remain manual.
