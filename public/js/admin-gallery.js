import {
  collection, updateDoc, doc, getDocs, writeBatch, setDoc, serverTimestamp,
  query, where, limit
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { API_BASE, apiFetch } from './api-config.js';
import { fetchPhotoBlob, formatBytes as formatPhotoBytes } from './photo-loader.js';
import { readCachedThumb, storeCachedThumb, getPhotoCacheGeneration, isPhotoCacheSessionCurrent } from './preload.js';
import { loadGalleryImages, saveGalleryImages, clearGalleryCache } from './gallery-sync.js';
import { initDriveImport } from './drive-import.js';
import { escapeHtml } from './util.js';

/** Owns folder/photo state, upload flows, preview caching and Drive import. */
export function initAdminGallery({
  db, auth, can, addAdminLog, commonFolderPath, toast, uiError, uiAlert,
  uiConfirm, uiPrompt, openDialog
}) {
let photosTabLoaded = false;
/* =========================================================================
   PHOTOS TAB — private Firebase Storage uploads and server-proxied previews
   ========================================================================= */
const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;
const THUMB_MAX_DIMENSION = 480;
const THUMB_QUALITY = 0.78;

function canvasToJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Could not encode thumbnail'))), 'image/jpeg', quality);
  });
}

// Generates a small 480 px JPEG preview for the separate thumbnail object.
// The original photo itself is always uploaded completely uncompressed.
async function buildThumbBlob(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return null;
  }
  try {
    const scale = Math.min(1, THUMB_MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await canvasToJpeg(canvas, THUMB_QUALITY);
  } catch {
    return null;
  } finally {
    bitmap.close?.();
  }
}
let allFolders = [];
let allImages = [];
const UNSORTED = '__unsorted__';   // photos uploaded before folders were required
let selectedFolderId = null;       // folder id, UNSORTED, or null when there are no folders

const folderTreeEl = document.getElementById('folder-tree');
let folderDrag = null;
let swallowFolderClick = false;
const folderCrumbsEl = document.getElementById('folder-crumbs');
const subfolderGridEl = document.getElementById('subfolder-grid');
const photosGridAdminEl = document.getElementById('photos-grid-admin');
const currentFolderTitleEl = document.getElementById('current-folder-title');
const newSubfolderBtn = document.getElementById('new-subfolder-btn');
const newRootFolderBtn = document.getElementById('new-root-folder-btn');
const massRenameBtn = document.getElementById('mass-rename-btn');
const uploadStatusEl = document.getElementById('upload-status');
const dropOverlayEl = document.getElementById('drop-overlay');
const folderThumbPreviewEl = document.getElementById('current-folder-thumb');
const photoSelectBarEl = document.getElementById('photo-select-bar');
const fileInputEl = document.getElementById('upload-file-input');
const uploadProgressListEl = document.getElementById('upload-progress-list');
const folderInputEl = document.getElementById('upload-folder-input');
const zipInputEl = document.getElementById('upload-zip-input');
const folderUploadMenuEl = document.getElementById('folder-upload-menu');
const chooseUploadFolderBtn = document.getElementById('choose-upload-folder');
const chooseUploadZipBtn = document.getElementById('choose-upload-zip');
const uploadActionsEl = document.getElementById('upload-actions');
const uploadPhotosBtn = document.getElementById('act-upload-photos');
const uploadFolderBtn = document.getElementById('act-upload-folder');
const driveBtnEl = document.getElementById('drive-import-btn');
const uploadThumbBtn = document.getElementById('act-upload-thumb');
const uploadThumbLabelEl = document.getElementById('act-upload-thumb-label');
const removeThumbBtn = document.getElementById('act-remove-thumb');
const thumbInputEl = document.getElementById('upload-thumb-input');

async function apiPost(path, payload) {
  const token = await auth.currentUser.getIdToken();
  let res;
  try {
    res = await apiFetch(API_BASE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload || {})
    });
  } catch (cause) {
    const err = new Error('Could not reach the server. Retrying…');
    err.status = 0;
    err.cause = cause;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.retryAfter = Number(res.headers.get('Retry-After')) || 0;
    throw err;
  }
  return data;
}

const adminPhotoObjectUrls = new Map(); // imageId -> object URL, kept across re-renders so thumbnails never refetch
async function loadAdminPhotoImage(imageEl) {
  if (imageEl.dataset.loading === 'true' || imageEl.dataset.loaded === 'true') return;
  const user = auth.currentUser;
  if (!user) return;
  const generation = getPhotoCacheGeneration();
  const imageId = imageEl.dataset.adminPhotoImage;
  const cachedUrl = adminPhotoObjectUrls.get(imageId);
  if (cachedUrl) { imageEl.src = cachedUrl; imageEl.dataset.loaded = 'true'; return; }
  imageEl.dataset.loading = 'true';
  const card = imageEl.closest('.photo-admin-card');
  try {
    let blob = await readCachedThumb(imageId, user.uid);
    if (!isPhotoCacheSessionCurrent(user, generation)) return;
    if (!blob) {
      blob = await fetchPhotoBlob(imageId, 'thumb', () => user.getIdToken(), {
        userKey: user.uid,
        isCancelled: () => !imageEl.isConnected || !isPhotoCacheSessionCurrent(user, generation)
      });
      if (!isPhotoCacheSessionCurrent(user, generation)) return;
      await storeCachedThumb(imageId, blob, generation, user.uid);
    }
    if (!imageEl.isConnected || !isPhotoCacheSessionCurrent(user, generation)) return;
    let objectUrl = adminPhotoObjectUrls.get(imageId);
    if (!objectUrl) {
      objectUrl = URL.createObjectURL(blob);
      adminPhotoObjectUrls.set(imageId, objectUrl);
    }
    imageEl.src = objectUrl;
    imageEl.dataset.loaded = 'true';
    card?.classList.remove('failed');
  } catch {
    if (imageEl.isConnected && isPhotoCacheSessionCurrent(user, generation)) {
      const tries = Number(imageEl.dataset.retries || 0);
      if (tries < 4) {
        imageEl.dataset.retries = String(tries + 1);
        setTimeout(() => {
          if (imageEl.isConnected && imageEl.dataset.loaded !== 'true') loadAdminPhotoImage(imageEl);
        }, 6000 * (tries + 1) + Math.random() * 2000);
      } else {
        card?.classList.add('failed');
      }
    }
  } finally {
    imageEl.dataset.loading = 'false';
  }
}

function observeAdminPhotoImages() {
  const images = photosGridAdminEl.querySelectorAll('img[data-admin-photo-image]:not([data-loaded])');
  if ('IntersectionObserver' in window) {
    adminPhotoObserver = new IntersectionObserver(entries => entries.forEach(entry => {
      if (entry.isIntersecting) { adminPhotoObserver.unobserve(entry.target); loadAdminPhotoImage(entry.target); }
    }), { rootMargin: '300px' });
    images.forEach(image => adminPhotoObserver.observe(image));
  } else images.forEach(loadAdminPhotoImage);
}

async function loadPhotosTabData() {
  folderTreeEl.innerHTML = '<p class="empty-state">Loading folders…</p>';
  try {
    const [foldersSnap, images] = await Promise.all([
      getDocs(collection(db, "galleryFolders")),
      loadGalleryImages(auth.currentUser.uid)
    ]);
    allFolders = foldersSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    allImages = images;
  } catch (err) {
    folderTreeEl.innerHTML = `<p class="empty-state" style="color:var(--aurora-red);">Failed to load: ${escapeHtml(err.message)}</p>`;
    return;
  }
  photosTabLoaded = true;
  refreshPhotosUi();
}

// Local state is the source of truth after the first load; every change updates it
// and repaints immediately, then syncs with Firestore in the background.
let saveGalleryTimer = null;
function saveGalleryImagesSoon() {
  if (saveGalleryTimer) return;
  saveGalleryTimer = setTimeout(() => {
    saveGalleryTimer = null;
    saveGalleryImages(allImages);
  }, 800);
}

let photoCountCache = new Map();
function rebuildPhotoCountCache() {
  const direct = new Map();
  allImages.forEach(img => {
    if (img.thumbnailOnly || !img.folderId) return;
    direct.set(img.folderId, (direct.get(img.folderId) || 0) + 1);
  });
  const byParent = new Map();
  allFolders.forEach(f => {
    const pid = f.parentId || null;
    if (!byParent.has(pid)) byParent.set(pid, []);
    byParent.get(pid).push(f.id);
  });
  const totals = new Map();
  const visiting = new Set();
  const sum = id => {
    if (totals.has(id)) return totals.get(id);
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let total = direct.get(id) || 0;
    const kids = byParent.get(id);
    if (kids) kids.forEach(kid => { total += sum(kid); });
    visiting.delete(id);
    totals.set(id, total);
    return total;
  };
  allFolders.forEach(f => sum(f.id));
  photoCountCache = totals;
}

function refreshPhotosUi({ save = true } = {}) {
  rebuildPhotoCountCache();
  renderFolderTree();
  renderSubfolderBrowser();
  renderPhotosGridAdmin();
  if (save) saveGalleryImagesSoon();
}

// Subfolders: digit-leading names first in numeric order (001, 002, 10), then everything else alphabetically (abc, xyz).
const byName = (a, b) => {
  const na = String(a.name || '').trim();
  const nb = String(b.name || '').trim();
  const aNum = /^\d/.test(na);
  const bNum = /^\d/.test(nb);
  if (aNum !== bNum) return aNum ? -1 : 1;
  return na.localeCompare(nb, undefined, { numeric: true, sensitivity: 'base' })
    || na.localeCompare(nb)
    || (na < nb ? -1 : na > nb ? 1 : 0);
};
// Top-level folders carry an optional numeric `order` (manual); those without one come last, A-Z. Subfolders are always sorted by name.
const folderOrderOf = f => (Number.isFinite(f.order) ? f.order : Infinity);
const byFolderOrder = (a, b) => {
  const oa = folderOrderOf(a), ob = folderOrderOf(b);
  return oa !== ob ? (oa < ob ? -1 : 1) : byName(a, b);
};
function childrenOf(parentId) {
  return allFolders.filter(f => (f.parentId || null) === (parentId || null)).sort(parentId ? byName : byFolderOrder);
}
// Order for a folder about to be added under parentId: after the last one when the siblings are
// already manually ordered, otherwise null (left unordered, so it sorts A-Z like before).
function nextFolderOrder(parentId, pool = allFolders) {
  if (parentId) return null;
  const sibs = pool.filter(f => (f.parentId || null) === (parentId || null));
  if (!sibs.length || sibs.some(f => !Number.isFinite(f.order))) return null;
  return Math.max(...sibs.map(f => f.order)) + 1;
}
function descendantIds(folderId) {
  const ids = [];
  const walk = id => childrenOf(id).forEach(child => { ids.push(child.id); walk(child.id); });
  walk(folderId);
  return ids;
}
const hasUnsortedImages = () => allImages.some(img => !img.folderId);
// null only when there is nothing to show yet (no folders and no unsorted photos).
function ensureValidSelection() {
  const valid = (selectedFolderId === UNSORTED && hasUnsortedImages())
    || allFolders.some(f => f.id === selectedFolderId);
  if (valid) return;
  const first = childrenOf(null)[0];
  selectedFolderId = first ? first.id : (hasUnsortedImages() ? UNSORTED : null);
}

const markedFolderIds = new Set();
let markAnchorId = null;

function folderTrail(folderId) {
  const trail = [];
  for (let f = allFolders.find(x => x.id === folderId); f && !trail.includes(f); f = allFolders.find(x => x.id === f.parentId)) trail.unshift(f);
  return trail;
}

function totalPhotoCount(folderId) {
  return photoCountCache.get(folderId) || 0;
}

const FOLDER_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

function folderCover(folder) {
  if (!folder?.thumbImageId) return null;
  return allImages.find(img => img.id === folder.thumbImageId && img.publicId) || null;
}

function folderThumbHtml(folder) {
  const cover = folderCover(folder);
  if (!cover) return '';
  const cachedUrl = adminPhotoObjectUrls.get(cover.id);
  return `<img data-admin-photo-image="${escapeHtml(cover.id)}" alt="" draggable="false"${cachedUrl ? ` src="${cachedUrl}" data-loaded="true"` : ''}>`;
}

function loadFolderThumbs(container) {
  container.querySelectorAll('img[data-admin-photo-image]:not([data-loaded])').forEach(loadAdminPhotoImage);
}

