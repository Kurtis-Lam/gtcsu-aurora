import {
  collection, doc, getDocs, query, where, orderBy, limit, serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { escapeHtml, formatHKTTime, getRelativeTimeAgo } from './util.js';
import { studentSearch } from './student-roster.js';

/** Owns the admin activity log writers, filters, rendering and export views. */
export function initAdminLogs({ db, auth, toast, commonFolderPath }) {
  const $id = id => document.getElementById(id);
/* =========================================================================
   ADMIN ACTIVITY LOGS (feedback deletions, photo uploads / renames / deletes)
   Entries are append-only (see firestore.rules). Client-side actions write
   their entry in the same batch as the change itself; photo deletion is logged
   by the server (api/delete-photo.js) in the same commit as the deletion.
   ========================================================================= */
function cleanLogDetails(details) {
  const out = {};
  for (const [key, value] of Object.entries(details || {})) {
    if (value === undefined || value === null || value === '') continue;
    out[key] = typeof value === 'string' ? value.slice(0, 500) : value;
  }
  return out;
}

// Adds a log entry to an existing write batch, stamped with the signed-in admin.
function addAdminLog(batch, collectionName, action, target, details) {
  const user = auth.currentUser;
  if (!user) throw new Error('You are signed out.');
  const entry = {
    action,
    actorUid: user.uid,
    actorEmail: user.email || '',
    createdAt: serverTimestamp(),
    target: String(target || '').slice(0, 500),
    details: cleanLogDetails(details)
  };
  const name = String(user.displayName || '').slice(0, 200);
  if (name) entry.actorName = name;
  batch.set(doc(collection(db, collectionName)), entry);
}

const ADMIN_ACCESS_ACTIONS = {
  'admin.add': { label: 'Added admin', group: 'add', cls: 'create' },
  'admin.update': { label: 'Changed access', group: 'update', cls: 'update' },
  'admin.remove': { label: 'Removed admin', group: 'remove', cls: 'delete' },
  'admin.offline.grant': { label: 'Offline: granted administrator', group: 'offline', cls: 'offline' },
  'admin.offline.revoke': { label: 'Offline: revoked access', group: 'offline', cls: 'offline' }
};

const FEEDBACK_ACTIONS = {
  'feedback.delete': { label: 'Deleted feedback', group: 'delete', cls: 'delete' }
};
const PHOTO_ACTIONS = {
  'photo.upload': { label: 'Uploaded photo', group: 'upload', cls: 'upload' },
  'photo.rename': { label: 'Renamed photo', group: 'rename', cls: 'rename' },
  'photo.massrename': { label: 'Mass renamed', group: 'rename', cls: 'rename' },
  'photo.move': { label: 'Moved photos', group: 'move', cls: 'rename' },
  'folder.thumbnail': { label: 'Folder thumbnail', group: 'thumbnail', cls: 'create' },
  'photo.delete': { label: 'Deleted photo', group: 'delete', cls: 'delete' },
  'folder.create': { label: 'Created folder', group: 'create', cls: 'create' },
  'folder.rename': { label: 'Renamed folder', group: 'rename', cls: 'rename' },
  'folder.delete': { label: 'Deleted folder', group: 'delete', cls: 'delete' }
};

function formatBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '';
  return v >= 1048576 ? `${(v / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(v / 1024))} KB`;
}

function logActorHtml(row) {
  const label = row.actorName || row.actorEmail || 'Unknown admin';
  const initial = String(label).trim().charAt(0).toUpperCase() || '?';
  return `<div class="log-actor">
    <span class="log-actor-av">${escapeHtml(initial)}</span>
    <span class="log-actor-txt"><b>${escapeHtml(label)}</b>${row.actorName && row.actorEmail ? `<span>${escapeHtml(row.actorEmail)}</span>` : ''}</span>
  </div>`;
}

function logTimeHtml(row) {
  if (!row.date) return '<span class="log-note">just now</span>';
  return `${escapeHtml(formatHKTTime(row.date))}<small>${escapeHtml(getRelativeTimeAgo(row.date))}</small>`;
}

const kv = (label, value) => value ? `<div class="log-detail">${escapeHtml(label)}: ${escapeHtml(value)}</div>` : '';

function feedbackLogCells(row) {
  const d = row.details || {};
  const author = d.anonymous ? 'Anonymous' : [d.authorName, d.authorEmail].filter(Boolean).join(' · ');
  return `<td><div class="log-target">${escapeHtml(row.target || '(untitled)')}</div>
    ${d.excerpt ? `<div class="log-detail">${escapeHtml(d.excerpt)}${d.excerpt.length >= 200 ? '…' : ''}</div>` : ''}
    ${kv('From', author)}${kv('Submitted', d.submittedAt)}</td>`;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const UPLOAD_SOURCE_TEXT = { drive: ' from Drive', folder: ' from a folder', zip: ' from a ZIP file' };

function photoLogSentence(row) {
  const d = row.details || {};
  const bold = value => `<b>${escapeHtml(value)}</b>`;
  const who = bold(row.actorName || row.actorEmail || 'An admin');
  const folder = d.folderPath ? bold(d.folderPath) : 'multiple folders';
  const count = Number(d.count) || 0;
  switch (row.action) {
    case 'photo.upload': {
      if (d.source || count > 1) {
        const failed = Number(d.failed) ? ` (${Number(d.failed)} failed)` : '';
        return `${who} uploaded ${plural(count, 'photo')}${UPLOAD_SOURCE_TEXT[d.source] || ''} to ${folder}${failed}`;
      }
      return `${who} uploaded photo ${bold(d.fileName || row.target || 'untitled')} to ${folder}`;
    }
    case 'photo.move':
      return `${who} moved ${plural(count, 'photo')} from ${d.fromPath ? bold(d.fromPath) : 'multiple folders'} to ${folder}`;
    case 'photo.massrename':
    case 'photo.rename': {
      if (row.action === 'photo.massrename' || d.imageId === 'mass-rename') {
        const n = count || parseInt(d.oldTitle, 10) || 0;
        const prefix = d.prefix || String(d.fileName || '').replace(/_\*$/, '');
        const partial = Number(d.planned) > n ? ` (${n} of ${Number(d.planned)} finished)` : '';
        return `${who} mass renamed ${plural(n, 'photo')} in ${folder} with prefix “${escapeHtml(prefix)}”${partial}`;
      }
      return `${who} renamed photo ${bold(d.oldTitle || '—')} to ${bold(d.newTitle || row.target || '—')}${d.folderPath ? ` in ${folder}` : ''}`;
    }
    case 'photo.delete':
      if (count > 1) return `${who} deleted ${plural(count, 'photo')} from ${folder}`;
      return `${who} deleted photo ${bold(d.fileName || row.target || 'untitled')}${d.folderPath ? ` from ${folder}` : ''}`;
    case 'folder.create':
      if (count > 1) return `${who} created ${plural(count, 'folder')} in ${d.parentPath ? bold(d.parentPath) : 'the top level'}`;
      return `${who} created folder ${bold(row.target || d.folderName || '—')}${d.parentPath ? ` inside ${bold(d.parentPath)}` : ''}`;
    case 'folder.rename': {
      const extra = Number(d.subfolders) || Number(d.photos) ? ` (also updated ${plural(Number(d.subfolders) || 0, 'subfolder')} and ${plural(Number(d.photos) || 0, 'photo')})` : '';
      if (d.oldPath === d.newPath && (d.oldNameZh !== undefined || d.newNameZh !== undefined)) {
        return `${who} updated Chinese name for folder ${bold(d.newPath || row.target || '—')} from ${bold(d.oldNameZh || '—')} to ${bold(d.newNameZh || '—')}`;
      }
      return `${who} renamed folder ${bold(d.oldPath || '—')} to ${bold(d.newPath || row.target || '—')}${extra}`;
    }
    case 'folder.delete':
      return `${who} deleted folder ${bold(row.target || d.folderName || '—')}`;
    case 'folder.thumbnail':
      if (d.removed) return `${who} removed the thumbnail of ${folder}`;
      if (d.uploaded) return `${who} uploaded a custom thumbnail for ${folder}`;
      return `${who} set ${bold(d.photoTitle || 'a photo')} as the thumbnail of ${folder}`;
    default:
      return `${who} ${escapeHtml(row.action)} ${bold(row.target || '')}`;
  }
}

function photoLogRowHtml(row, meta) {
  const d = row.details || {};
  const size = (d.source || Number(d.count) > 1) ? formatBytes(d.sizeBytes) : '';
  const sub = [row.actorName ? row.actorEmail : '', size, Number(d.folderCount) > 1 ? `${d.folderCount} folders` : ''].filter(Boolean).join(' · ');
  return `<tr>
    <td class="t-time">${logTimeHtml(row)}</td>
    <td><span class="act-badge ${meta.cls}">${escapeHtml(meta.label)}</span></td>
    <td class="log-sentence">${photoLogSentence(row)}${sub ? `<div class="log-detail">${escapeHtml(sub)}</div>` : ''}</td>
  </tr>`;
}

// Entries written before summaries existed are one row per photo. Fold a run of them
// (same admin, seconds apart) into a single line.
function collapsePhotoLogs(rows) {
  const GAP_MS = 2 * 60 * 1000;
  const out = [];
  for (const row of rows) {
    const d = row.details || {};
    const legacy = (row.action === 'photo.upload' && !d.source && !d.count) || (row.action === 'photo.delete' && !d.count);
    if (!legacy || !row.date) { out.push(row); continue; }
    const prev = out[out.length - 1];
    if (prev && prev._fold === row.action && prev.actorUid === row.actorUid && prev._oldest - row.date.getTime() <= GAP_MS) {
      prev._paths.push(d.folderPath);
      prev._oldest = row.date.getTime();
      prev.details.count += 1;
      prev.details.sizeBytes += Number(d.sizeBytes) || 0;
      prev.details.folderPath = commonFolderPath(prev._paths);
      continue;
    }
    out.push({ ...row, details: { ...d, count: 1, sizeBytes: Number(d.sizeBytes) || 0 }, _fold: row.action, _oldest: row.date.getTime(), _paths: [d.folderPath] });
  }
  return out;
}

function accessSummaryText(value) {
  if (!value || value.role === 'none') return 'No access';
  if (value.role === 'administrator') return 'Administrator (all panels)';
  const panels = (value.panels || []).join(', ') || 'no panels';
  const perms = (value.perms || []).join(', ');
  return perms ? `${panels} · ${perms}` : `${panels} · view only`;
}

function adminAccessLogCells(row) {
  const d = row.details || {};
  const change = row.action === 'admin.add' || row.action === 'admin.offline.grant'
    ? kv('Access', accessSummaryText(d.after))
    : row.action === 'admin.update'
      ? kv('Before', accessSummaryText(d.before)) + kv('After', accessSummaryText(d.after))
      : kv('Had', accessSummaryText(d.before));
  return `<td><div class="log-target">${escapeHtml(row.target || '(unknown)')}</div>${change}${d.failed ? kv('Failed', d.failure || 'The change was not applied') : ''}</td>`;
}

const LOG_PAGE_SIZE = 200;
const LOG_MAX_ROWS = 1000;
const LOG_REFETCH_MS = 30 * 1000;

function createLogView(cfg) {
  const els = {
    body: $id(cfg.bodyId), count: $id(cfg.countId), search: $id(cfg.searchId),
    admin: $id(cfg.adminId), exportBtn: $id(cfg.exportId)
  };
  const view = { rows: [], unsub: null, loaded: false, error: null, query: '', actor: '', group: 'all', fetching: false, fetchedAt: 0, latest: null };
  const columns = cfg.columns;

  function skeleton() {
    els.body.innerHTML = Array.from({ length: 5 }, () =>
      `<tr class="skeleton-row">${Array.from({ length: columns }, () => '<td><div class="skeleton-bar"></div></td>').join('')}</tr>`).join('');
  }

  function filtered() {
    const matches = studentSearch(view.query);
    const isIdKey = key => /(Id|Ids|Uid)$/.test(key);
    return view.rows.filter(row => {
      if (view.actor && row.actorEmail !== view.actor) return false;
      if (view.group !== 'all' && (cfg.actions[row.action]?.group) !== view.group) return false;
      const ids = [row.actorUid];
      const details = JSON.stringify(row.details || {}, (key, value) => {
        if (!isIdKey(key)) return value;
        ids.push(value);
        return undefined;
      });
      const emails = [row.actorEmail, ...(details.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) || [])];
      return matches(emails, [row.actorName, row.target, cfg.actions[row.action]?.label, details], ids);
    });
  }

  function refreshActorOptions() {
    const emails = [...new Set(view.rows.map(r => r.actorEmail).filter(Boolean))].sort();
    const previous = view.actor;
    els.admin.innerHTML = '<option value="">All admins</option>'
      + emails.map(e => `<option value="${escapeHtml(e)}">${escapeHtml(e)}</option>`).join('');
    els.admin.value = emails.includes(previous) ? previous : '';
    view.actor = els.admin.value;
  }

  function render() {
    if (view.error) {
      const denied = view.error.code === 'permission-denied';
      els.body.innerHTML = `<tr><td colspan="${columns}" class="empty-cell">${denied
        ? 'Access to the activity log was denied. Deploy the latest firestore.rules, then sign out and back in.'
        : `The activity log could not be loaded (${escapeHtml(view.error.code || 'error')}).`}</td></tr>`;
      els.count.textContent = '';
      return;
    }
    if (!view.loaded) { skeleton(); return; }
    const matched = filtered();
    const rows = cfg.collapse ? cfg.collapse(matched) : matched;
    els.count.textContent = cfg.collapse
      ? `${rows.length} activit${rows.length === 1 ? 'y' : 'ies'}`
      : `${rows.length} of ${view.rows.length} entr${view.rows.length === 1 ? 'y' : 'ies'}`;
    if (!rows.length) {
      els.body.innerHTML = `<tr><td colspan="${columns}" class="empty-cell">${view.rows.length
        ? 'No entries match your filters.' : 'No activity recorded yet. New actions will appear here instantly.'}</td></tr>`;
      return;
    }
    els.body.innerHTML = rows.map(row => {
      const meta = cfg.actions[row.action] || { label: row.action, cls: 'rename' };
      if (cfg.rowHtml) return cfg.rowHtml(row, meta);
      return `<tr>
        <td class="t-time">${logTimeHtml(row)}</td>
        <td>${logActorHtml(row)}</td>
        <td><span class="act-badge ${meta.cls}">${escapeHtml(meta.label)}</span></td>
        ${cfg.cells(row)}
      </tr>`;
    }).join('');
  }

  const toRow = docSnap => {
    const data = docSnap.data({ serverTimestamps: 'estimate' });
    return { id: docSnap.id, ...data, date: data.createdAt?.toDate ? data.createdAt.toDate() : null };
  };

  view.start = function start() {
    if (view.fetching) return;
    if (view.loaded && Date.now() - view.fetchedAt < LOG_REFETCH_MS) return;
    view.fetching = true;
    if (!view.loaded) { view.error = null; render(); }
    const base = [collection(db, cfg.collection)];
    const request = view.loaded && view.latest
      ? query(...base, where('createdAt', '>', view.latest), orderBy('createdAt', 'desc'), limit(LOG_PAGE_SIZE))
      : query(...base, orderBy('createdAt', 'desc'), limit(LOG_PAGE_SIZE));
    getDocs(request).then(snap => {
      const fresh = snap.docs.map(toRow);
      const known = new Set(view.rows.map(row => row.id));
      view.rows = [...fresh.filter(row => !known.has(row.id)), ...view.rows].slice(0, LOG_MAX_ROWS);
      const newest = snap.docs[0]?.data()?.createdAt;
      if (newest?.toMillis) view.latest = newest;
      view.loaded = true; view.error = null; view.fetchedAt = Date.now();
      refreshActorOptions();
      render();
    }).catch(err => {
      console.error(`Could not load ${cfg.collection}:`, err);
      if (!view.loaded) { view.error = err; render(); }
    }).finally(() => { view.fetching = false; });
  };

  view.stop = function stop() {
    view.rows = []; view.loaded = false; view.error = null; view.latest = null; view.fetchedAt = 0;
    els.body.innerHTML = '';
    els.count.textContent = '';
  };

  view.setGroup = group => { view.group = group; render(); };
  view.render = render;

  els.search.addEventListener('input', () => { view.query = els.search.value; render(); });
  els.admin.addEventListener('change', () => { view.actor = els.admin.value; render(); });
  // Refresh the "x minutes ago" labels without refetching anything.
  setInterval(() => { if (view.loaded && els.body.offsetParent !== null) render(); }, 60000);

  els.exportBtn.addEventListener('click', () => {
    const rows = filtered();
    if (!rows.length) { toast('Nothing to export', true); return; }
    const cell = value => {
      let text = String(value ?? '');
      if (/^[=+@\-\t\r]/.test(text)) text = `'${text}`; // neutralise spreadsheet formulas
      return `"${text.replace(/"/g, '""')}"`;
    };
    const header = ['time_hkt', 'admin_email', 'admin_name', 'admin_uid', 'action', 'item', 'details'];
    const lines = rows.map(row => [
      row.date ? formatHKTTime(row.date) : '', row.actorEmail, row.actorName || '', row.actorUid,
      cfg.actions[row.action]?.label || row.action, row.target || '', JSON.stringify(row.details || {})
    ].map(cell).join(','));
    const csv = [header.join(','), ...lines].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${cfg.fileName}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });

  return view;
}

const feedbackLogView = createLogView({
  collection: 'feedbackAdminLogs', actions: FEEDBACK_ACTIONS, cells: feedbackLogCells, columns: 4,
  bodyId: 'fblog-body', countId: 'fblog-count', searchId: 'fblog-search', adminId: 'fblog-admin', exportId: 'fblog-export',
  fileName: 'aurora-feedback-activity-log'
});
const photoLogView = createLogView({
  collection: 'photoAdminLogs', actions: PHOTO_ACTIONS, rowHtml: photoLogRowHtml, collapse: collapsePhotoLogs, columns: 3,
  bodyId: 'plog-body', countId: 'plog-count', searchId: 'plog-search', adminId: 'plog-admin', exportId: 'plog-export',
  fileName: 'aurora-photo-activity-log'
});

const adminAccessLogView = createLogView({
  collection: 'adminAccessLogs', actions: ADMIN_ACCESS_ACTIONS, cells: adminAccessLogCells, columns: 4,
  bodyId: 'alog-body', countId: 'alog-count', searchId: 'alog-search', adminId: 'alog-admin', exportId: 'alog-export',
  fileName: 'aurora-admin-activity-log'
});

const adminsLogsPane = $id('admins-logs-pane');
const photosLogsPane = $id('photos-logs-pane');

function bindSubtabs(buttons, panes, onOpen) {
  const entries = Object.entries(buttons);
  entries.forEach(([name, btn]) => btn.addEventListener('click', () => {
    entries.forEach(([n, b]) => {
      const on = n === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      panes[n].classList.toggle('hidden', !on);
    });
    if (onOpen) onOpen(name);
  }));
}
bindSubtabs(
  { inbox: $id('fb-subtab-inbox'), logs: $id('fb-subtab-logs') },
  { inbox: $id('fb-inbox-pane'), logs: $id('fb-logs-pane') },
  name => { if (name === 'logs') feedbackLogView.start(); }
);
bindSubtabs(
  { list: $id('admins-subtab-list'), logs: $id('admins-subtab-logs') },
  { list: $id('admins-list-pane'), logs: adminsLogsPane },
  name => { if (name === 'logs') adminAccessLogView.start(); }
);
bindSubtabs(
  { library: $id('photos-subtab-library'), logs: $id('photos-subtab-logs') },
  { library: $id('photos-library-pane'), logs: photosLogsPane },
  name => { if (name === 'logs') photoLogView.start(); }
);
$id('plog-filters').addEventListener('click', e => {
  const btn = e.target.closest('[data-pa]');
  if (!btn) return;
  $id('plog-filters').querySelectorAll('.dest-btn').forEach(b => b.classList.toggle('active', b === btn));
  photoLogView.setGroup(btn.getAttribute('data-pa'));
});

  function stop() {
    feedbackLogView.stop();
    photoLogView.stop();
    adminAccessLogView.stop();
  }

  function refreshAfterRosterChange() {
    [feedbackLogView, photoLogView, adminAccessLogView].forEach(view => { if (view.loaded) view.render(); });
  }

  return {
    addAdminLog, feedbackLogView, photoLogView, adminAccessLogView, adminsLogsPane,
    stop, refreshAfterRosterChange
  };
}
