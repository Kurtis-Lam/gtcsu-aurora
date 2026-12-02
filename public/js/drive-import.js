import { DRIVE_CLIENT_ID, DRIVE_API_KEY, DRIVE_APP_ID } from './drive-config.js';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const SCHOOL_DOMAIN = 'gtcollege.edu.hk';
const MAX_PHOTOS = 500;
const MAX_FOLDERS = 100;
const MAX_DEPTH = 6;
const WORKERS = 3;
const STRIP_SIZE = 10;

const ICON_DRIVE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M8 3h8l6 10.5-4 7H6l-4-7L8 3z"/><path d="M8 3l8 13.5M16 3l-8 13.5M2 13.5h20" opacity=".55"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 52 52" width="64" height="64" aria-hidden="true"><circle class="di-check-ring" cx="26" cy="26" r="23" fill="none" stroke="currentColor" stroke-width="3"/><path class="di-check-tick" d="M15 27l8 8 14-16" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ICON_WARN = '<svg viewBox="0 0 52 52" width="64" height="64" aria-hidden="true"><circle class="di-check-ring" cx="26" cy="26" r="23" fill="none" stroke="currentColor" stroke-width="3"/><path class="di-check-tick" d="M26 14v15M26 37v1" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></svg>';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
function fmtBytes(n) {
  if (!isFinite(n) || n <= 0) return '0 KB';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  const units = ['MB', 'GB'];
  let v = n / 1024 / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}
function fmtEta(s) {
  if (!isFinite(s)) return '—';
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
function cleanName(raw) {
  const name = String(raw ?? '').replace(/\//g, '-').replace(/\s+/g, ' ').trim().slice(0, 80).trim();
  return name || 'Untitled';
}

class DriveAuthError extends Error {}
class CancelError extends Error {}

let hooks = null;
let overlay = null;
let box = null;
let view = '';
let token = null;
let tokenExp = 0;
let scanAbort = null;
let session = null;
let ui = null;

const scriptCache = new Map();
function loadScript(src) {
  if (!scriptCache.has(src)) {
    scriptCache.set(src, new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => { scriptCache.delete(src); reject(new Error('Could not load Google scripts. Check your connection or ad blocker.')); };
      document.head.appendChild(s);
    }));
  }
  return scriptCache.get(src);
}

let pickerReady = null;
function ensureGoogle() {
  if (!pickerReady) {
    pickerReady = (async () => {
      await Promise.all([
        loadScript('https://accounts.google.com/gsi/client'),
        loadScript('https://apis.google.com/js/api.js')
      ]);
      await new Promise((resolve, reject) => {
        window.gapi.load('picker', { callback: resolve, onerror: () => reject(new Error('Google Picker failed to load.')), timeout: 10000, ontimeout: () => reject(new Error('Google Picker timed out.')) });
      });
    })().catch(err => { pickerReady = null; throw err; });
  }
  return pickerReady;
}

const isConfigured = () => !!(String(DRIVE_CLIENT_ID).trim() && String(DRIVE_API_KEY).trim());

async function verifySchoolDriveAccount(accessToken) {
  let email = '';
  try {
    const res = await fetch(`${DRIVE_API}/about?fields=user(emailAddress)`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (res.ok) email = String((await res.json())?.user?.emailAddress || '').toLowerCase();
  } catch (e) {}
  if (!email.endsWith(`@${SCHOOL_DOMAIN}`)) {
    throw new Error(`Only @${SCHOOL_DOMAIN} Google accounts can import from Drive. Sign in with your school account and try again.`);
  }
}

function requestToken() {
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: DRIVE_CLIENT_ID,
      scope: DRIVE_SCOPE,
      hd: SCHOOL_DOMAIN,
      login_hint: hooks.getUserEmail() || undefined,
      callback: r => {
        if (r.error) return reject(new Error(r.error_description || r.error));
        if (!window.google.accounts.oauth2.hasGrantedAllScopes(r, DRIVE_SCOPE)) {
          return reject(new Error('Google Drive access was not granted. Tick the Drive permission and try again.'));
        }
        verifySchoolDriveAccount(r.access_token).then(() => {
          token = r.access_token;
          tokenExp = Date.now() + Math.max(60, Number(r.expires_in || 3600) - 120) * 1000;
          resolve(token);
        }, err => {
          window.google.accounts.oauth2.revoke(r.access_token, () => {});
          reject(err);
        });
      },
      error_callback: e => {
        if (e?.type === 'popup_closed') return reject(new CancelError('closed'));
        if (e?.type === 'popup_failed_to_open') return reject(new Error('Your browser blocked the Google sign-in popup. Allow popups for this site and try again.'));
        reject(new Error(e?.message || 'Google sign-in failed.'));
      }
    });
    client.requestAccessToken();
  });
}
const ensureToken = () => (token && Date.now() < tokenExp ? Promise.resolve(token) : requestToken());