function renderFolderTree() {
  cancelFolderDrag();
  ensureValidSelection();
  markedFolderIds.forEach(id => { if (!allFolders.some(f => f.id === id)) markedFolderIds.delete(id); });

  const activeRootId = folderTrail(selectedFolderId)[0]?.id;
  const roots = childrenOf(null);
  const rootNodes = roots.map(folder => `
      <div class="folder-node ${activeRootId === folder.id ? 'active' : ''}${markedFolderIds.has(folder.id) ? ' marked' : ''}" data-folder-id="${escapeHtml(folder.id)}" data-parent-id="" title="${escapeHtml(folder.nameZh ? `${folder.name} (${folder.nameZh})` : folder.name)}">
        <span class="folder-grip" aria-hidden="true" title="Drag to reorder">⋮⋮</span>
        <span class="folder-thumb">${folderThumbHtml(folder) || FOLDER_ICON}</span>
        <span class="folder-names">
          <span class="folder-name">${escapeHtml(folder.name)}</span>
          ${folder.nameZh ? `<span class="folder-name-zh">${escapeHtml(folder.nameZh)}</span>` : ''}
        </span>
        <span class="folder-count">${totalPhotoCount(folder.id)}</span>
      </div>`).join('');

  const unsorted = hasUnsortedImages()
    ? `<div class="folder-node ${selectedFolderId === UNSORTED ? 'active' : ''}" data-folder-id="${UNSORTED}"><span class="folder-name">Unsorted</span><span class="folder-count">${allImages.filter(i => !i.folderId).length}</span></div>`
    : '';
  const tree = rootNodes + unsorted;
  folderTreeEl.innerHTML = tree || '<p class="empty-state">No folders yet.<br>Use New Folder to create one.</p>';
  loadFolderThumbs(folderTreeEl);
  loadFolderThumbs(folderThumbPreviewEl);

  renderFolderSelectionBar();

  const activeFolder = allFolders.find(f => f.id === selectedFolderId);
  if (activeFolder) {
    currentFolderTitleEl.textContent = activeFolder.nameZh
      ? `${activeFolder.name} · ${activeFolder.nameZh}`
      : activeFolder.name;
  } else {
    currentFolderTitleEl.textContent = selectedFolderId === UNSORTED ? 'Unsorted' : 'Photos';
  }
  newSubfolderBtn.classList.toggle('hidden', !activeFolder);
  massRenameBtn.classList.toggle('hidden', !activeFolder);
  massRenameBtn.disabled = uploadsRunning;
  document.getElementById('upload-target').classList.toggle('hidden', selectedFolderId === UNSORTED);
  document.getElementById('upload-target-label').textContent = activeFolder ? activeFolder.path : 'Top level';
  uploadActionsEl.classList.toggle('hidden', selectedFolderId === UNSORTED);
  uploadPhotosBtn.classList.toggle('hidden', selectedFolderId === UNSORTED);
  const coverImg = activeFolder ? allImages.find(img => img.id === activeFolder.thumbImageId && img.thumbnailOnly) : null;
  uploadThumbBtn.classList.toggle('hidden', !activeFolder);
  uploadThumbLabelEl.textContent = coverImg ? 'Replace folder thumbnail' : 'Upload folder thumbnail';
  removeThumbBtn.classList.toggle('hidden', !coverImg);
  folderThumbPreviewEl.classList.toggle('hidden', !folderCover(activeFolder));
  folderThumbPreviewEl.innerHTML = folderThumbHtml(activeFolder);
  if (!uploadsRunning) setUploadStatus('');
  [uploadPhotosBtn, uploadFolderBtn, driveBtnEl, chooseUploadFolderBtn, chooseUploadZipBtn, uploadThumbBtn, removeThumbBtn].forEach(b => { b.disabled = uploadsRunning; });
}

function openFolder(folderId) {
  markedFolderIds.clear();
  markAnchorId = null;
  clearPhotoSelection();
  selectedFolderId = folderId;
  photosGridAdminEl.scrollTop = 0;
  refreshPhotosUi({ save: false });
}

function renderSubfolderBrowser() {
  const trail = folderTrail(selectedFolderId);
  const current = trail[trail.length - 1];

  folderCrumbsEl.classList.toggle('hidden', trail.length < 2);
  folderCrumbsEl.innerHTML = trail.length < 2 ? '' : `
    <button type="button" class="nav-btn sm" data-open-folder="${escapeHtml(trail[trail.length - 2].id)}">← Back</button>
    <ol>${trail.map(f => (f === current
    ? `<li aria-current="page" title="${escapeHtml(f.nameZh ? `${f.name} (${f.nameZh})` : f.name)}">${escapeHtml(f.name)}</li>`
    : `<li><button type="button" data-open-folder="${escapeHtml(f.id)}" title="${escapeHtml(f.nameZh ? `${f.name} (${f.nameZh})` : f.name)}">${escapeHtml(f.name)}</button></li>`)).join('')}</ol>`;

  const subfolders = current ? childrenOf(current.id) : [];
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  subfolderGridEl.classList.toggle('hidden', !subfolders.length);
  subfolderGridEl.innerHTML = subfolders.map(folder => {
    const nested = childrenOf(folder.id).length;
    const tip = folder.nameZh ? `${folder.name} (${folder.nameZh})` : folder.name;
    return `
    <button type="button" class="subfolder-card${markedFolderIds.has(folder.id) ? ' marked' : ''}" data-folder-id="${escapeHtml(folder.id)}" data-parent-id="${escapeHtml(folder.parentId)}" title="${escapeHtml(tip)}">
      <span class="subfolder-thumb">${folderThumbHtml(folder) || FOLDER_ICON}</span>
      <span class="subfolder-text">
        <span class="subfolder-name">${escapeHtml(folder.name)}</span>
        ${folder.nameZh ? `<span class="subfolder-name-zh">${escapeHtml(folder.nameZh)}</span>` : ''}
        <span class="subfolder-meta">${plural(totalPhotoCount(folder.id), 'photo')}${nested ? `, ${plural(nested, 'folder')}` : ''}</span>
      </span>
    </button>`;
  }).join('');
  loadFolderThumbs(subfolderGridEl);
}

folderCrumbsEl.addEventListener('click', (e) => {
  const button = e.target.closest('[data-open-folder]');
  if (button) openFolder(button.dataset.openFolder);
});

function handleFolderClick(e) {
  if (swallowFolderClick) { swallowFolderClick = false; return; }
  const node = e.target.closest('[data-folder-id]');
  if (!node) return;
  const id = node.dataset.folderId;
  if (id !== UNSORTED && (e.shiftKey || e.metaKey || e.ctrlKey)) { markFolder(id, e.shiftKey, e.currentTarget); return; }
  openFolder(id);
}
folderTreeEl.addEventListener('click', handleFolderClick);
subfolderGridEl.addEventListener('click', handleFolderClick);

function markFolder(id, range, container) {
  const order = [...container.querySelectorAll('[data-folder-id]')].map(n => n.dataset.folderId).filter(x => x !== UNSORTED);
  const anchor = order.includes(markAnchorId) ? markAnchorId : (order.includes(selectedFolderId) ? selectedFolderId : id);
  if (range) {
    const [from, to] = [order.indexOf(anchor), order.indexOf(id)].sort((a, b) => a - b);
    markedFolderIds.clear();
    order.slice(from, to + 1).forEach(x => markedFolderIds.add(x));
    markAnchorId = anchor;
  } else {
    if (!markedFolderIds.size && order.includes(selectedFolderId)) markedFolderIds.add(selectedFolderId);
    if (markedFolderIds.has(id)) markedFolderIds.delete(id);
    else markedFolderIds.add(id);
    markAnchorId = id;
  }
  refreshPhotosUi();
}

function clearFolderMarks() {
  markedFolderIds.clear();
  markAnchorId = null;
  refreshPhotosUi();
}

function renderFolderSelectionBar() {
  const count = markedFolderIds.size;
  document.getElementById('folder-select-bar').classList.toggle('hidden', !count && !folderDeleteStatus);
  document.getElementById('folder-select-count').textContent = folderDeleteStatus || `${count} folder${count === 1 ? '' : 's'} selected`;
  ['folder-select-delete', 'folder-select-clear'].forEach(id => document.getElementById(id).classList.toggle('hidden', !!folderDeleteStatus));
}

document.getElementById('folder-select-delete').addEventListener('click', () => deleteFolders([...markedFolderIds]));
document.getElementById('folder-select-clear').addEventListener('click', clearFolderMarks);
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !markedFolderIds.size) return;
  if (!document.getElementById('ui-dialog').classList.contains('hidden')) return;
  clearFolderMarks();
});

function handleFolderContextMenu(e) {
  const node = e.target.closest('[data-folder-id]');
  if (!node) return;
  const id = node.dataset.folderId;
  if (id === UNSORTED) { e.preventDefault(); return; }
  if (markedFolderIds.size > 1 && markedFolderIds.has(id) && can('photos.delete')) {
    openContextMenu(e, node, [
      { label: `Delete ${markedFolderIds.size} folders`, danger: true, run: () => deleteFolders([...markedFolderIds]) },
      { label: 'Clear selection', run: () => clearFolderMarks() }
    ]);
    return;
  }
  const isTopLevel = !node.dataset.parentId;
  const canEdit = can('photos.edit');
  const folderItems = [
    ...(isTopLevel && canEdit ? [
      { label: 'Move up', run: () => moveFolderBy(id, -1) },
      { label: 'Move down', run: () => moveFolderBy(id, 1) }
    ] : []),
    ...(canEdit ? [{ label: 'Rename', run: () => renameFolder(id) }] : []),
    ...(can('photos.delete') ? [{ label: 'Delete', danger: true, run: () => deleteFolder(id) }] : [])
  ];
  if (!folderItems.length) return;
  openContextMenu(e, node, folderItems);
}
folderTreeEl.addEventListener('contextmenu', handleFolderContextMenu);
subfolderGridEl.addEventListener('contextmenu', handleFolderContextMenu);

/* ---------- reorder top-level folders (students see exactly this order; subfolders are sorted by name) ---------- */
let folderReorderBusy = false;
// Place folderId at `index` among its siblings, then save the whole sibling set as 0..n-1.
async function reorderFolder(folderId, index) {
  if (folderReorderBusy) return;
  const folder = allFolders.find(f => f.id === folderId);
  if (!folder || folder.parentId) return;
  const sibs = childrenOf(folder.parentId);
  const from = sibs.findIndex(f => f.id === folderId);
  const to = Math.max(0, Math.min(sibs.length - 1, index));
  if (from < 0 || (from === to && sibs.every(f => Number.isFinite(f.order)))) return;
  sibs.splice(to, 0, sibs.splice(from, 1)[0]);

  const previous = new Map(sibs.map(f => [f.id, f.order]));
  const changed = [];
  sibs.forEach((f, i) => { if (f.order !== i) { f.order = i; changed.push(f); } });
  refreshPhotosUi();
  if (!changed.length) return;

  folderReorderBusy = true;
  try {
    const CHUNK = 400;
    for (let i = 0; i < changed.length; i += CHUNK) {
      const batch = writeBatch(db);
      changed.slice(i, i + CHUNK).forEach(f => batch.update(doc(db, "galleryFolders", f.id), { order: f.order }));
      await batch.commit();
    }
    toast('Folder order saved');
  } catch (err) {
    sibs.forEach(f => { if (previous.get(f.id) === undefined) delete f.order; else f.order = previous.get(f.id); });
    refreshPhotosUi();
    uiError(err.message, "Couldn't save folder order");
  } finally {
    folderReorderBusy = false;
  }
}
function moveFolderBy(folderId, delta) {
  const folder = allFolders.find(f => f.id === folderId);
  if (!folder || folder.parentId) return;
  const index = childrenOf(folder.parentId).findIndex(f => f.id === folderId);
  if (index >= 0) reorderFolder(folderId, index + delta);
}

// Drag to reorder (mouse, pen and touch): the row follows the pointer, siblings slide aside live,
// and the row eases into its slot on release. Folders can only be moved among their own siblings.
const FOLDER_DRAG_THRESHOLD = 5;
const FOLDER_DRAG_EDGE = 44;

