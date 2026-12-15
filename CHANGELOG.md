# Changelog

## [4.2.0] - 2026-12-15

### Added
- Photos can be moved to another folder in the Photo Gallery, by dragging them onto a folder or with "Move to…". Deploy `firestore.rules` together with this release.
- Folder thumbnails are shown in the folder list, on subfolder cards and beside the open folder’s name.
- Dragging files into the Photo Gallery now turns the whole screen into the drop area.

### Removed
- The drag and drop box and the "No photos directly in this folder" message.

## [4.1.0] - 2026-12-15

### Added
- The Admins tab shows each admin's Google profile picture, or their initial if there is none.

## [4.0.1] - 2026-12-15

### Changed
- The Admins tab has a clearer admin list, and adding or editing an admin now opens in a popup with switches for panels and toggles for actions.

### Fixed
- Admins no longer see Edit, send, delete or upload controls for actions they were not given.
- Admins without response access can open a form's activity log again.

### Security
- Form images, the admin view of the gallery, form and photo activity log entries, folder and photo changes and the support counter now require the matching permission.
- Removing or changing an admin now ends their direct database access at once. Deploy `firestore.rules` together with this release.

## [4.0.0] - 2026-12-15

### Added
- Administrators can add, edit and remove admins from the Admins tab, choosing which panels each admin can see and what they may do in them (for example upload, delete, publish or send).
- The Admins tab has an Activity log that records every admin added, changed or removed, including changes made with the offline script.

### Changed
- `scripts/set-admin-claims.js` now only grants or revokes the administrator permission, which shows every admin panel and allows managing admins. Each run is recorded in the activity log.
- Admins without the administrator permission see only their assigned panels, and the buttons for actions they cannot do are hidden.

### Security
- Panel and action permissions are enforced in `firestore.rules` and the photo, news and status APIs, not only in the page.
- Removing or changing an admin signs them out of the API straight away.
- **Migration:** deploy `firestore.rules`, then run `node scripts/set-admin-claims.js <email>` for every existing admin. Admins granted before this version have no panels until then.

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