function pickFolder() {
  return new Promise(resolve => {
    const g = window.google.picker;
    const makeView = () => new g.DocsView(g.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setMimeTypes(FOLDER_MIME);
    const mine = makeView().setEnableDrives(true);
    const shared = makeView().setOwnedByMe(false);
    const builder = new g.PickerBuilder()
      .setOAuthToken(token)
      .setDeveloperKey(DRIVE_API_KEY)
      .setTitle('Choose a folder to import')
      .addView(mine)
      .addView(shared)
      .enableFeature(g.Feature.SUPPORT_DRIVES)
      .setCallback(data => {
        if (data.action === g.Action.PICKED) {
          const d = data.docs[0];
          resolve({ id: d.id, name: d.name });
        } else if (data.action === g.Action.CANCEL) resolve(null);
      });
    if (String(DRIVE_APP_ID).trim()) builder.setAppId(String(DRIVE_APP_ID).trim());
    builder.build().setVisible(true);
  });
}

async function driveFetch(url, { signal, tries = 5 } = {}) {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new CancelError('Cancelled');
    let res;
    try {
      res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal });
    } catch (err) {
      if (signal?.aborted) throw new CancelError('Cancelled');
      if (attempt >= tries - 1) throw new Error('Network error while talking to Google Drive.');
      await sleep(800 * 2 ** attempt);
      continue;
    }
    if (res.ok) return res;
    if (res.status === 401) throw new DriveAuthError('Your Google Drive session expired.');
    let retriable = res.status === 429 || res.status >= 500;
    if (res.status === 403) retriable = /rate|quota/i.test(await res.clone().text().catch(() => ''));
    if (retriable && attempt < tries - 1) {
      await sleep(Math.min(8000, 800 * 2 ** attempt) + Math.random() * 300);
      continue;
    }
    if (res.status === 403) throw new Error('Google Drive denied access to this item.');
    if (res.status === 404) throw new Error('This item was not found in Google Drive.');
    throw new Error(`Google Drive error (${res.status}).`);
  }
}

async function scanFolder(root, signal, onTick) {
  const stats = { folders: 1, photos: 0, bytes: 0, unsupported: 0, tooLarge: 0 };
  async function walk(id, name, depth) {
    const node = { driveId: id, name, images: [], children: [] };
    let pageToken = '';
    do {
      const u = new URL(`${DRIVE_API}/files`);
      u.searchParams.set('q', `'${id.replace(/'/g, "\\'")}' in parents and trashed = false`);
      u.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,size)');
      u.searchParams.set('pageSize', '1000');
      u.searchParams.set('orderBy', 'name_natural');
      u.searchParams.set('supportsAllDrives', 'true');
      u.searchParams.set('includeItemsFromAllDrives', 'true');
      if (pageToken) u.searchParams.set('pageToken', pageToken);
      const data = await (await driveFetch(u.toString(), { signal })).json();
      for (const f of data.files || []) {
        if (f.mimeType === FOLDER_MIME) {
          if (depth >= MAX_DEPTH) { stats.unsupported++; continue; }
          stats.folders++;
          if (stats.folders > MAX_FOLDERS) throw new Error(`This folder has more than ${MAX_FOLDERS} subfolders. Pick a smaller folder.`);
          node.children.push(await walk(f.id, f.name, depth + 1));
        } else if (IMAGE_TYPES.has(f.mimeType)) {
          const size = Number(f.size) || 0;
          if (size > hooks.maxBytes) { stats.tooLarge++; continue; }
          stats.photos++;
          if (stats.photos > MAX_PHOTOS) throw new Error(`This folder has more than ${MAX_PHOTOS} photos. Pick a smaller folder or import it in parts.`);
          stats.bytes += size;
          node.images.push({ id: f.id, name: f.name, mimeType: f.mimeType, size });
        } else stats.unsupported++;
        onTick(stats);
      }
      pageToken = data.nextPageToken || '';
    } while (pageToken);
    return node;
  }
  const tree = prune(await walk(root.id, root.name, 0));
  return { tree, stats };
}