function cancelFolderDrag() {
  const d = folderDrag;
  if (!d) return;
  folderDrag = null;
  cancelAnimationFrame(d.raf);
  clearTimeout(d.settleTimer);
  window.removeEventListener('pointermove', onFolderDragMove);
  window.removeEventListener('pointerup', onFolderDragEnd);
  window.removeEventListener('pointercancel', onFolderDragCancel);
  window.removeEventListener('keydown', onFolderDragKey, true);
  try { d.node.releasePointerCapture(d.pointerId); } catch (_) { /* already released */ }
  folderTreeEl.classList.remove('is-reordering');
  (d.items || [d.node]).forEach(el => {
    el.style.transform = '';
    el.classList.remove('dragging', 'settling');
  });
}

folderTreeEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || folderDrag || folderReorderBusy || !can('photos.edit')) return;
  if (e.shiftKey || e.metaKey || e.ctrlKey) return;
  const node = e.target.closest('.folder-node');
  if (!node || node.dataset.folderId === UNSORTED || node.dataset.parentId) return;
  if (e.pointerType === 'touch' && !e.target.closest('.folder-grip')) return;
  if (childrenOf(null).length < 2) return;
  folderDrag = { node, id: node.dataset.folderId, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, clientY: e.clientY, active: false };
  window.addEventListener('pointermove', onFolderDragMove);
  window.addEventListener('pointerup', onFolderDragEnd);
  window.addEventListener('pointercancel', onFolderDragCancel);
});

function beginFolderDrag() {
  const d = folderDrag;
  const items = [...folderTreeEl.querySelectorAll('.folder-node[data-parent-id=""]')];
  const from = items.indexOf(d.node);
  if (from < 0) { cancelFolderDrag(); return; }
  const treeTop = folderTreeEl.getBoundingClientRect().top;
  const gap = parseFloat(getComputedStyle(folderTreeEl).rowGap) || 0;
  d.items = items;
  d.from = from;
  d.to = from;
  d.gap = gap;
  d.startScroll = folderTreeEl.scrollTop;
  d.tops = items.map(el => el.getBoundingClientRect().top - treeTop + folderTreeEl.scrollTop);
  d.heights = items.map(el => el.offsetHeight);
  d.active = true;
  try { d.node.setPointerCapture(d.pointerId); } catch (_) { /* pointer already gone */ }
  folderTreeEl.classList.add('is-reordering');
  d.node.classList.add('dragging');
  window.addEventListener('keydown', onFolderDragKey, true);
  d.raf = requestAnimationFrame(folderDragFrame);
}

function onFolderDragMove(e) {
  const d = folderDrag;
  if (!d || e.pointerId !== d.pointerId) return;
  d.clientY = e.clientY;
  if (!d.active) {
    if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < FOLDER_DRAG_THRESHOLD) return;
    beginFolderDrag();
  }
}

function folderDragFrame() {
  const d = folderDrag;
  if (!d || !d.active) return;
  const rect = folderTreeEl.getBoundingClientRect();
  if (folderTreeEl.scrollHeight > folderTreeEl.clientHeight) {
    const fromTop = d.clientY - rect.top;
    const fromBottom = rect.bottom - d.clientY;
    if (fromTop < FOLDER_DRAG_EDGE) folderTreeEl.scrollTop -= Math.ceil((FOLDER_DRAG_EDGE - fromTop) / 4);
    else if (fromBottom < FOLDER_DRAG_EDGE) folderTreeEl.scrollTop += Math.ceil((FOLDER_DRAG_EDGE - fromBottom) / 4);
  }
  const { items, from, tops, heights, gap } = d;
  const last = items.length - 1;
  const minDy = tops[0] - tops[from];
  const maxDy = tops[last] + heights[last] - heights[from] - tops[from];
  const rawDy = d.clientY - d.startY + (folderTreeEl.scrollTop - d.startScroll);
  const dy = Math.max(minDy, Math.min(maxDy, rawDy));
  d.node.style.transform = `translate3d(0, ${dy}px, 0) scale(1.02)`;

  const center = tops[from] + heights[from] / 2 + dy;
  let to = 0;
  items.forEach((_, i) => { if (i !== from && tops[i] + heights[i] / 2 < center) to++; });
  if (to !== d.to) {
    d.to = to;
    const shift = heights[from] + gap;
    items.forEach((el, i) => {
      if (i === from) return;
      let offset = 0;
      if (from < to && i > from && i <= to) offset = -shift;
      else if (from > to && i >= to && i < from) offset = shift;
      el.style.transform = offset ? `translate3d(0, ${offset}px, 0)` : '';
    });
  }
  d.raf = requestAnimationFrame(folderDragFrame);
}

function onFolderDragEnd(e) {
  const d = folderDrag;
  if (!d || e.pointerId !== d.pointerId) return;
  if (!d.active) { cancelFolderDrag(); return; }
  cancelAnimationFrame(d.raf);
  swallowFolderClick = true;
  setTimeout(() => { swallowFolderClick = false; }, 0);
  window.removeEventListener('pointermove', onFolderDragMove);
  window.removeEventListener('pointerup', onFolderDragEnd);
  window.removeEventListener('pointercancel', onFolderDragCancel);

  const { from, to, heights, gap, node, id } = d;
  let settle = 0;
  if (to > from) for (let i = from + 1; i <= to; i++) settle += heights[i] + gap;
  else if (to < from) for (let i = to; i < from; i++) settle -= heights[i] + gap;
  node.classList.add('settling');
  node.style.transform = `translate3d(0, ${settle}px, 0)`;

  let done = false;
  const finish = (ev) => {
    if (ev && ev.propertyName !== 'transform') return;
    if (done) return;
    done = true;
    node.removeEventListener('transitionend', finish);
    if (folderDrag !== d) return;
    cancelFolderDrag();
    if (to !== from) reorderFolder(id, to);
  };
  node.addEventListener('transitionend', finish);
  d.settleTimer = setTimeout(() => finish(), 320);
}

function onFolderDragCancel(e) {
  if (folderDrag && e.pointerId === folderDrag.pointerId) cancelFolderDrag();
}
function onFolderDragKey(e) {
  if (e.key !== 'Escape' || !folderDrag) return;
  e.stopPropagation();
  cancelFolderDrag();
}

// Folder names become part of the "a/b/c" path stored on every photo.
async function cleanFolderName(raw, parentId, ignoreId) {
  const name = String(raw ?? '').trim();
  if (!name) return null;
  if (name.includes('/')) { await uiAlert('Folder names cannot contain "/".', { title: 'Invalid name' }); return null; }
  if (name.length > 80) { await uiAlert('Folder names can be at most 80 characters.', { title: 'Name too long' }); return null; }
  const clash = childrenOf(parentId).some(f => f.id !== ignoreId && f.name.toLowerCase() === name.toLowerCase());
  if (clash) { await uiAlert('A folder with that name already exists here.', { title: 'Name taken' }); return null; }
  return name;
}

async function cleanFolderNameZh(raw) {
  const nameZh = String(raw ?? '').trim();
  if (!nameZh) return '';
  if (nameZh.includes('/')) { await uiAlert('Chinese folder names cannot contain "/".', { title: 'Invalid name' }); return null; }
  if (nameZh.length > 80) { await uiAlert('Chinese folder names can be at most 80 characters.', { title: 'Name too long' }); return null; }
  return nameZh;
}

function promptFolderNames({ title, message = '', name = '', nameZh = '', okText = 'Save' }) {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', title);
    overlay.innerHTML = `
      <div class="dlg prompt">
        <div class="dlg-title">${escapeHtml(title)}</div>
        ${message ? `<div class="dlg-msg">${escapeHtml(message)}</div>` : ''}
        <div class="dlg-input folder-name-fields">
          <label class="folder-field-label">
            <span>English name</span>
            <input type="text" class="input-text" data-folder-name-en placeholder="e.g. Summer Camp 2026" autocomplete="off" maxlength="80">
          </label>
          <label class="folder-field-label">
            <span>Chinese name <span class="folder-field-opt">(optional)</span></span>
            <input type="text" class="input-text" data-folder-name-zh placeholder="e.g. 2026 夏令營" autocomplete="off" maxlength="80">
          </label>
        </div>
        <div class="dlg-actions">
          <button type="button" class="btn btn-ghost" data-folder-cancel>Cancel</button>
          <button type="button" class="btn btn-publish" data-folder-ok>${escapeHtml(okText)}</button>
        </div>
      </div>`;
    const enInput = overlay.querySelector('[data-folder-name-en]');
    const zhInput = overlay.querySelector('[data-folder-name-zh]');
    enInput.value = name;
    zhInput.value = nameZh;

    const done = value => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(value);
    };
    const onOk = () => done({ name: enInput.value, nameZh: zhInput.value });
    const onCancel = () => done(null);
    const onKey = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      } else if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        onOk();
      }
    };
    overlay.addEventListener('mousedown', e => { if (e.target === overlay) onCancel(); });
    overlay.querySelector('[data-folder-cancel]').addEventListener('click', onCancel);
    overlay.querySelector('[data-folder-ok]').addEventListener('click', onOk);
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(overlay);
    setTimeout(() => enInput.focus(), 30);
  });
}

