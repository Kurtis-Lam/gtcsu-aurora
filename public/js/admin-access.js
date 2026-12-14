// Panels and permissions an administrator can give to another admin. Keep this
// catalogue identical to api/_lib/admin-access.js and firestore.rules.
// Panels with no permissions are view-only.
export const PANELS = [
  { key: 'analytics', label: 'Site Analytics', tab: 'tab-analytics-btn', desc: 'Traffic, engagement and page activity', perms: [] },
  { key: 'status', label: 'Backend Status', tab: 'tab-status-btn', desc: 'Health, ping and latency of the backend', perms: [] },
  {
    key: 'news', label: 'News', tab: 'tab-news-btn', desc: 'Announcements and subscribers', perms: [
      { key: 'news.write', label: 'Create, edit, publish and delete announcements' },
      { key: 'news.send', label: 'Send announcement emails' }
    ]
  },
  {
    key: 'forms', label: 'Forms', tab: 'tab-forms-btn', desc: 'Forms and their activity log', perms: [
      { key: 'forms.write', label: 'Create, edit and delete forms' },
      { key: 'forms.publish', label: 'Publish, close and reopen forms' },
      { key: 'forms.responses', label: 'View and export responses' }
    ]
  },
  {
    key: 'photos', label: 'Photo Gallery', tab: 'tab-photos-btn', desc: 'Gallery library and its activity log', perms: [
      { key: 'photos.upload', label: 'Upload photos and create folders' },
      { key: 'photos.edit', label: 'Rename, reorder and set thumbnails' },
      { key: 'photos.delete', label: 'Delete photos and folders' }
    ]
  },
  { key: 'downloads', label: 'Photo Downloads', tab: 'tab-photo-audit-btn', desc: 'Audit of watermarked downloads', perms: [] },
  {
    key: 'feedback', label: 'Feedbacks', tab: 'tab-feedback-btn', desc: 'Feedback inbox and its activity log', perms: [
      { key: 'feedback.delete', label: 'Delete feedback' }
    ]
  },
  {
    key: 'supporters', label: 'Supporters', tab: 'tab-supporters-btn', desc: 'Supporters and support logs', perms: [
      { key: 'supporters.edit', label: 'Edit supporter notes' },
      { key: 'supporters.delete', label: 'Delete supporters' }
    ]
  },
  { key: 'students', label: 'Student Lookup', tab: 'tab-students-btn', desc: 'Student roster search', perms: [] }
];
export const ALL_PERMS = PANELS.flatMap((panel) => panel.perms.map((perm) => perm.key));

// Reads the signed claims of the ID token. Administrators have every panel and
// permission; the Admins tab is for administrators only.
export function readAccess(claims = {}) {
  const admin = claims.admin === true;
  const administrator = admin && claims.administrator === true;
  const panels = new Set(administrator ? PANELS.map((panel) => panel.key)
    : (admin && Array.isArray(claims.panels) ? claims.panels : []));
  const perms = new Set(administrator ? ALL_PERMS
    : (admin && Array.isArray(claims.perms) ? claims.perms : []));
  return {
    administrator,
    panels,
    perms,
    hasPanel: (key) => panels.has(key),
    hasPerm: (key) => perms.has(key),
    denied: () => ALL_PERMS.filter((key) => !perms.has(key))
  };
}