function prune(node) {
  node.children = node.children.map(prune).filter(Boolean);
  node.total = node.images.length + node.children.reduce((n, c) => n + c.total, 0);
  return node.total ? node : null;
}

function flatten(node, parent = null, out = []) {
  node.key = out.length;
  node.parentKey = parent ? parent.key : null;
  node.relPath = parent ? `${parent.relPath}/${node.siteName}` : '';
  out.push(node);
  node.children.forEach(c => flatten(c, node, out));
  return out;
}

function assignSiteNames(node) {
  const used = new Set();
  node.children.forEach(child => {
    let base = cleanName(child.name), name = base, n = 2;
    while (used.has(name.toLowerCase())) { name = `${base.slice(0, 74)} (${n++})`; }
    used.add(name.toLowerCase());
    child.siteName = name;
    assignSiteNames(child);
  });
}

function setView(name, html) {
  view = name;
  box.innerHTML = html;
}
function openOverlay() { overlay.classList.remove('hidden'); }
function closeOverlay() {
  overlay.classList.add('hidden');
  box.innerHTML = '';
  view = '';
}

function dismiss() {
  if (view === 'scan') { scanAbort?.abort(); return; }
  if (view === 'review' || view === 'error' || view === 'empty') closeOverlay();
  else if (view === 'result') finishAndClose();
}

async function onLaunch(e) {
  if (hooks.isBusy()) { hooks.toast('Please wait for the current upload to finish', true); return; }
  if (!isConfigured()) {
    hooks.alert('Add your Google OAuth client ID and API key to public/js/drive-config.js and redeploy. The one-time setup steps are in the commit notes.', 'Google Drive isn\u2019t set up yet');
    return;
  }
  const btn = e.currentTarget;
  btn.disabled = true;
  try { await chooseAndRun(); } finally { btn.disabled = false; }
}

async function chooseAndRun() {
  try {
    await ensureGoogle();
    await ensureToken();
    const picked = await pickFolder();
    if (!picked) return;
    await runFlow(picked);
  } catch (err) {
    if (err instanceof CancelError) return;
    hooks.alert(err.message || String(err), 'Couldn\u2019t open Google Drive');
  }
}