async function createFolder(parentId) {
  if (!can('photos.upload')) return;
  const result = await promptFolderNames({
    title: parentId ? 'New subfolder' : 'New folder',
    message: parentId ? 'Enter English and optional Chinese names for the new subfolder:' : 'Enter English and optional Chinese names for the new folder:',
    okText: 'Create'
  });
  if (!result) return;
  const name = await cleanFolderName(result.name, parentId);
  if (!name) return;
  const nameZh = await cleanFolderNameZh(result.nameZh);
  if (nameZh === null) return;
  const parent = allFolders.find(f => f.id === parentId);
  const path = parent ? `${parent.path}/${name}` : name;

  // Show it right away; the write happens in the background.
  const ref = doc(collection(db, "galleryFolders"));
  const order = nextFolderOrder(parentId || null);
  const folder = { id: ref.id, name, ...(nameZh ? { nameZh } : {}), parentId: parentId || null, path };
  if (order !== null) folder.order = order;
  const previousSelection = selectedFolderId;
  allFolders.push(folder);
  selectedFolderId = folder.id;
  refreshPhotosUi();
  folderTreeEl.querySelector(`[data-folder-id="${CSS.escape(folder.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  try {
    const batch = writeBatch(db);
    batch.set(ref, { name, ...(nameZh ? { nameZh } : {}), parentId: parentId || null, path, ...(order !== null ? { order } : {}), createdAt: serverTimestamp() });
    addAdminLog(batch, 'photoAdminLogs', 'folder.create', path, {
      folderId: ref.id,
      folderName: name,
      ...(nameZh ? { folderNameZh: nameZh } : {}),
      parentPath: parent ? parent.path : undefined
    });
    await batch.commit();
    return folder;
  } catch (err) {
    allFolders = allFolders.filter(f => f.id !== folder.id);
    selectedFolderId = previousSelection;
    refreshPhotosUi();
    uiError(err.message, "Couldn't create folder");
  }
}

async function renameFolder(folderId) {
  const folder = allFolders.find(f => f.id === folderId);
  if (!folder) return;
  const result = await promptFolderNames({
    title: 'Rename folder',
    message: 'Update the English and optional Chinese names for this folder:',
    name: folder.name,
    nameZh: folder.nameZh || '',
    okText: 'Rename'
  });
  if (!result) return;
  const name = await cleanFolderName(result.name, folder.parentId, folder.id);
  if (!name) return;
  const nameZh = await cleanFolderNameZh(result.nameZh);
  if (nameZh === null) return;
  const oldNameZh = folder.nameZh || '';
  const nameChanged = name !== folder.name;
  const zhChanged = nameZh !== oldNameZh;
  if (!nameChanged && !zhChanged) return;

  const parent = allFolders.find(f => f.id === folder.parentId);
  const oldPath = folder.path;
  const newPath = parent ? `${parent.path}/${name}` : name;
  const affectedIds = nameChanged ? new Set([folder.id, ...descendantIds(folder.id)]) : new Set([folder.id]);
  const repath = p => newPath + String(p).slice(oldPath.length);

  // Subfolders and photos store the full path, so they only need updating when the English name changes.
  const writes = [];
  allFolders.forEach(f => {
    if (!affectedIds.has(f.id)) return;
    const fields = f.id === folder.id
      ? { ...(nameChanged ? { name, path: newPath } : {}), ...(zhChanged ? { nameZh } : {}) }
      : { path: repath(f.path) };
    Object.assign(f, fields);
    writes.push({ ref: doc(db, "galleryFolders", f.id), fields });
  });
  if (nameChanged) {
    allImages.forEach(img => {
      if (!affectedIds.has(img.folderId)) return;
      const folderPath = allFolders.find(f => f.id === img.folderId).path;
      img.folderPath = folderPath;
      writes.push({ ref: doc(db, "galleryImages", img.id), fields: { folderPath, updatedAt: serverTimestamp() } });
    });
  }
  refreshPhotosUi();

  try {
    const CHUNK = 399; // 400-write batch limit, minus one slot for the log entry
    for (let i = 0; i < writes.length; i += CHUNK) {
      const batch = writeBatch(db);
      writes.slice(i, i + CHUNK).forEach(w => batch.update(w.ref, w.fields));
      // The log goes in the final commit, so it only exists if every rewrite succeeded.
      if (i + CHUNK >= writes.length) {
        addAdminLog(batch, 'photoAdminLogs', 'folder.rename', newPath, {
          folderId: folder.id,
          oldPath,
          newPath,
          ...(zhChanged ? { oldNameZh, newNameZh: nameZh } : {}),
          subfolders: nameChanged ? affectedIds.size - 1 : 0,
          photos: nameChanged ? allImages.filter(img => affectedIds.has(img.folderId)).length : 0
        });
      }
      await batch.commit();
    }
  } catch (err) {
    uiError(err.message, "Couldn't rename folder");
    loadPhotosTabData();
  }
}

const PHOTO_DELETE_CHUNK = 100;
let folderDeleteStatus = '';

const deleteFolder = folderId => deleteFolders([folderId]);

function setFolderDeleteStatus(text) {
  folderDeleteStatus = text;
  renderFolderSelectionBar();
}

async function fetchFolderPhotos(folderIds) {
  const photos = [];
  for (let i = 0; i < folderIds.length; i += 30) {
    const snap = await getDocs(query(collection(db, "galleryImages"), where('folderId', 'in', folderIds.slice(i, i + 30))));
    snap.forEach(d => photos.push({ id: d.id, ...d.data() }));
  }
  return photos;
}

async function deletePhotoChunk(imageIds) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiPost('/api/delete-photo', { imageIds });
    } catch (err) {
      const status = Number(err.status) || 0;
      const transient = status === 0 || status === 429 || status >= 500;
      if (!transient || attempt >= 5) throw err;
      await new Promise(r => setTimeout(r, (err.retryAfter || 2 ** (attempt + 1)) * 1000));
    }
  }
}

function forgetPhotos(ids) {
  allImages = allImages.filter(img => !ids.has(img.id));
  ids.forEach(id => {
    const url = adminPhotoObjectUrls.get(id);
    if (url) { URL.revokeObjectURL(url); adminPhotoObjectUrls.delete(id); }
  });
}

async function deleteFolders(folderIds) {
  if (uploadsRunning) { toast('Please wait for the current task to finish', true); return; }
  const chosen = allFolders.filter(f => folderIds.includes(f.id));
  if (!chosen.length) return;
  const targetIds = new Set(chosen.flatMap(f => [f.id, ...descendantIds(f.id)]));

  setUploadsBusy(true);
  const warnUnload = e => { e.preventDefault(); e.returnValue = ''; };
  try {
    const photos = await fetchFolderPhotos([...targetIds]);
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const names = chosen.slice(0, 5).map(f => `"${f.name}"`).join(', ') + (chosen.length > 5 ? ` and ${chosen.length - 5} more` : '');
    const extra = targetIds.size - chosen.length;
    const message = `${names}${extra ? `, including ${plural(extra, 'more subfolder')},` : ''} and ${plural(photos.length, 'photo')} inside will be permanently deleted. This cannot be undone.`;
    if (!await uiConfirm(message, { title: chosen.length === 1 ? 'Delete folder and photos?' : 'Delete folders and photos?', okText: 'Delete' })) return;

    window.addEventListener('beforeunload', warnUnload);
    markedFolderIds.clear();
    markAnchorId = null;
    const keptPhotoFolders = new Set();
    let removedPhotos = 0;
    for (let i = 0; i < photos.length; i += PHOTO_DELETE_CHUNK) {
      setFolderDeleteStatus(`Deleting photos ${i} / ${photos.length}…`);
      const part = photos.slice(i, i + PHOTO_DELETE_CHUNK);
      const failed = new Set((await deletePhotoChunk(part.map(p => p.id))).failed || []);
      part.forEach(p => { if (failed.has(p.id)) keptPhotoFolders.add(p.folderId); });
      const gone = new Set(part.filter(p => !failed.has(p.id)).map(p => p.id));
      removedPhotos += gone.size;
      forgetPhotos(gone);
      refreshPhotosUi();
    }

    setFolderDeleteStatus('Deleting folders…');
    const keptIds = new Set();
    keptPhotoFolders.forEach(id => {
      for (let f = allFolders.find(x => x.id === id); f; f = allFolders.find(x => x.id === f.parentId)) keptIds.add(f.id);
    });
    const targets = allFolders.filter(f => targetIds.has(f.id) && !keptIds.has(f.id))
      .sort((a, b) => String(b.path).split('/').length - String(a.path).split('/').length);
    const CHUNK = 150;
    for (let i = 0; i < targets.length; i += CHUNK) {
      const part = targets.slice(i, i + CHUNK);
      const batch = writeBatch(db);
      part.forEach(f => {
        batch.delete(doc(db, "galleryFolders", f.id));
        addAdminLog(batch, 'photoAdminLogs', 'folder.delete', f.path, { folderId: f.id, folderName: f.name });
      });
      await batch.commit();
      const gone = new Set(part.map(f => f.id));
      let next = selectedFolderId;
      while (gone.has(next)) next = allFolders.find(f => f.id === next)?.parentId || null;
      selectedFolderId = next;
      allFolders = allFolders.filter(f => !gone.has(f.id));
    }

    if (keptIds.size) uiError('Some photos could not be deleted, so their folders were kept. Try deleting those folders again.', "Couldn't delete everything");
    else toast(`${plural(targets.length, 'folder')} and ${plural(removedPhotos, 'photo')} deleted`);
  } catch (err) {
    console.error('Folder deletion failed:', err);
    uiError(`${err.message} Anything not yet deleted is still there, so you can try again.`, "Couldn't delete everything");
  } finally {
    window.removeEventListener('beforeunload', warnUnload);
    setUploadsBusy(false);
    folderDeleteStatus = '';
    refreshPhotosUi();
  }
}

newRootFolderBtn.addEventListener('click', () => createFolder(null));
newSubfolderBtn.addEventListener('click', () => { if (allFolders.some(f => f.id === selectedFolderId)) createFolder(selectedFolderId); });

let adminPhotoObserver = null;
const photoLabel = img => String(img.title || img.name || '');
const byPhotoLabel = (a, b) => photoLabel(a).localeCompare(photoLabel(b), undefined, { numeric: true, sensitivity: 'base' });

// Current name order, with the folder's starred (thumbnail) photo always first.
function sortedFolderImages(imgs, thumbId) {
  const rest = imgs.filter(img => img.id !== thumbId).sort(byPhotoLabel);
  const star = thumbId ? imgs.find(img => img.id === thumbId) : null;
  return star ? [star, ...rest] : rest;
}

function adminVisibleImages() {
  ensureValidSelection();
  if (selectedFolderId === null) return [];
  if (selectedFolderId === UNSORTED) return allImages.filter(img => !img.folderId).sort(byPhotoLabel);
  const thumbId = allFolders.find(f => f.id === selectedFolderId)?.thumbImageId || null;
  return sortedFolderImages(allImages.filter(img => !img.thumbnailOnly && img.folderId === selectedFolderId), thumbId);
}

const STAR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9L12 3.5z"/></svg>';

function starButton(img, folderThumbId) {
  if (!img.publicId || !allFolders.some(f => f.id === img.folderId)) return '';
  const active = folderThumbId === img.id;
  const label = active ? 'Remove as folder thumbnail' : 'Use as folder thumbnail';
  return `<button type="button" class="photo-admin-star${active ? ' active' : ''}" data-star-id="${escapeHtml(img.id)}" aria-pressed="${active}" aria-label="${label}" title="${label}">${STAR_ICON}</button>`;
}

let folderThumbBusy = false;
async function toggleFolderThumbnail(imageId, folderId) {
  if (folderThumbBusy) return;
  const img = allImages.find(x => x.id === imageId);
  const folder = allFolders.find(f => f.id === (folderId || (img && img.folderId)));
  if (!img || !folder) return;
  const previous = folder.thumbImageId || null;
  const next = previous === imageId ? null : imageId;
  folderThumbBusy = true;
  folder.thumbImageId = next;
  refreshPhotosUi();
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, "galleryFolders", folder.id), { thumbImageId: next });
    addAdminLog(batch, 'photoAdminLogs', 'folder.thumbnail', folder.path, {
      folderId: folder.id,
      folderPath: folder.path,
      photoTitle: img.title || img.name,
      imageId,
      removed: !next
    });
    await batch.commit();
    await discardCoverImage(previous);
    toast(next ? 'Folder thumbnail set' : 'Folder thumbnail removed');
  } catch (err) {
    folder.thumbImageId = previous;
    refreshPhotosUi();
    uiError(err.message, "Couldn't update folder thumbnail");
  } finally {
    folderThumbBusy = false;
  }
}

function renderPhotosGridAdmin() {
  if (adminPhotoObserver) { adminPhotoObserver.disconnect(); adminPhotoObserver = null; }
  const imgs = adminVisibleImages();
  const visibleIds = new Set(imgs.map(img => img.id));
  selectedPhotoIds.forEach(id => { if (!visibleIds.has(id)) selectedPhotoIds.delete(id); });
  renderPhotoSelectionBar();

  if (imgs.length === 0) {
    photosGridAdminEl.innerHTML = selectedFolderId === null
      ? (allFolders.length ? '' : '<div class="empty-state">No folders yet.<br>Create one, upload a folder, or import one from Google Drive.</div>')
      : childrenOf(selectedFolderId).length && selectedFolderId !== UNSORTED
        ? ''
        : '<div class="empty-state">No photos here yet.<br>Upload photos or a folder, or import from Google Drive.</div>';
    return;
  }

  const folderThumbId = allFolders.find(f => f.id === selectedFolderId)?.thumbImageId || null;
  const movable = can('photos.edit');
  photosGridAdminEl.innerHTML = imgs.map(img => {
    const picked = selectedPhotoIds.has(img.id);
    const cachedUrl = adminPhotoObjectUrls.get(img.id);
    return `
    <div class="photo-admin-card${folderThumbId === img.id ? ' is-thumb' : ''}${picked ? ' selected' : ''}" draggable="${movable}" data-img-id="${escapeHtml(img.id)}" tabindex="0" role="button" aria-label="View ${escapeHtml(img.title || img.name || 'photo')}">
      ${img.publicId
        ? `<img data-admin-photo-image="${escapeHtml(img.id)}" alt="${escapeHtml(img.title || img.name || '')}" loading="lazy" draggable="false"${cachedUrl ? ` src="${cachedUrl}" data-loaded="true"` : ''}>
           <div class="photo-admin-fail">Preview unavailable<br><span>Click to open</span></div>`
        : `<div style="padding:10px; font-size:0.75rem; color:#ffb3b3; overflow-wrap:anywhere;" title="Old record without a private file. Remove it and re-upload.">${escapeHtml(img.name || 'Old photo')} (no file)</div>`}
      ${movable ? `<button type="button" class="photo-admin-check" data-select-id="${escapeHtml(img.id)}" aria-pressed="${picked}" aria-label="Select photo" title="Select photo"></button>` : ''}
      ${starButton(img, folderThumbId)}
      <div class="photo-admin-cap">${escapeHtml(img.title || img.name || '')}</div>
    </div>`;
  }).join('');

  observeAdminPhotoImages();
}

/* ---------- full-size viewer (click a photo; arrows or buttons move between photos) ---------- */
const viewerEl = document.getElementById('photo-viewer');
const viewerImgEl = document.getElementById('photo-viewer-img');
const viewerTitleEl = document.getElementById('photo-viewer-title');
const viewerMetaEl = document.getElementById('photo-viewer-meta');
const viewerPrevBtn = document.getElementById('photo-viewer-prev');
const viewerNextBtn = document.getElementById('photo-viewer-next');
const viewerCloseBtn = document.getElementById('photo-viewer-close');
let viewerImageId = null;
let viewerSequence = 0;
let viewerFullUrl = null;

function releaseViewerUrl() {
  if (viewerFullUrl) URL.revokeObjectURL(viewerFullUrl);
  viewerFullUrl = null;
}

async function openPhotoViewer(imageId) {
  const list = adminVisibleImages();
  const index = list.findIndex(img => img.id === imageId);
  if (index < 0) return;
  const img = list[index];
  const user = auth.currentUser;
  if (!user) return;
  const generation = getPhotoCacheGeneration();
  const sequence = ++viewerSequence;
  viewerImageId = imageId;
  releaseViewerUrl();
  viewerImgEl.removeAttribute('src');
  viewerImgEl.alt = img.title || img.name || '';
  viewerTitleEl.textContent = img.title || img.name || '';
  const size = formatPhotoBytes(img.bytes);
  viewerMetaEl.textContent = [`${index + 1} / ${list.length}`, img.folderPath || '', size !== '—' ? size : ''].filter(Boolean).join(' · ');
  viewerPrevBtn.disabled = index === 0;
  viewerNextBtn.disabled = index === list.length - 1;
  viewerEl.classList.remove('hidden');
  viewerEl.classList.remove('failed');
  viewerEl.classList.add('loading');

  const thumbUrl = adminPhotoObjectUrls.get(imageId);
  if (thumbUrl) viewerImgEl.src = thumbUrl;
  if (!img.publicId) { viewerEl.classList.remove('loading'); viewerEl.classList.add('failed'); return; }

  try {
    const blob = await fetchPhotoBlob(imageId, 'view', () => user.getIdToken(), {
      priority: true,
      userKey: user.uid,
      isCancelled: () => sequence !== viewerSequence || !isPhotoCacheSessionCurrent(user, generation)
    });
    if (sequence !== viewerSequence || !isPhotoCacheSessionCurrent(user, generation)) return;
    viewerFullUrl = URL.createObjectURL(blob);
    viewerImgEl.src = viewerFullUrl;
    viewerEl.classList.remove('loading');
  } catch {
    if (sequence !== viewerSequence || !isPhotoCacheSessionCurrent(user, generation)) return;
    viewerEl.classList.remove('loading');
    if (!viewerImgEl.getAttribute('src')) viewerEl.classList.add('failed');
  }
}

function stepPhotoViewer(offset) {
  if (!viewerImageId) return;
  const list = adminVisibleImages();
  const index = list.findIndex(img => img.id === viewerImageId);
  const next = list[index + offset];
  if (index >= 0 && next) openPhotoViewer(next.id);
}

function closePhotoViewer() {
  viewerSequence++;
  viewerImageId = null;
  viewerEl.classList.add('hidden');
  viewerImgEl.removeAttribute('src');
  releaseViewerUrl();
}

viewerPrevBtn.addEventListener('click', () => stepPhotoViewer(-1));
viewerNextBtn.addEventListener('click', () => stepPhotoViewer(1));
viewerCloseBtn.addEventListener('click', closePhotoViewer);
viewerEl.addEventListener('click', (e) => { if (e.target === viewerEl) closePhotoViewer(); });
let viewerTouchStartX = null;
viewerEl.addEventListener('touchstart', e => { viewerTouchStartX = e.touches[0]?.clientX ?? null; }, { passive: true });
viewerEl.addEventListener('touchend', e => {
  if (viewerTouchStartX === null) return;
  const delta = (e.changedTouches[0]?.clientX ?? viewerTouchStartX) - viewerTouchStartX;
  viewerTouchStartX = null;
  if (Math.abs(delta) > 60) stepPhotoViewer(delta < 0 ? 1 : -1);
}, { passive: true });
document.addEventListener('keydown', (e) => {
  if (viewerEl.classList.contains('hidden')) return;
  if (e.key === 'Escape') closePhotoViewer();
  else if (e.key === 'ArrowLeft') { e.preventDefault(); stepPhotoViewer(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); stepPhotoViewer(1); }
});

photosGridAdminEl.addEventListener('click', (e) => {
  const star = e.target.closest('[data-star-id]');
  if (star) { if (can('photos.edit')) toggleFolderThumbnail(star.dataset.starId); return; }
  const card = e.target.closest('.photo-admin-card');
  if (!card) return;
  const picking = e.target.closest('[data-select-id]') || e.shiftKey || e.metaKey || e.ctrlKey;
  if (picking && can('photos.edit')) selectPhoto(card.dataset.imgId, e.shiftKey);
  else openPhotoViewer(card.dataset.imgId);
});
photosGridAdminEl.addEventListener('keydown', (e) => {
  const card = e.target.closest('.photo-admin-card');
  if (!card || e.target !== card) return;
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPhotoViewer(card.dataset.imgId); }
});

photosGridAdminEl.addEventListener('contextmenu', (e) => {
  const card = e.target.closest('.photo-admin-card');
  if (!card) return;
  const id = card.dataset.imgId;
  const photo = allImages.find(x => x.id === id);
  const owner = photo && allFolders.find(f => f.id === photo.folderId);
  const items = [];
  if (can('photos.edit')) {
    const moving = selectedPhotoIds.has(id) ? [...selectedPhotoIds] : [id];
    items.push({ label: moving.length > 1 ? `Move ${moving.length} photos to…` : 'Move to…', run: () => chooseMoveTarget(moving) });
    items.push({ label: 'Rename', run: () => renamePhoto(id) });
  }
  if (owner && photo.publicId && can('photos.edit')) {
    items.push({
      label: owner.thumbImageId === id ? 'Remove as folder thumbnail' : 'Use as folder thumbnail',
      run: () => toggleFolderThumbnail(id, owner.id)
    });
    const parent = allFolders.find(f => f.id === owner.parentId);
    if (parent) {
      items.push({
        label: parent.thumbImageId === id ? `Remove as "${parent.name}" thumbnail` : `Set as "${parent.name}" thumbnail`,
        run: () => toggleFolderThumbnail(id, parent.id)
      });
    }
  }
  if (can('photos.delete')) items.push({ label: 'Delete', danger: true, run: () => deletePhoto(id) });
  if (!items.length) return;
  openContextMenu(e, card, items);
});

/* ---------- select photos and move them to another folder ---------- */
const PHOTO_DRAG_TYPE = 'application/x-aurora-photos';
const selectedPhotoIds = new Set();
let photoSelectAnchor = null;
let draggedPhotoIds = [];

function renderPhotoSelectionBar() {
  const count = selectedPhotoIds.size;
  photoSelectBarEl.classList.toggle('hidden', !count);
  document.getElementById('photo-select-count').textContent = `${count} photo${count === 1 ? '' : 's'} selected`;
  photosGridAdminEl.classList.toggle('selecting', !!count);
}

function syncPhotoSelection() {
  photosGridAdminEl.querySelectorAll('.photo-admin-card').forEach(card => {
    const picked = selectedPhotoIds.has(card.dataset.imgId);
    card.classList.toggle('selected', picked);
    card.querySelector('.photo-admin-check')?.setAttribute('aria-pressed', String(picked));
  });
  renderPhotoSelectionBar();
}

function selectPhoto(id, range) {
  const order = adminVisibleImages().map(img => img.id);
  if (range && order.includes(photoSelectAnchor)) {
    const [from, to] = [order.indexOf(photoSelectAnchor), order.indexOf(id)].sort((a, b) => a - b);
    order.slice(from, to + 1).forEach(x => selectedPhotoIds.add(x));
  } else {
    if (selectedPhotoIds.has(id)) selectedPhotoIds.delete(id);
    else selectedPhotoIds.add(id);
    photoSelectAnchor = id;
  }
  syncPhotoSelection();
}

function clearPhotoSelection() {
  selectedPhotoIds.clear();
  photoSelectAnchor = null;
  syncPhotoSelection();
}

document.getElementById('photo-select-all').addEventListener('click', () => {
  adminVisibleImages().forEach(img => selectedPhotoIds.add(img.id));
  syncPhotoSelection();
});
document.getElementById('photo-select-clear').addEventListener('click', clearPhotoSelection);
document.getElementById('photo-select-move').addEventListener('click', () => chooseMoveTarget([...selectedPhotoIds]));
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !selectedPhotoIds.size) return;
  if (document.querySelector('.modal-overlay:not(.hidden)')) return;
  clearPhotoSelection();
});

function chooseMoveTarget(imageIds) {
  if (!can('photos.edit') || !imageIds.length) return;
  if (!allFolders.length) { toast('Create a folder first.', true); return; }
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Move photos to a folder');
  const rows = [];
  const walk = (parentId, depth) => childrenOf(parentId).forEach(folder => {
    const here = folder.id === selectedFolderId;
    const searchKey = [folder.path, folder.nameZh || ''].join(' ').toLowerCase();
    rows.push(`<button type="button" class="move-option" style="--depth:${depth}" data-move-to="${escapeHtml(folder.id)}" data-path="${escapeHtml(searchKey)}"${here ? ' disabled' : ''}>
      <span class="folder-thumb">${folderThumbHtml(folder) || FOLDER_ICON}</span>
      <span class="folder-names">
        <span class="folder-name">${escapeHtml(folder.name)}</span>
        ${folder.nameZh ? `<span class="folder-name-zh">${escapeHtml(folder.nameZh)}</span>` : ''}
      </span>${here ? '<span class="move-here">Current folder</span>' : ''}
    </button>`);
    walk(folder.id, depth + 1);
  });
  walk(null, 0);
  overlay.innerHTML = `
    <div class="dlg move-dlg">
      <div class="dlg-title">Move ${imageIds.length} photo${imageIds.length === 1 ? '' : 's'} to…</div>
      <input type="search" class="input-text" placeholder="Find a folder" aria-label="Find a folder" autocomplete="off">
      <div class="move-list">${rows.join('')}</div>
      <div class="dlg-actions"><button type="button" class="btn btn-ghost" data-move-cancel>Cancel</button></div>
    </div>`;
  const close = () => { document.removeEventListener('keydown', onKey, true); overlay.remove(); };
  const onKey = e => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  overlay.addEventListener('click', e => {
    if (e.target === overlay || e.target.closest('[data-move-cancel]')) { close(); return; }
    const option = e.target.closest('[data-move-to]');
    if (!option || option.disabled) return;
    close();
    void movePhotos(imageIds, option.dataset.moveTo);
  });
  const search = overlay.querySelector('input');
  search.addEventListener('input', () => {
    const term = search.value.trim().toLowerCase();
    overlay.querySelectorAll('[data-move-to]').forEach(option => option.classList.toggle('hidden', !option.dataset.path.includes(term)));
  });
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(overlay);
  loadFolderThumbs(overlay);
  search.focus();
}

async function movePhotos(imageIds, folderId) {
  if (!can('photos.edit')) return;
  if (uploadsRunning) { toast('Please wait for the current task to finish', true); return; }
  const target = allFolders.find(f => f.id === folderId);
  const photos = allImages.filter(img => imageIds.includes(img.id) && !img.thumbnailOnly && img.folderId !== folderId);
  if (!target || !photos.length) return;

  const movedIds = new Set(photos.map(img => img.id));
  const sourcePath = commonFolderPath(photos.map(img => img.folderPath));
  const staleCovers = allFolders.filter(f => movedIds.has(f.thumbImageId) && f.id !== target.id && !descendantIds(f.id).includes(target.id));
  const previousCovers = new Map(staleCovers.map(f => [f.id, f.thumbImageId]));
  const previous = new Map(photos.map(img => [img.id, { folderId: img.folderId, folderPath: img.folderPath }]));

  staleCovers.forEach(f => { f.thumbImageId = null; });
  photos.forEach(img => { img.folderId = target.id; img.folderPath = target.path; });
  selectedPhotoIds.clear();
  setUploadsBusy(true);
  refreshPhotosUi();

  let moved = 0;
  let coversSaved = false;
  const logMove = async () => {
    if (!moved) return;
    try {
      const batch = writeBatch(db);
      addAdminLog(batch, 'photoAdminLogs', 'photo.move', target.path, {
        count: moved,
        folderPath: target.path,
        fromPath: sourcePath
      });
      await batch.commit();
    } catch (err) {
      console.error('Could not save the move activity entry:', err);
      toast('Photos were moved, but the activity log entry could not be saved.', true);
    }
  };
  try {
    const CHUNK = 300;
    for (let i = 0; i < photos.length; i += CHUNK) {
      const chunk = photos.slice(i, i + CHUNK);
      const batch = writeBatch(db);
      chunk.forEach(img => batch.update(doc(db, "galleryImages", img.id), { folderId: target.id, folderPath: target.path, updatedAt: serverTimestamp() }));
      if (!coversSaved) staleCovers.forEach(f => batch.update(doc(db, "galleryFolders", f.id), { thumbImageId: null }));
      await batch.commit();
      coversSaved = true;
      moved += chunk.length;
    }
    await logMove();
    toast(`${moved} photo${moved === 1 ? '' : 's'} moved to ${target.name}`);
  } catch (err) {
    photos.slice(moved).forEach(img => Object.assign(img, previous.get(img.id)));
    if (!coversSaved) staleCovers.forEach(f => { f.thumbImageId = previousCovers.get(f.id); });
    await logMove();
    uiError(err.message, "Couldn't move all photos");
  } finally {
    setUploadsBusy(false);
    refreshPhotosUi();
  }
}

photosGridAdminEl.addEventListener('dragstart', e => {
  const card = e.target.closest('.photo-admin-card');
  if (!card || !can('photos.edit')) return;
  const id = card.dataset.imgId;
  draggedPhotoIds = selectedPhotoIds.has(id) ? [...selectedPhotoIds] : [id];
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData(PHOTO_DRAG_TYPE, draggedPhotoIds.join(','));
});

function photoDropTarget(e) {
  if (!e.dataTransfer.types.includes(PHOTO_DRAG_TYPE)) return null;
  const node = e.target.closest('[data-folder-id], [data-open-folder]');
  const id = node?.dataset.folderId || node?.dataset.openFolder;
  return id && id !== selectedFolderId && allFolders.some(f => f.id === id) ? { node, id } : null;
}

function clearDropHighlight() {
  document.querySelectorAll('.drop-target').forEach(el => el.classList.remove('drop-target'));
}

[folderTreeEl, subfolderGridEl, folderCrumbsEl].forEach(container => {
  container.addEventListener('dragover', e => {
    const target = photoDropTarget(e);
    if (!target) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!target.node.classList.contains('drop-target')) {
      clearDropHighlight();
      target.node.classList.add('drop-target');
    }
  });
  container.addEventListener('dragleave', e => {
    if (!container.contains(e.relatedTarget)) clearDropHighlight();
  });
  container.addEventListener('drop', e => {
    const target = photoDropTarget(e);
    clearDropHighlight();
    if (!target) return;
    e.preventDefault();
    internalDrag = false;
    void movePhotos(draggedPhotoIds, target.id);
  });
});
photosGridAdminEl.addEventListener('dragend', clearDropHighlight);

massRenameBtn.addEventListener('click', () => massRenameFolder());

async function massRenameFolder() {
  const folder = allFolders.find(f => f.id === selectedFolderId);
  if (!folder) return;
  if (uploadsRunning) { toast('Wait for uploads to finish first.', true); return; }

  // Groups: the folder itself (PREFIX_0001) plus every subfolder at any depth (PREFIX_Sub_0001, PREFIX_Sub_Deeper_0001).
  const cleanPart = v => String(v || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().replace(/\s+/g, ' ');
  const groups = [{ folder, label: '' }];
  const walk = (parent, trail) => childrenOf(parent.id).forEach(child => {
    const next = [...trail, cleanPart(child.name)];
    groups.push({ folder: child, label: next.join('_') });
    walk(child, next);
  });
  walk(folder, []);
  groups.forEach(g => { g.images = sortedFolderImages(allImages.filter(img => !img.thumbnailOnly && img.folderId === g.folder.id), g.folder.thumbImageId || null); });
  const total = groups.reduce((n, g) => n + g.images.length, 0);
  if (!total) { toast('No photos in this folder.', true); return; }
  const hasSub = groups.length > 1;

  const raw = await uiPrompt(
    hasSub
      ? `Rename all ${total} photo(s) in "${folder.name}" and its subfolders. Photos here become PREFIX_0001…; photos in a subfolder become PREFIX_SUBFOLDER_0001…, in current name order. Each folder's starred thumbnail becomes 0001.`
      : `Rename all ${total} photo(s) in "${folder.name}" to PREFIX_0001, PREFIX_0002… in current name order. The starred thumbnail (if set) becomes 0001.`,
    { title: 'Mass rename', placeholder: 'Prefix, e.g. ABC', okText: 'Preview' }
  );
  if (raw === null) return;
  const prefix = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().replace(/[_\s]+$/, '').slice(0, 100);
  if (!prefix) { await uiAlert('Enter a prefix made of letters or numbers, e.g. ABC.', { title: 'Invalid prefix' }); return; }

  const plan = [];
  groups.forEach(g => {
    const width = Math.max(4, String(g.images.length).length);
    g.images.forEach((img, i) => {
      const ext = (String(img.name || '').match(/\.[A-Za-z0-9]{1,5}$/) || ['.jpg'])[0].toLowerCase();
      const baseName = `${prefix}_${g.label ? g.label + '_' : ''}${String(i + 1).padStart(width, '0')}`;
      plan.push({ img, baseName, fileName: baseName + ext, folderPath: g.folder.path });
    });
  });
  const sample = plan.length > 2 ? `${plan[0].fileName} … ${plan[plan.length - 1].fileName}` : plan.map(p => p.fileName).join(', ');
  const ok = await openDialog({
    title: 'Confirm mass rename', kind: 'prompt', showCancel: true, okText: 'Rename',
    message: `${plan.length} photo(s)${hasSub ? ` across ${groups.length} folders` : ''} will be renamed: ${sample}. This can't be undone automatically.`
  });
  if (!ok) return;

  massRenameBtn.disabled = true;
  const previous = new Map(plan.map(p => [p.img.id, { name: p.img.name, title: p.img.title }]));
  plan.forEach(p => { p.img.name = p.fileName; p.img.title = p.fileName; });
  renderPhotosGridAdmin();
  try {
    let renamed = 0;
    let failure = null;
    try {
      for (let i = 0; i < plan.length; i += 400) {
        const chunk = plan.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach(p => batch.update(doc(db, "galleryImages", p.img.id), { name: p.fileName, title: p.fileName, updatedAt: serverTimestamp() }));
        await batch.commit();
        renamed += chunk.length;
      }
    } catch (err) {
      failure = err;
    }
    if (renamed) {
      try {
        const logBatch = writeBatch(db);
        addAdminLog(logBatch, 'photoAdminLogs', 'photo.massrename', folder.path, {
          count: renamed,
          planned: plan.length,
          prefix,
          folderPath: folder.path,
          folderCount: groups.filter(g => g.images.length).length
        });
        await logBatch.commit();
      } catch (logErr) {
        console.error('Could not save the mass rename activity entry:', logErr);
        toast('Photos were renamed, but the activity log entry could not be saved.', true);
      }
    }
    if (failure) throw failure;
    toast(`Renamed ${plan.length} photo(s)`);
  } catch (err) {
    // Roll the screen back for anything the server did not accept.
    plan.forEach(p => { const old = previous.get(p.img.id); p.img.name = old.name; p.img.title = old.title; });
    try { await loadPhotosTabData(); } catch { renderPhotosGridAdmin(); }
    uiError(err.message, "Couldn't finish renaming");
  } finally {
    massRenameBtn.disabled = uploadsRunning;
  }
}

