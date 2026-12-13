# Changelog

## [3.14.0] - 2026-12-13

### Added
- The admin Site Analytics tab now tracks visits and time spent on the Forms pages, shown together as "Forms" in the charts and page activity logs.

## [3.13.0] - 2026-12-13

### Added
- Form submissions now appear in the admin Forms activity log, including ones sent before this update, with the student's name, email and time.
- Each form's own activity log also lists who submitted it.
- The Forms tab has an "Activity log" button, and the log can be filtered to submissions or admin actions.

## [3.12.0] - 2026-12-13

### Added
- The admin News tab shows a graph of subscribers and new subscribers over time.
- The admin Photo Downloads tab shows a graph of photos downloaded and download button presses over time.
- Each announcement and draft has a "Send me a test" button that emails it only to you, with [TEST] in the subject.
- Global search (Ctrl+K or Cmd+K) in the admin console finds students, news, forms and photos and jumps to them.

## [3.11.2] - 2026-12-13

### Changed
- News articles are now marked as read automatically when a signed-in visitor opens the News tab, so the "Mark as read" and "Read" buttons have been removed.
- The privacy notice shown when supporting Aurora is now shorter and uses plainer wording in English and Chinese.

## [3.11.1] - 2026-12-13

### Changed
- API route checks on the Backend Status page now show as Degraded only above 3000 ms, so ordinary cold starts are no longer flagged.