async function runFlow(picked) {
  openOverlay();
  setView('scan', `
    <div class="di-center">
      <div class="di-spinner" aria-hidden="true"></div>
      <div class="di-title">Looking inside \u201C${esc(picked.name)}\u201D\u2026</div>
      <div class="di-sub" id="di-scan-text">Opening the folder</div>
      <div class="di-actions"><button type="button" class="btn btn-ghost" id="di-cancel">Cancel</button></div>
    </div>`);
  scanAbort = new AbortController();
  box.querySelector('#di-cancel').addEventListener('click', () => scanAbort.abort());
  const textEl = box.querySelector('#di-scan-text');
  try {
    const { tree, stats } = await scanFolder(picked, scanAbort.signal, s => {
      textEl.textContent = `${plural(s.photos, 'photo')} in ${plural(s.folders, 'folder')} so far`;
    });
    if (!tree) {
      setView('empty', `
        <div class="di-center">
          <div class="di-title">No photos found</div>
          <div class="di-sub">\u201C${esc(picked.name)}\u201D has no JPG, PNG or WebP photos under ${fmtBytes(hooks.maxBytes)}.</div>
          <div class="di-actions">
            <button type="button" class="btn btn-ghost" id="di-close">Close</button>
            <button type="button" class="btn btn-publish" id="di-again">Choose another folder</button>
          </div>
        </div>`);
      box.querySelector('#di-close').addEventListener('click', closeOverlay);
      box.querySelector('#di-again').addEventListener('click', () => { closeOverlay(); chooseAndRun(); });
      return;
    }
    showReview(picked, tree, stats);
  } catch (err) {
    if (err instanceof CancelError || scanAbort.signal.aborted) { closeOverlay(); return; }
    if (err instanceof DriveAuthError) token = null;
    setView('error', `
      <div class="di-center">
        <div class="di-title">Couldn\u2019t read that folder</div>
        <div class="di-sub">${esc(err.message || String(err))}</div>
        <div class="di-actions"><button type="button" class="btn btn-publish" id="di-close">Close</button></div>
      </div>`);
    box.querySelector('#di-close').addEventListener('click', closeOverlay);
  }
}

function showReview(picked, tree, stats) {
  const folders = hooks.getFolders();
  const sorted = [...folders].sort((a, b) => String(a.path).localeCompare(String(b.path), undefined, { numeric: true, sensitivity: 'base' }));
  const parentOptions = ['<option value="">Top level</option>']
    .concat(sorted.map(f => `<option value="${esc(f.id)}">${esc(f.path)}</option>`)).join('');
  tree.siteName = cleanName(picked.name);
  assignSiteNames(tree);
  const subs = flatten(tree).slice(1);
  const subRows = subs.slice(0, 6).map(n => `<li><span>${esc(n.relPath)}</span><em>${plural(n.total, 'photo')}</em></li>`).join('');
  const subMore = subs.length > 6 ? `<li class="di-more">+ ${plural(subs.length - 6, 'more subfolder')}</li>` : '';
  const notes = [];
  if (stats.unsupported) notes.push(`${plural(stats.unsupported, 'file')} skipped (not JPG, PNG or WebP)`);
  if (stats.tooLarge) notes.push(`${plural(stats.tooLarge, 'photo')} skipped (over ${fmtBytes(hooks.maxBytes)})`);

  setView('review', `
    <div class="di-head">
      <div class="di-badge">${ICON_DRIVE}</div>
      <div><div class="di-title">Import from Google Drive</div><div class="di-sub">Source: \u201C${esc(picked.name)}\u201D</div></div>
    </div>
    <div class="di-chips">
      <span class="di-chip"><b>${tree.total}</b> photos</span>
      <span class="di-chip"><b>${subs.length}</b> ${subs.length === 1 ? 'subfolder' : 'subfolders'}</span>
      <span class="di-chip"><b>${fmtBytes(stats.bytes)}</b> total</span>
    </div>
    <label class="di-label" for="di-name">Folder name on the website</label>
    <input id="di-name" class="input-text" maxlength="80" autocomplete="off" spellcheck="false" value="${esc(tree.siteName)}">
    <label class="di-label" for="di-parent">Create it inside</label>
    <select id="di-parent" class="select-input">${parentOptions}</select>
    <div class="di-path" id="di-path"></div>
    <div class="di-error" id="di-error" role="alert"></div>
    ${subs.length ? `<ul class="di-tree">${subRows}${subMore}</ul>` : ''}
    ${notes.length ? `<div class="di-note">${notes.map(esc).join('<br>')}</div>` : ''}
    <div class="di-actions">
      <button type="button" class="btn btn-ghost" id="di-cancel">Cancel</button>
      <button type="button" class="btn btn-ghost" id="di-again">Choose another</button>
      <button type="button" class="btn btn-publish" id="di-start">Import ${plural(tree.total, 'photo')}</button>
    </div>`);

  const nameEl = box.querySelector('#di-name');
  const parentEl = box.querySelector('#di-parent');
  const pathEl = box.querySelector('#di-path');
  const errEl = box.querySelector('#di-error');
  const startBtn = box.querySelector('#di-start');

  function validate() {
    const raw = nameEl.value.trim();
    const parentId = parentEl.value || null;
    const parent = folders.find(f => f.id === parentId);
    let error = '';
    if (!raw) error = 'Enter a folder name.';
    else if (raw.includes('/')) error = 'Folder names cannot contain \u201C/\u201D.';
    else if (raw.length > 80) error = 'Folder names can be at most 80 characters.';
    else if (folders.some(f => (f.parentId || null) === parentId && f.name.toLowerCase() === raw.toLowerCase())) error = 'A folder with that name already exists there.';
    errEl.textContent = error;
    pathEl.innerHTML = raw ? `Will be created as <b>${esc(parent ? `${parent.path}/${raw}` : raw)}</b>` : '';
    nameEl.classList.toggle('di-invalid', !!error);
    startBtn.disabled = !!error;
    return error ? null : { name: raw, parentId };
  }
  nameEl.addEventListener('input', validate);
  parentEl.addEventListener('change', validate);
  nameEl.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); startBtn.click(); } });
  box.querySelector('#di-cancel').addEventListener('click', closeOverlay);
  box.querySelector('#di-again').addEventListener('click', () => { closeOverlay(); chooseAndRun(); });
  startBtn.addEventListener('click', () => {
    const v = validate();
    if (!v) return;
    tree.siteName = v.name;
    startImport(v.name, v.parentId, tree);
  });
  validate();
  nameEl.focus();
  nameEl.select();
}