async function renamePhoto(imageId) {
  const img = allImages.find(x => x.id === imageId);
  if (!img) return;
  const current = img.title || String(img.name || '').replace(/\.[^/.]+$/, '');
  const raw = await uiPrompt('New name for this photo:', { title: 'Rename photo', defaultValue: current, okText: 'Rename' });
  if (raw === null) return;
  const title = raw.trim().slice(0, 200);
  if (!title || title === img.title) return;

  const previousTitle = img.title;
  img.title = title;
  renderPhotosGridAdmin();
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, "galleryImages", imageId), { title, updatedAt: serverTimestamp() });
    addAdminLog(batch, 'photoAdminLogs', 'photo.rename', title, {
      imageId,
      oldTitle: previousTitle || current,
      newTitle: title,
      fileName: img.name,
      folderPath: img.folderPath
    });
    await batch.commit();
  } catch (err) {
    img.title = previousTitle;
    renderPhotosGridAdmin();
    uiError(err.message, "Couldn't rename photo");
  }
}

async function deletePhoto(imageId) {
  const img = allImages.find(x => x.id === imageId);
  if (!img || !await uiConfirm('This photo will be permanently deleted.', { title: 'Delete photo?', okText: 'Delete' })) return;
  try {
    await apiPost('/api/delete-photo', { imageId });
  } catch (err) {
    uiError(err.message, "Couldn't delete photo");
    return;
  }
  allFolders.filter(f => f.thumbImageId === imageId).forEach(f => {
    f.thumbImageId = null;
    updateDoc(doc(db, "galleryFolders", f.id), { thumbImageId: null }).catch(() => { });
  });
  allImages = allImages.filter(x => x.id !== imageId);
  const url = adminPhotoObjectUrls.get(imageId);
  if (url) { URL.revokeObjectURL(url); adminPhotoObjectUrls.delete(imageId); }
  refreshPhotosUi();
  toast('Photo deleted');
}

