# Automatic Excel Audience Implementation Plan

> Execute inline using superpowers:executing-plans. Keep changes local; no merge, push, deployment or APK release.

**Goal:** Export each selected session's saved audience without manual course or section filters.

**Approved specification:** Remove the Excel-only course and section controls. Display each session's audience in the selector, verified preview and worksheet. Events without saved courses remain exportable with “Course assignment not confirmed” and retain their original section-based eligibility. PDF filters, private rosters, cache lifetime and verification gates remain unchanged.

**Architecture:** Retain the workbook controller, report service and exporter classes. Remove only workbook narrowing controls. Add explicit course-confirmation metadata to report snapshots; worksheet headings consume the verified report. No database schema or read-path change.

**Tech stack:** JavaScript classes, CSS, Node test runner, SpreadsheetML exporter and Prettier.

## Tasks

- [x] Add failing regression tests for ignored inherited filters, no dropdowns, mixed session audiences and legacy warnings.
- [x] Update `AttendanceWorkbookController.js` and `attendance-workbook.css` to remove filters and display saved audiences.
- [x] Update `AttendanceReportService.js` and `AttendanceExcelExporter.js` to carry confirmation metadata and render audience-only worksheet headings.
- [x] Format edited files, run report tests and the full application suite, check modules and mobile packaging.
- [x] Review the diff against main, preserving the earlier local Rules/UI fixes and user editor settings.

## Review focus

- A course/section/status/search filter on Attendance Line must not restrict the workbook.
- Multiple selected sessions retain independent audiences and worksheet headings.
- Legacy, all-course and course-specific assignments remain distinguishable.
- Cached rosters and server verification still gate downloads; account/offline changes invalidate reports.
- PDF and detailed filtered reporting keep their existing behavior.

Validation: 39 report tests and 709 total application tests passed. Prettier, module/import checks, mobile web build and git diff --check passed. Read-only final review found no concrete issues. Branch announce-card and main share the same base commit; no merge, push, deployment or APK release performed.

## Authorized release follow-up

The user subsequently authorized another full test pass, followed by merging to main,
pushing to GitHub and publishing a new APK. The final v1.8.48 pass completed with
709 application tests and all 17 local Firestore emulator suites passing. Formatting,
module checks and the diff check also passed. The release includes the preceding
participant UI cleanup and tested legacy course-confirmation Rules fix. User editor
settings and generated deployment caches are excluded from the release commit.