function buildProgressView(rootName, total) {
  setView('run', `
    <div class="di-run">
      <div class="di-run-top">
        <div class="di-ring" id="di-ring" style="--p:0"><span id="di-pct">0</span><small>%</small></div>
        <div class="di-run-text">
          <div class="di-title"><span class="di-live" aria-hidden="true"></span><span id="di-head">Creating folders\u2026</span></div>
          <div class="di-sub">Importing \u201C${esc(rootName)}\u201D</div>
        </div>
      </div>
      <div class="di-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" id="di-bar"><div class="di-bar-fill" id="di-fill"></div></div>
      <div class="di-stats">
        <div><b id="di-st-done">0 / ${total}</b><span>photos</span></div>
        <div><b id="di-st-speed">\u2014</b><span>speed</span></div>
        <div><b id="di-st-eta">\u2014</b><span>left</span></div>
        <div><b id="di-st-fail">0</b><span>failed</span></div>
      </div>
      <div class="di-active" id="di-active"></div>
      <div class="di-strip" id="di-strip" aria-hidden="true"></div>
      <div class="di-actions"><button type="button" class="btn btn-ghost" id="di-stop">Stop</button></div>
    </div>`);
  ui = {
    ring: box.querySelector('#di-ring'), pct: box.querySelector('#di-pct'), head: box.querySelector('#di-head'),
    fill: box.querySelector('#di-fill'), bar: box.querySelector('#di-bar'),
    done: box.querySelector('#di-st-done'), speedEl: box.querySelector('#di-st-speed'),
    etaEl: box.querySelector('#di-st-eta'), fail: box.querySelector('#di-st-fail'),
    active: box.querySelector('#di-active'), strip: box.querySelector('#di-strip'), stop: box.querySelector('#di-stop'),
    rows: new Map(), thumbs: [], shown: 0, samples: [], rate: 0, raf: 0, running: false
  };
  ui.stop.addEventListener('click', () => {
    if (!session) return;
    session.cancelled = true;
    session.abort.abort();
    ui.stop.disabled = true;
    ui.head.textContent = 'Stopping after the current photos\u2026';
  });
}

const beforeUnload = e => { e.preventDefault(); e.returnValue = ''; };