/* ---------- uploaded folder thumbnails (thumbnail-only images, hidden from the photo gallery) ---------- */
// Deletes an uploaded thumbnail (never a regular gallery photo) and forgets it locally.
async function discardCoverImage(imageId) {
  const cover = imageId && allImages.find(x => x.id === imageId && x.thumbnailOnly);
  if (!cover) return;
  try {
    await apiPost('/api/delete-photo', { imageId });
  } catch (err) {
    console.error('Could not delete the old folder thumbnail:', err);
    return;
  }
  allImages = allImages.filter(x => x.id !== imageId);
  const url = adminPhotoObjectUrls.get(imageId);
  if (url) { URL.revokeObjectURL(url); adminPhotoObjectUrls.delete(imageId); }
}

async function handleThumbnailUpload(file) {
  if (!file || !file.type.startsWith('image/')) { toast('Choose an image file for the thumbnail.', true); return; }
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  const folder = allFolders.find(f => f.id === selectedFolderId);
  if (!folder) { toast('Open a folder first, then upload its thumbnail.', true); return; }
  const previous = folder.thumbImageId || null;
  setUploadsBusy(true);
  toast('Uploading folder thumbnail…');
  try {
    const result = await uploadToStorage(file, null);
    const record = await recordUploadedPhoto(file, folder, result, { thumbnailOnly: true });
    const created = allImages[allImages.length - 1];
    if (!created || created.publicId !== record.publicId) throw new Error('Thumbnail was saved but could not be linked.');
    const batch = writeBatch(db);
    batch.update(doc(db, "galleryFolders", folder.id), { thumbImageId: created.id });
    addAdminLog(batch, 'photoAdminLogs', 'folder.thumbnail', folder.path, {
      folderId: folder.id,
      folderPath: folder.path,
      photoTitle: file.name,
      uploaded: true
    });
    await batch.commit();
    folder.thumbImageId = created.id;
    await discardCoverImage(previous);
    toast('Folder thumbnail set');
  } catch (err) {
    console.error(err);
    uiError(err.message, "Couldn't upload folder thumbnail");
  } finally {
    setUploadsBusy(false);
    refreshPhotosUi();
  }
}

async function removeUploadedThumbnail() {
  const folder = allFolders.find(f => f.id === selectedFolderId);
  const previous = folder?.thumbImageId || null;
  if (!folder || !allImages.some(x => x.id === previous && x.thumbnailOnly)) return;
  if (!await uiConfirm('The uploaded thumbnail will be permanently deleted. The folder goes back to the default icon.', { title: 'Remove thumbnail?', okText: 'Remove' })) return;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, "galleryFolders", folder.id), { thumbImageId: null });
    addAdminLog(batch, 'photoAdminLogs', 'folder.thumbnail', folder.path, {
      folderId: folder.id,
      folderPath: folder.path,
      removed: true,
      uploaded: true
    });
    await batch.commit();
    folder.thumbImageId = null;
    await discardCoverImage(previous);
    toast('Folder thumbnail removed');
  } catch (err) {
    uiError(err.message, "Couldn't remove folder thumbnail");
  } finally {
    refreshPhotosUi();
  }
}