async function startImport(rootName, parentId, tree) {
  hooks.setBusy(true);
  window.addEventListener('beforeunload', beforeUnload);
  const flat = flatten(tree);
  buildProgressView(rootName, tree.total);
  session = { rootName, tree, jobs: [], rootFolder: null, cancelled: false, authFailed: false, abort: new AbortController() };
  try {
    const items = flat.map(n => ({ key: n.key, name: n.siteName, parentKey: n.parentKey }));
    const made = await hooks.createFolderTree(items, parentId);
    session.rootFolder = made.get(0);
    flat.forEach(n => n.images.forEach(meta => session.jobs.push({
      meta, size: meta.size || 1, folder: made.get(n.key), status: 'pending', phase: '', dl: 0, ul: 0, error: ''
    })));
  } catch (err) {
    hooks.setBusy(false);
    window.removeEventListener('beforeunload', beforeUnload);
    setView('error', `
      <div class="di-center">
        <div class="di-title">Couldn\u2019t create the folders</div>
        <div class="di-sub">${esc(err.message || String(err))}</div>
        <div class="di-actions"><button type="button" class="btn btn-publish" id="di-close">Close</button></div>
      </div>`);
    box.querySelector('#di-close').addEventListener('click', closeOverlay);
    return;
  }
  hooks.showFolder(session.rootFolder.id);
  await runJobs();
}

async function downloadImage(job, signal) {
  const url = `${DRIVE_API}/files/${encodeURIComponent(job.meta.id)}?alt=media&supportsAllDrives=true`;
  const res = await driveFetch(url, { signal });
  if (!res.body || !res.body.getReader) {
    const blob = await res.blob();
    job.dl = job.size;
    return blob;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      job.dl = Math.min(job.size, got);
    }
  } catch (err) {
    if (signal.aborted) throw new CancelError('Cancelled');
    throw new Error('Download from Google Drive was interrupted.');
  }
  return new Blob(chunks, { type: job.meta.mimeType });
}

const PHASE_LABEL = { download: 'Downloading from Drive', upload: 'Uploading to the gallery', save: 'Saving' };

function addActiveRow(job) {
  const el = document.createElement('div');
  el.className = 'di-active-row';
  el.innerHTML = `<div class="di-active-name"></div><div class="di-active-phase"></div><div class="di-mini"><div class="di-mini-fill"></div></div>`;
  el.querySelector('.di-active-name').textContent = job.meta.name;
  ui.active.appendChild(el);
  ui.rows.set(job, el);
}
function removeActiveRow(job) {
  const el = ui.rows.get(job);
  if (el) { el.remove(); ui.rows.delete(job); }
}
function addThumb(file) {
  if (!ui || !ui.strip) return;
  const url = URL.createObjectURL(file);
  const wrap = document.createElement('div');
  wrap.className = 'di-thumb';
  const img = new Image();
  img.decoding = 'async';
  img.alt = '';
  img.src = url;
  wrap.appendChild(img);
  ui.strip.prepend(wrap);
  ui.thumbs.unshift({ el: wrap, url });
  while (ui.thumbs.length > STRIP_SIZE) {
    const old = ui.thumbs.pop();
    old.el.remove();
    URL.revokeObjectURL(old.url);
  }
}
function clearThumbs() {
  if (!ui) return;
  ui.thumbs.forEach(t => URL.revokeObjectURL(t.url));
  ui.thumbs = [];
}

async function processJob(job) {
  job.status = 'active';
  job.phase = 'download';
  addActiveRow(job);
  try {
    const blob = await downloadImage(job, session.abort.signal);
    if (blob.size > hooks.maxBytes) throw new Error(`Larger than ${fmtBytes(hooks.maxBytes)}`);
    const file = new File([blob], job.meta.name, { type: job.meta.mimeType });
    job.dl = job.size;
    job.phase = 'upload';
    await hooks.uploadPhoto(file, job.folder, pct => {
      job.ul = Math.min(1, pct / 100);
      if (pct >= 100) job.phase = 'save';
    });
    job.status = 'done';
    job.ul = 1;
    session.doneCount = (session.doneCount || 0) + 1;
    addThumb(file);
  } catch (err) {
    job.dl = 0;
    job.ul = 0;
    if (err instanceof CancelError || session.abort.signal.aborted) job.status = 'pending';
    else if (err instanceof DriveAuthError) { session.authFailed = true; token = null; job.status = 'failed'; job.error = err.message; }
    else { job.status = 'failed'; job.error = err.message || 'Failed'; }
  } finally {
    removeActiveRow(job);
  }
}