uploadThumbBtn.addEventListener('click', () => {
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  thumbInputEl.click();
});
thumbInputEl.addEventListener('change', e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (file) void handleThumbnailUpload(file);
});
removeThumbBtn.addEventListener('click', () => { void removeUploadedThumbnail(); });

/* ---------- right-click menu ---------- */
let ctxMenuEl = null;
let ctxTarget = null;
function closeContextMenu() {
  if (!ctxMenuEl) return;
  ctxMenuEl.remove();
  ctxTarget?.classList.remove('ctx-open');
  ctxMenuEl = null;
  ctxTarget = null;
}
function openContextMenu(event, target, items) {
  event.preventDefault();
  closeContextMenu();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.setAttribute('role', 'menu');
  items.forEach(item => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ctx-item' + (item.danger ? ' danger' : '');
    button.setAttribute('role', 'menuitem');
    button.textContent = item.label;
    button.addEventListener('click', () => { closeContextMenu(); item.run(); });
    menu.appendChild(button);
  });
  menu.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const buttons = Array.from(menu.querySelectorAll('.ctx-item'));
    const next = buttons.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1);
    buttons[(next + buttons.length) % buttons.length].focus();
  });
  document.body.appendChild(menu);
  menu.style.left = Math.max(4, Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 4)) + 'px';
  menu.style.top = Math.max(4, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 4)) + 'px';
  target.classList.add('ctx-open');
  ctxMenuEl = menu;
  ctxTarget = target;
  menu.querySelector('.ctx-item').focus();
}
document.addEventListener('pointerdown', (e) => { if (ctxMenuEl && !ctxMenuEl.contains(e.target)) closeContextMenu(); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeContextMenu(); });
window.addEventListener('scroll', closeContextMenu, true);
window.addEventListener('resize', closeContextMenu);
window.addEventListener('blur', closeContextMenu);

async function signUploadWithRetry(meta) {
  const maxAttempts = 8;
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiPost('/api/sign-upload', meta);
    } catch (err) {
      const status = Number(err.status) || 0;
      const transient = status === 0 || status === 408 || status === 429 || status >= 500;
      if (!transient || attempt >= maxAttempts - 1) throw err;
      const base = err.retryAfter || Math.min(20, 2 ** (attempt + 1));
      const waitMs = (base + Math.random() * 1.5) * 1000;
      await new Promise(r => setTimeout(r, waitMs));
    }
  }
}

function putToSignedUrl(url, blob, { contentType, maxBytes, onProgress }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', contentType);
    if (maxBytes) xhr.setRequestHeader('x-goog-content-length-range', `1,${maxBytes}`);
    xhr.upload.onprogress = (e) => {
      if (onProgress && e.lengthComputable) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else {
        const err = new Error(`Storage upload failed (${xhr.status})`);
        err.status = xhr.status;
        err.permanent = xhr.status >= 400 && xhr.status < 500 && xhr.status !== 408 && xhr.status !== 429;
        reject(err);
      }
    };
    xhr.onerror = () => { const err = new Error('Network error during upload.'); err.status = 0; reject(err); };
    xhr.ontimeout = () => { const err = new Error('Upload timed out.'); err.status = 408; reject(err); };
    xhr.send(blob);
  });
}

async function uploadToStorageOnce(file, progress) {
  const pctEl = progress && typeof progress !== 'function' ? progress.querySelector('.upload-progress-pct') : null;
  const fillEl = progress && typeof progress !== 'function' ? progress.querySelector('.up-bar-fill') : null;
  let lastPct = -1;
  const report = typeof progress === 'function' ? progress : (pct) => {
    if (!progress || pct === lastPct) return;
    lastPct = pct;
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (fillEl) fillEl.style.width = pct + '%';
  };
  const s = await signUploadWithRetry({ contentType: file.type || '', fileName: file.name || '' });
  const thumbPromise = buildThumbBlob(file);

  await putToSignedUrl(s.uploadUrl, file, {
    contentType: s.contentType,
    maxBytes: s.maxBytes,
    onProgress: report
  });

  // Upload the 480 px preview thumbnail best-effort. If the browser could not
  // generate or upload it, /api/photo-image creates and caches it on first view.
  try {
    const thumbBlob = await thumbPromise;
    if (thumbBlob && s.thumbUploadUrl && thumbBlob.size <= (s.thumbMaxBytes || 2 * 1024 * 1024)) {
      await putToSignedUrl(s.thumbUploadUrl, thumbBlob, {
        contentType: s.thumbContentType || 'image/jpeg',
        maxBytes: s.thumbMaxBytes
      });
    }
  } catch (err) {
    console.warn('Pre-upload thumbnail skipped:', err?.message || err);
  }

  return { public_id: s.publicId, bytes: file.size };
}

async function uploadToStorage(originalFile, progress) {
  if (!originalFile || originalFile.size <= 0) {
    throw new Error('Photo file is empty.');
  }
  if (originalFile.size > MAX_UPLOAD_BYTES) {
    throw new Error('Photo exceeds the 40 MB upload limit.');
  }
  const maxAttempts = 3;
  for (let attempt = 0; ; attempt++) {
    try {
      return await uploadToStorageOnce(originalFile, progress);
    } catch (err) {
      const status = Number(err.status) || 0;
      const retryable = !err.permanent && (status === 0 || status === 408 || status === 429 || status >= 500);
      if (!retryable || attempt >= maxAttempts - 1) throw err;
      await new Promise(r => setTimeout(r, (2 ** (attempt + 1) + Math.random()) * 1000));
    }
  }
}

function makeProgressRow(file) {
  const row = document.createElement('div');
  row.className = 'upload-progress-row';
  row.innerHTML = `
    <div class="up-thumb"><img alt=""></div>
    <div class="up-meta">
      <span class="upload-progress-name">${escapeHtml(file.name)}</span>
      <div class="up-bar"><div class="up-bar-fill"></div></div>
    </div>
    <span class="upload-progress-pct">Waiting</span>`;
  try {
    const img = row.querySelector('img');
    const url = URL.createObjectURL(file);
    img.src = url;
    img.onload = () => URL.revokeObjectURL(url);
  } catch (e) { }
  uploadProgressListEl.appendChild(row);
  return row;
}

function markRow(row, ok, msg) {
  row.classList.add(ok ? 'done' : 'failed');
  row.querySelector('.upload-progress-pct').textContent = ok ? 'Done' : 'Failed';
  row.querySelector('.up-bar-fill').style.width = '100%';
  if (!ok && msg) {
    const e = document.createElement('span');
    e.className = 'up-error';
    e.textContent = msg;
    row.querySelector('.up-meta').appendChild(e);
  }
}