function computeUnits() {
  let done = 0, total = 0;
  for (const j of session.jobs) {
    total += j.size * 2;
    done += (j.status === 'done' || j.status === 'failed') ? j.size * 2 : j.dl + j.ul * j.size;
  }
  return { done, total };
}

function tick(now) {
  if (!ui || !ui.running) return;
  const { done, total } = computeUnits();
  const target = total ? done / total : 1;
  ui.shown += (target - ui.shown) * 0.14;
  if (Math.abs(target - ui.shown) < 0.0005) ui.shown = target;
  const pct = ui.shown * 100;
  ui.fill.style.width = `${pct.toFixed(2)}%`;
  ui.ring.style.setProperty('--p', pct.toFixed(1));
  ui.pct.textContent = target >= 1 && ui.shown >= 0.999 ? '100' : String(Math.min(99, Math.floor(pct)));
  ui.bar.setAttribute('aria-valuenow', String(Math.floor(pct)));

  const finished = session.jobs.filter(j => j.status === 'done' || j.status === 'failed').length;
  const failed = session.jobs.filter(j => j.status === 'failed').length;
  ui.done.textContent = `${finished} / ${session.jobs.length}`;
  ui.fail.textContent = String(failed);
  ui.fail.parentElement.classList.toggle('di-bad', failed > 0);

  const last = ui.samples[ui.samples.length - 1];
  if (!last || now - last.t > 400) {
    ui.samples.push({ t: now, u: done });
    while (ui.samples.length > 2 && now - ui.samples[0].t > 8000) ui.samples.shift();
    const first = ui.samples[0], end = ui.samples[ui.samples.length - 1];
    const span = (end.t - first.t) / 1000;
    if (span >= 1) {
      const inst = (end.u - first.u) / span;
      ui.rate = ui.rate ? ui.rate * 0.7 + inst * 0.3 : inst;
    }
  }
  if (ui.rate > 1024) {
    ui.speedEl.textContent = `${fmtBytes(ui.rate / 2)}/s`;
    ui.etaEl.textContent = fmtEta((total - done) / ui.rate);
  } else {
    ui.speedEl.textContent = '\u2014';
    ui.etaEl.textContent = '\u2014';
  }
  ui.rows.forEach((el, job) => {
    el.querySelector('.di-active-phase').textContent = PHASE_LABEL[job.phase] || '';
    el.querySelector('.di-mini-fill').style.width = `${Math.min(100, ((job.dl + job.ul * job.size) / (job.size * 2)) * 100).toFixed(1)}%`;
  });
  ui.raf = requestAnimationFrame(tick);
}

async function runJobs() {
  session.cancelled = false;
  session.authFailed = false;
  session.abort = new AbortController();
  const queue = session.jobs.filter(j => j.status !== 'done');
  queue.forEach(j => { j.status = 'pending'; j.error = ''; j.dl = 0; j.ul = 0; });
  ui.stop.disabled = false;
  ui.head.textContent = 'Copying photos from Drive\u2026';
  ui.running = true;
  ui.samples = [];
  ui.rate = 0;
  ui.raf = requestAnimationFrame(tick);
  let next = 0;
  async function worker() {
    while (!session.cancelled && !session.authFailed) {
      const job = queue[next++];
      if (!job) return;
      await processJob(job);
    }
  }
  await Promise.all(Array.from({ length: WORKERS }, worker));
  ui.running = false;
  cancelAnimationFrame(ui.raf);
  const { done, total } = computeUnits();
  ui.fill.style.width = `${total ? (done / total) * 100 : 100}%`;
  hooks.setBusy(false);
  window.removeEventListener('beforeunload', beforeUnload);
  showResult();
}

function showResult() {
  clearThumbs();
  const jobs = session.jobs;
  const ok = jobs.filter(j => j.status === 'done').length;
  const failed = jobs.filter(j => j.status === 'failed');
  const left = jobs.length - ok;
  const allGood = ok === jobs.length;
  const title = allGood ? 'Import complete'
    : session.authFailed ? 'Google Drive session expired'
    : session.cancelled ? 'Import stopped'
    : 'Finished with some problems';
  const failRows = failed.slice(0, 5).map(j => `<li><span>${esc(j.meta.name)}</span><em>${esc(j.error)}</em></li>`).join('');
  const failMore = failed.length > 5 ? `<li class="di-more">+ ${plural(failed.length - 5, 'more failure')}</li>` : '';
  setView('result', `
    <div class="di-center di-result ${allGood ? 'ok' : 'warn'}">
      <div class="di-check">${allGood ? ICON_CHECK : ICON_WARN}</div>
      <div class="di-title">${esc(title)}</div>
      <div class="di-sub">${plural(ok, 'photo')} imported into \u201C${esc(session.rootFolder.path)}\u201D${allGood ? '' : ` \u00B7 ${left} left`}</div>
      ${failed.length ? `<ul class="di-tree di-fails">${failRows}${failMore}</ul>` : ''}
      <div class="di-actions">
        ${allGood ? '' : `<button type="button" class="btn btn-ghost" id="di-resume">${session.authFailed ? 'Sign in again & continue' : `Continue (${left} left)`}</button>`}
        <button type="button" class="btn btn-publish" id="di-done">${allGood ? 'View photos' : 'Done'}</button>
      </div>
    </div>`);
  box.querySelector('#di-done').addEventListener('click', finishAndClose);
  box.querySelector('#di-resume')?.addEventListener('click', resumeImport);
  if (allGood) hooks.toast(`${plural(ok, 'photo')} imported from Google Drive`);
}

function finishAndClose() {
  closeOverlay();
  if (session?.rootFolder) hooks.showFolder(session.rootFolder.id);
  ui = null;
}

async function resumeImport() {
  const btn = box.querySelector('#di-resume');
  if (btn) btn.disabled = true;
  try {
    await ensureGoogle();
    await ensureToken();
  } catch (err) {
    if (btn) btn.disabled = false;
    if (!(err instanceof CancelError)) hooks.alert(err.message || String(err), 'Couldn\u2019t reconnect to Google Drive');
    return;
  }
  hooks.setBusy(true);
  window.addEventListener('beforeunload', beforeUnload);
  buildProgressView(session.rootName, session.jobs.length);
  await runJobs();
}

export function initDriveImport(h) {
  hooks = h;
  const wrap = document.createElement('div');
  wrap.className = 'di-launch';
  wrap.innerHTML = `<button type="button" class="di-launch-btn" id="drive-import-btn">${ICON_DRIVE}<span>Import a Google Drive folder</span></button><span class="di-launch-hint">Pick a folder, rename it, and bring in every photo inside.</span>`;
  h.anchor.insertAdjacentElement('afterend', wrap);
  const btn = wrap.querySelector('button');
  const warm = () => { if (isConfigured()) ensureGoogle().catch(() => {}); };
  btn.addEventListener('pointerenter', warm, { once: true });
  btn.addEventListener('focus', warm, { once: true });
  btn.addEventListener('click', onLaunch);

  overlay = document.createElement('div');
  overlay.id = 'di-overlay';
  overlay.className = 'modal-overlay hidden';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.innerHTML = '<div class="di-box"></div>';
  box = overlay.firstElementChild;
  document.body.appendChild(overlay);
  overlay.addEventListener('mousedown', e => { if (e.target === overlay && ['review', 'error', 'empty'].includes(view)) dismiss(); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || overlay.classList.contains('hidden')) return;
    if (document.getElementById('ui-dialog') && !document.getElementById('ui-dialog').classList.contains('hidden')) return;
    dismiss();
  });
}