async function recordUploadedPhoto(file, folder, result, { thumbnailOnly = false } = {}) {
  const record = {
    folderId: folder.id,
    folderPath: folder.path,
    publicId: result.public_id,
    name: file.name,
    title: file.name.replace(/\.[^/.]+$/, '').replace(/[-_]/g, ' '),
    bytes: Number(result.bytes) || Number(file.size) || 0,
    ...(thumbnailOnly ? { thumbnailOnly: true } : {})
  };
  const docRef = doc(collection(db, "galleryImages"));
  await setDoc(docRef, { ...record, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  allImages.push({ id: docRef.id, ...record });
  return record;
}


// One activity entry for a whole upload (computer, folder, ZIP or Drive) instead of one per photo.
async function logUploadSummary({ source, count, failed = 0, bytes = 0, folders }) {
  if (!count) return;
  const paths = folders.map(f => f.path);
  const folderPath = commonFolderPath(paths);
  const batch = writeBatch(db);
  addAdminLog(batch, 'photoAdminLogs', 'photo.upload', folderPath || 'Multiple folders', {
    source,
    count,
    failed,
    sizeBytes: bytes,
    folderPath,
    folderCount: new Set(folders.map(f => f.id)).size
  });
  try {
    await batch.commit();
  } catch (err) {
    console.error('Could not save the upload activity entry:', err);
    toast('Photos were uploaded, but the activity log entry could not be saved.', true);
  }
}

let uploadsRunning = false;

function setUploadStatus(text) {
  uploadStatusEl.textContent = text;
  uploadStatusEl.classList.toggle('hidden', !text);
}

function setUploadsBusy(on) {
  uploadsRunning = on;
  if (!on) setUploadStatus('');
  [uploadPhotosBtn, uploadFolderBtn, driveBtnEl, chooseUploadFolderBtn, chooseUploadZipBtn, uploadThumbBtn, removeThumbBtn].forEach(b => { b.disabled = on; });
}

// entries: [{ file, folder }]. Callers have already checked uploadsRunning and set it.
async function runUploads(entries, source = 'computer') {
  setUploadStatus(`Uploading ${entries.length} photo${entries.length > 1 ? 's' : ''}…`);
  uploadProgressListEl.innerHTML = '';

  const rows = entries.map(e => makeProgressRow(e.file));
  let okCount = 0, next = 0, okBytes = 0;
  const okFolders = [];

  async function worker() {
    while (next < entries.length) {
      const i = next++;
      const { file, folder } = entries[i], row = rows[i];
      try {
        const result = await uploadToStorage(file, row);
        const saved = await recordUploadedPhoto(file, folder, result);
        refreshPhotosUiSoon();
        okCount++;
        okBytes += saved.bytes;
        okFolders.push(folder);
        markRow(row, true);
      } catch (err) {
        console.error(err);
        markRow(row, false, err.message);
      }
    }
  }
  await Promise.all([worker(), worker()]);

  const failed = entries.length - okCount;
  await logUploadSummary({ source, count: okCount, failed, bytes: okBytes, folders: okFolders });
  toast(failed ? `${okCount} uploaded, ${failed} failed` : `${okCount} photo${okCount > 1 ? 's' : ''} uploaded`, failed > 0);
  setUploadsBusy(false);
  setTimeout(() => { if (!uploadsRunning) uploadProgressListEl.innerHTML = ''; }, failed ? 12000 : 4000);
  refreshPhotosUi();
}

// Loose photos go into the folder that is currently open.
async function handleFiles(fileList) {
  if (!can('photos.upload')) return;
  const all = Array.from(fileList);
  const files = all.filter(f => f.type.startsWith('image/'));
  const skipped = all.length - files.length;
  if (skipped) toast(`${skipped} file${skipped > 1 ? 's' : ''} skipped (not an image)`, true);
  if (files.length === 0) return;
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  let folder = allFolders.find(f => f.id === selectedFolderId);
  if (!folder && selectedFolderId === null) {
    folder = await createFolder(null);
    if (!folder) return;
  }
  if (!folder) { toast('Choose a folder before uploading images.', true); return; }
  setUploadsBusy(true);
  await runUploads(files.map(file => ({ file, folder })));
}

const folderLabel = raw => String(raw ?? '').replace(/\//g, '-').replace(/\s+/g, ' ').trim().slice(0, 80).trim() || 'Untitled';

// items: [{ file, path }] where path is "Folder/Sub/photo.jpg". Every directory that
// holds a photo becomes a folder under parentId (null = top level).
async function handleFolderUpload(items, parentId, source = 'folder') {
  if (!can('photos.upload')) return;
  const imgs = items.filter(it => it.file.type.startsWith('image/'));
  if (imgs.length === 0) { toast('No photos found in that folder', true); return; }
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  const parentFolder = allFolders.find(f => f.id === parentId) || null;
  const nested = imgs.filter(it => it.path.split('/').filter(Boolean).length > 1);
  const loose = imgs.filter(it => it.path.split('/').filter(Boolean).length <= 1);
  if (loose.length && !parentFolder) toast(`${loose.length} loose photo${loose.length > 1 ? 's' : ''} skipped. Open a folder to upload photos without a folder`, true);

  setUploadsBusy(true);
  setUploadStatus('Creating folders…');
  const entries = [];
  try {
    const dirs = new Set();
    nested.forEach(it => {
      const parts = it.path.split('/').filter(Boolean).slice(0, -1);
      for (let i = 1; i <= parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
    });
    const used = new Map(); // parent key -> lowercase names already taken
    const takenAt = key => {
      if (!used.has(key)) used.set(key, new Set(key === '' ? childrenOf(parentId).map(f => f.name.toLowerCase()) : []));
      return used.get(key);
    };
    const nameFor = new Map();
    const orderedDirs = [...dirs].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
    const folderItems = orderedDirs.map(dir => {
      const parts = dir.split('/');
      const parentKey = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
      const base = folderLabel(parts[parts.length - 1]);
      let name = base, n = 2;
      const taken = takenAt(parentKey);
      while (taken.has(name.toLowerCase())) name = `${base.slice(0, 74)} (${n++})`;
      taken.add(name.toLowerCase());
      nameFor.set(dir, name);
      return { key: dir, name, parentKey: parentKey || null };
    });
    const made = folderItems.length ? await createFolderTree(folderItems, parentId) : new Map();
    nested.forEach(it => {
      const parts = it.path.split('/').filter(Boolean);
      entries.push({ file: it.file, folder: made.get(parts.slice(0, -1).join('/')) });
    });
    if (parentFolder) loose.forEach(it => entries.push({ file: it.file, folder: parentFolder }));
    const tops = folderItems.filter(it => it.parentKey === null).map(it => made.get(it.key));
    if (!parentId && tops.length === 1) { selectedFolderId = tops[0].id; refreshPhotosUi(); }
  } catch (err) {
    console.error(err);
    setUploadsBusy(false);
    refreshPhotosUi();
    uiError(err.message || 'Could not create the folders.', 'Folder upload failed');
    return;
  }
  if (!entries.length) { setUploadsBusy(false); refreshPhotosUi(); return; }
  await runUploads(entries, source);
}

async function handleZipUpload(zipFile, parentId) {
  if (!can('photos.upload')) return;
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  if (zipFile.size > 250 * 1024 * 1024) { toast('ZIP files must be 250 MB or smaller.', true); return; }
  if (!window.JSZip) { toast('The ZIP reader could not be loaded. Refresh and try again.', true); return; }

  try {
    const archive = await window.JSZip.loadAsync(zipFile, { checkCRC32: false });
    const imageEntries = Object.values(archive.files).filter(entry => {
      if (entry.dir) return false;
      return /\.(jpe?g|png|webp)$/i.test(entry.name);
    });
    if (!imageEntries.length) { toast('No JPG, PNG or WebP images were found in that ZIP.', true); return; }
    if (imageEntries.length > 500) { toast('A ZIP can contain at most 500 images per upload.', true); return; }

    const zipBaseName = folderLabel(zipFile.name.replace(/\.zip$/i, ''));
    const items = await Promise.all(imageEntries.map(async entry => {
      const path = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
      const blob = await entry.async('blob');
      const ext = path.split('.').pop().toLowerCase();
      const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : 'image/webp';
      const file = new File([blob], path.split('/').pop(), { type: mime, lastModified: zipFile.lastModified || Date.now() });
      return { file, path };
    }));

    if (!parentId) {
      const hasNestedItems = items.some(item => item.path.includes('/'));
      if (!hasNestedItems) {
        items.forEach(item => { item.path = `${zipBaseName}/${item.path}`; });
      } else {
        items.forEach(item => {
          if (!item.path.includes('/')) item.path = `${zipBaseName}/${item.path}`;
        });
      }
    }
    await handleFolderUpload(items, parentId, 'zip');
  } catch (err) {
    console.error('ZIP upload failed:', err);
    toast(err.message || 'Could not read this ZIP file.', true);
  }
}

const currentParentId = () => (allFolders.some(f => f.id === selectedFolderId) ? selectedFolderId : null);

function closeFolderUploadMenu() {
  folderUploadMenuEl.classList.add('hidden');
  uploadFolderBtn.setAttribute('aria-expanded', 'false');
}

uploadPhotosBtn.addEventListener('click', () => {
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  fileInputEl.click();
});
uploadFolderBtn.addEventListener('click', () => {
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  const open = folderUploadMenuEl.classList.contains('hidden');
  folderUploadMenuEl.classList.toggle('hidden', !open);
  uploadFolderBtn.setAttribute('aria-expanded', String(open));
});
chooseUploadFolderBtn.addEventListener('click', () => {
  closeFolderUploadMenu();
  if (!uploadsRunning) folderInputEl.click();
});
chooseUploadZipBtn.addEventListener('click', () => {
  closeFolderUploadMenu();
  if (!uploadsRunning) zipInputEl.click();
});
document.addEventListener('click', e => {
  if (!e.target.closest('.upload-folder-wrap')) closeFolderUploadMenu();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeFolderUploadMenu();
});
fileInputEl.addEventListener('change', (e) => { void handleFiles(e.target.files); e.target.value = ''; });
folderInputEl.addEventListener('change', (e) => {
  const items = Array.from(e.target.files).map(file => ({ file, path: file.webkitRelativePath || file.name }));
  e.target.value = '';
  void handleFolderUpload(items, currentParentId());
});
zipInputEl.addEventListener('change', e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (file) void handleZipUpload(file, currentParentId());
});
document.addEventListener('paste', (e) => {
  const photosSection = document.getElementById('photos-section');
  const photosLogsPane = document.getElementById('photos-logs-pane');
  if (!photosSection || photosSection.classList.contains('hidden') || (photosLogsPane && !photosLogsPane.classList.contains('hidden'))) return;
  if (!can('photos.upload')) return;
  const imgs = Array.from(e.clipboardData?.files || []).filter(f => f.type.startsWith('image/'));
  if (imgs.length) handleFiles(imgs);
});

async function readEntryFiles(entry, base, out) {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    out.push({ file, path: base + file.name });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    let batch;
    do {
      batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      for (const child of batch) await readEntryFiles(child, `${base}${entry.name}/`, out);
    } while (batch.length);
  }
}
// Must be called synchronously from the drop event: the DataTransfer is emptied afterwards.
function collectDropped(dt) {
  const entries = Array.from(dt.items || []).map(i => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
  const plain = Array.from(dt.files || []).map(file => ({ file, path: file.name }));
  return (async () => {
    if (!entries.length) return plain;
    const out = [];
    for (const entry of entries) await readEntryFiles(entry, '', out);
    return out;
  })();
}

let internalDrag = false;
document.addEventListener('dragstart', () => { internalDrag = true; });
document.addEventListener('dragend', () => { internalDrag = false; });
document.addEventListener('pointerdown', () => { internalDrag = false; }, true);

const isFileDrag = e => !internalDrag && Array.from(e.dataTransfer?.types || []).includes('Files');
const canDropUpload = () => {
  const photosSection = document.getElementById('photos-section');
  const photosLogsPane = document.getElementById('photos-logs-pane');
  return can('photos.upload')
    && !!photosSection && !photosSection.classList.contains('hidden')
    && (!photosLogsPane || photosLogsPane.classList.contains('hidden'))
    && !document.querySelector('.modal-overlay:not(.hidden)');
};

function showDropOverlay() {
  const folder = allFolders.find(f => f.id === selectedFolderId);
  const [title, hint] = uploadsRunning
    ? ['An upload is already running', 'Wait for it to finish, then drop again.']
    : folder
      ? [`Drop to upload to ${folder.path}`, 'Folders become subfolders. JPG, PNG, WebP (up to 40 MB, uncompressed).']
      : selectedFolderId === UNSORTED
        ? ['Open a folder to upload', 'Photos cannot be added to Unsorted.']
        : ['Drop folders to upload', 'Open a folder first to upload loose photos.'];
  document.getElementById('drop-overlay-title').textContent = title;
  document.getElementById('drop-overlay-hint').textContent = hint;
  dropOverlayEl.classList.remove('hidden');
}
const hideDropOverlay = () => dropOverlayEl.classList.add('hidden');

window.addEventListener('dragenter', e => {
  if (!isFileDrag(e) || !canDropUpload()) return;
  e.preventDefault();
  showDropOverlay();
});
window.addEventListener('dragover', e => {
  if (!isFileDrag(e) || !canDropUpload()) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  if (dropOverlayEl.classList.contains('hidden')) showDropOverlay();
});
dropOverlayEl.addEventListener('dragleave', e => {
  if (!dropOverlayEl.contains(e.relatedTarget)) hideDropOverlay();
});
window.addEventListener('dragend', hideDropOverlay);
dropOverlayEl.addEventListener('click', hideDropOverlay);
window.addEventListener('keydown', e => { if (e.key === 'Escape') hideDropOverlay(); });

window.addEventListener('drop', async e => {
  hideDropOverlay();
  if (!isFileDrag(e) || !canDropUpload()) return;
  e.preventDefault();
  if (uploadsRunning) { toast('Please wait for the current upload to finish', true); return; }
  if (selectedFolderId === UNSORTED) return;
  const list = await collectDropped(e.dataTransfer);
  const inFolder = allFolders.some(f => f.id === selectedFolderId);
  const loose = list.filter(it => !it.path.includes('/'));
  const nested = list.filter(it => it.path.includes('/'));
  if (loose.length) {
    if (inFolder) await handleFiles(loose.map(it => it.file));
    else toast('Open a folder to upload loose photos. At the top level you can only upload folders.', true);
  }
  if (nested.length) await handleFolderUpload(nested, currentParentId());
});

const refreshPhotosUiSoon = (() => {
  let timer = null;
  return () => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; refreshPhotosUi(); }, 700);
  };
})();

// Parents always come before their children in `items`. Nothing is added to local
// state until every Firestore write has succeeded.
async function createFolderTree(items, rootParentId) {
  const rootParent = allFolders.find(f => f.id === rootParentId) || null;
  const made = new Map();
  const created = [];
  items.forEach(it => {
    const parent = it.parentKey === null || it.parentKey === undefined ? rootParent : made.get(it.parentKey);
    const ref = doc(collection(db, "galleryFolders"));
    const path = parent ? `${parent.path}/${it.name}` : it.name;
    const folder = { id: ref.id, name: it.name, parentId: parent ? parent.id : null, path };
    const order = nextFolderOrder(folder.parentId, allFolders.concat(created.map(c => c.folder)));
    if (order !== null) folder.order = order;
    made.set(it.key, folder);
    created.push({ folder, parentPath: parent ? parent.path : undefined });
  });
  const CHUNK = 150;
  for (let i = 0; i < created.length; i += CHUNK) {
    const batch = writeBatch(db);
    created.slice(i, i + CHUNK).forEach(({ folder, parentPath }) => {
      batch.set(doc(db, "galleryFolders", folder.id), { name: folder.name, parentId: folder.parentId, path: folder.path, ...(Number.isFinite(folder.order) ? { order: folder.order } : {}), createdAt: serverTimestamp() });
      if (created.length === 1) addAdminLog(batch, 'photoAdminLogs', 'folder.create', folder.path, { folderId: folder.id, folderName: folder.name, parentPath });
    });
    if (i === 0 && created.length > 1) {
      const top = created[0];
      addAdminLog(batch, 'photoAdminLogs', 'folder.create', top.folder.path, { count: created.length, folderName: top.folder.name, parentPath: top.parentPath });
    }
    await batch.commit();
  }
  created.forEach(({ folder }) => allFolders.push(folder));
  refreshPhotosUi();
  return made;
}

initDriveImport({
  button: driveBtnEl,
  maxBytes: MAX_UPLOAD_BYTES,
  getFolders: () => allFolders,
  getCurrentFolderId: currentParentId,
  getUserEmail: () => auth.currentUser?.email || '',
  isBusy: () => uploadsRunning,
  setBusy(on) {
    setUploadsBusy(on);
    if (!on) refreshPhotosUi();
  },
  createFolderTree,
  async uploadPhoto(file, folder, onProgress) {
    const result = await uploadToStorage(file, onProgress);
    const saved = await recordUploadedPhoto(file, folder, result);
    refreshPhotosUiSoon();
    return saved;
  },
  logImport: ({ count, failed, bytes, folders }) => logUploadSummary({ source: 'drive', count, failed, bytes, folders }),
  showFolder(folderId) {
    selectedFolderId = folderId;
    refreshPhotosUi();
  },
  toast,
  alert: uiError
});


  function stop() {
    if (adminPhotoObserver) { adminPhotoObserver.disconnect(); adminPhotoObserver = null; }
    closePhotoViewer();
    for (const url of adminPhotoObjectUrls.values()) URL.revokeObjectURL(url);
    adminPhotoObjectUrls.clear();
    photosTabLoaded = false;
  }

  async function openPhotoById(imageId) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const image = allImages.find(item => item.id === imageId);
      if (image) {
        openFolder(image.folderId || UNSORTED);
        void openPhotoViewer(imageId);
        return true;
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    return false;
  }

  return {
    load: loadPhotosTabData,
    clearCache: clearGalleryCache,
    stop,
    openPhotoById,
    get isLoaded() { return photosTabLoaded; }
  };
}
