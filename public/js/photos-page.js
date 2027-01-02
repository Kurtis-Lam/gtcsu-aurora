import { AuroraAuth } from './load-components.js';
import { buildZip } from './zip-store.js';
import { API_BASE, apiFetch } from './api-config.js';
import { fetchPhotoBlob, formatBytes } from './photo-loader.js';
import { escapeHtml, formatDate } from './util.js';
import { readPhotoCache, readCachedThumb, storeCachedThumb, preloadPhotos, getPhotoBackendNotice, getPhotoCacheGeneration, isPhotoCacheSessionCurrent } from './preload.js';

const CONSENT_VERSION = '2026-12-v1';

const authContainer = document.getElementById('auth-container');
const galleryContent = document.getElementById('gallery-content');
const gridEl = document.getElementById('photos-grid');
const filtersEl = document.getElementById('folder-filters');
const countEl = document.getElementById('selected-count');
const downloadBtn = document.getElementById('download-zip-btn');
const downloadLabel = document.getElementById('download-btn-label');
const clearBtn = document.getElementById('clear-selection-btn');
const previewBtn = document.getElementById('preview-btn');
const previewLabel = document.getElementById('preview-btn-label');
const viewGridBtn = document.getElementById('view-grid-btn');
const viewRowsBtn = document.getElementById('view-rows-btn');
const viewGridLabel = document.getElementById('view-grid-label');
const viewRowsLabel = document.getElementById('view-rows-label');
const sortSelect = document.getElementById('sort-select');
const sortDirBtn = document.getElementById('sort-dir-btn');
const sortLabel = document.getElementById('sort-label');
const progressModal = document.getElementById('progress-modal');
const progressBar = document.getElementById('progress-bar');
const progressLabel = document.getElementById('progress-label');
const progressPercent = document.getElementById('progress-percent');
const progressFill = document.getElementById('progress-fill');
const statusBanner = document.getElementById('status-banner');
const folderListEl = document.getElementById('folder-list');
const viewToolbarEl = document.getElementById('view-toolbar');
const actionBarEl = document.getElementById('action-bar');

const lightbox = document.getElementById('lightbox');
const lightboxImg = document.getElementById('lightbox-img');
const lightboxTitle = document.getElementById('lightbox-title');
const lightboxMeta = document.getElementById('lightbox-meta');
const lightboxCounter = document.getElementById('lightbox-counter');
const lightboxPrev = document.getElementById('lightbox-prev');
const lightboxNext = document.getElementById('lightbox-next');
const lightboxDownloadBtn = document.getElementById('lightbox-download-btn');
const lightboxDownloadLabel = document.getElementById('lightbox-download-label');

const consentModal = document.getElementById('consent-modal');
const consentCheckbox = document.getElementById('consent-checkbox');
const consentAccept = document.getElementById('consent-accept');
const consentCancel = document.getElementById('consent-cancel');
const consentCount = document.getElementById('consent-count');

let currentLang = localStorage.getItem('aurora_lang') || 'en';
let busy = false;
let lastMessage = null;
let galleryLoaderRaf = 0;
let galleryLoaderValue = 0;
let galleryLoaderTarget = 0;
let galleryLoaderLastTs = 0;
let lastStatus = null;
let pendingDownload = null;
let lightboxImage = null;
let lightboxList = [];
const viewCache = new Map();
const VIEW_CACHE_MAX = 8;
const DOWNLOAD_CONCURRENCY = 2;
const PHOTOS_PER_ZIP = 20;
const BUSY_RETRY_LIMIT = 8;

const T = {
  en: {
    unsorted: 'Unsorted',
    grid: 'Grid',
    rows: 'Rows',
    sortBy: 'Sort by',
    sortName: 'Name',
    sortSize: 'Size',
    sortDate: 'Date added',
    colName: 'Name',
    colSize: 'Size',
    colFolder: 'Folder',
    colDate: 'Added',
    ascending: 'Ascending',
    descending: 'Descending',
    preview: 'Preview',
    prev: 'Previous photo',
    next: 'Next photo',
    selected: (n) => `${n} selected`,
    downloadSelected: (n) => (n > 1 ? `Download ${n} photos (ZIP)` : n === 1 ? 'Download 1 photo' : 'Download selected'),
    download: 'Download',
    preparing: 'Preparing protected files…',
    progress: (done, total) => `Preparing photo ${Math.min(done + 1, total)} of ${total}`,
    packaging: 'Packaging ZIP file…',
    loading: 'Preparing gallery',
    loadFail: 'Failed to load photos. Please refresh and try again.',
    backendDown: (time) => `The gallery backend is being rate limited right now. Please come back after ${time}.`,
    empty: 'No photos available in this folder.',
    folders: 'Folders',
    allFolders: 'All folders',
    folderCount: (n) => (n === 1 ? '1 folder' : `${n} folders`),
    noFolders: 'No folders available yet.',
    photoCount: (n) => (n === 1 ? '1 photo' : `${n} photos`),
    untitled: 'Untitled',
    gallery: 'Gallery',
    photo: 'Photo',
    unavailable: 'unavailable',
    downloadPhoto: 'Download this photo',
    consentCount: (n) => (n === 1 ? 'You are about to download 1 photo.' : `You are about to download ${n} photos.`),
    done: (n) => (n === 1 ? 'Your photo has been downloaded.' : `${n} photos have been downloaded.`),
    failed: (m) => `Download failed: ${m}`,
    partSaved: (done, total) => `${done} of ${total} photos were saved before it stopped.`,
    waiting: 'The server is busy. Waiting to retry…',
    tabTitle: 'Downloading photos',
    BUSY: 'The server is busy. Please try again in a minute.'
  },
  zh: {
    unsorted: '未分類',
    grid: '網格',
    rows: '列表',
    sortBy: '排序方式',
    sortName: '名稱',
    sortSize: '檔案大小',
    sortDate: '加入日期',
    colName: '名稱',
    colSize: '大小',
    colFolder: '資料夾',
    colDate: '加入日期',
    ascending: '由小到大',
    descending: '由大到小',
    preview: '預覽',
    prev: '上一張',
    next: '下一張',
    selected: (n) => `已選擇 ${n} 張`,
    downloadSelected: (n) => (n > 1 ? `下載 ${n} 張相片 (ZIP)` : n === 1 ? '下載 1 張相片' : '下載所選相片'),
    download: '下載',
    preparing: '正在準備受保護的檔案…',
    progress: (done, total) => `正在準備第 ${Math.min(done + 1, total)} 張，共 ${total} 張`,
    packaging: '正在壓縮 ZIP 檔案…',
    loading: '正在準備相片庫',
    loadFail: '載入相片失敗，請重新整理後再試。',
    backendDown: (time) => `相片庫後端正受到流量限制，請於 ${time} 後再試。`,
    empty: '此資料夾暫無相片。',
    folders: '資料夾',
    allFolders: '所有資料夾',
    folderCount: (n) => `${n} 個資料夾`,
    noFolders: '暫無資料夾。',
    photoCount: (n) => `${n} 張相片`,
    untitled: '無標題',
    gallery: '相片庫',
    photo: '相片',
    unavailable: '無法顯示',
    downloadPhoto: '下載此相片',
    consentCount: (n) => `你即將下載 ${n} 張相片。`,
    done: (n) => `已下載 ${n} 張相片。`,
    failed: (m) => `下載失敗：${m}`,
    partSaved: (done, total) => `中斷前已儲存 ${done} / ${total} 張相片。`,
    waiting: '伺服器繁忙，稍後自動重試…',
    tabTitle: '正在下載相片',
    BUSY: '伺服器繁忙，請一分鐘後再試。'
  }
};
const t = () => T[currentLang];

let allImages = [];
let coverImages = [];

// Images flagged thumbnailOnly are folder thumbnails: they feed the folder cards but never the photo grid, counts or downloads.
function setImages(list) {
  const images = Array.isArray(list) ? list : [];
  allImages = images.filter(img => !img.thumbnailOnly);
  coverImages = images.filter(img => img.thumbnailOnly);
}
let allFolders = [];
let activeFolderId = null;
let galleryLoaded = false;
const selectedImageIds = new Set();
let currentImageId = null;
let viewMode = 'grid';
let sortKey = 'name';
let sortDir = 'asc';
const UNSORTED = '__unsorted__';

try {
  const savedView = localStorage.getItem('aurora_photos_view');
  const savedSort = localStorage.getItem('aurora_photos_sort');
  const savedDir = localStorage.getItem('aurora_photos_dir');
  if (savedView === 'grid' || savedView === 'rows') viewMode = savedView;
  if (['name', 'size', 'date'].includes(savedSort)) sortKey = savedSort;
  if (savedDir === 'asc' || savedDir === 'desc') sortDir = savedDir;
} catch { }

function savePrefs() {
  try {
    localStorage.setItem('aurora_photos_view', viewMode);
    localStorage.setItem('aurora_photos_sort', sortKey);
    localStorage.setItem('aurora_photos_dir', sortDir);
  } catch { }
}


const CHECK_BADGE = '<span class="select-badge" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg></span>';

document.getElementById('google-signin-btn').addEventListener('click', () => AuroraAuth.signIn());

function formatRetryTime(timestamp) {
  try {
    return `${new Intl.DateTimeFormat(currentLang === 'zh' ? 'zh-HK' : 'en-GB', {
      dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Hong_Kong'
    }).format(new Date(timestamp))} (HKT)`;
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

function stopGalleryLoader() {
  if (galleryLoaderRaf) cancelAnimationFrame(galleryLoaderRaf);
  galleryLoaderRaf = 0;
  galleryLoaderLastTs = 0;
}

function paintGalleryLoader() {
  const loader = gridEl.querySelector('.gallery-loader');
  if (!loader) { stopGalleryLoader(); return; }
  const clamped = Math.max(0, Math.min(100, galleryLoaderValue));
  const whole = Math.round(clamped);
  const fill = loader.querySelector('.gallery-loader-fill');
  const pct = loader.querySelector('.gallery-loader-pct');
  if (fill) fill.style.transform = `scaleX(${(clamped / 100).toFixed(4)})`;
  if (pct) pct.textContent = `${whole}%`;
  loader.setAttribute('aria-valuenow', String(whole));
}

function tickGalleryLoader(now) {
  const loader = gridEl.querySelector('.gallery-loader');
  if (!loader) { stopGalleryLoader(); return; }
  const dt = Math.min(64, now - (galleryLoaderLastTs || now));
  galleryLoaderLastTs = now;
  if (galleryLoaderValue < galleryLoaderTarget) {
    galleryLoaderValue += Math.max(0.25, (galleryLoaderTarget - galleryLoaderValue) * 0.14) * (dt / 16);
    if (galleryLoaderValue > galleryLoaderTarget) galleryLoaderValue = galleryLoaderTarget;
  } else if (galleryLoaderValue < 90) {
    galleryLoaderValue += (90 - galleryLoaderValue) * (dt / 4200);
  }
  paintGalleryLoader();
  galleryLoaderRaf = requestAnimationFrame(tickGalleryLoader);
}

function showGalleryLoader(target = 18) {
  lastMessage = { key: 'loading', isError: false, arg: undefined };
  folderListEl.style.display = 'none';
  gridEl.style.display = '';
  viewToolbarEl.style.display = activeFolderId === null ? 'none' : '';
  actionBarEl.style.display = activeFolderId === null ? 'none' : '';
  if (!gridEl.querySelector('.gallery-loader')) {
    const label = escapeHtml(t().loading);
    gridEl.innerHTML = `<div class="gallery-loader" role="progressbar" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="8">
      <div class="gallery-loader-head">
        <div class="gallery-loader-meta">
          <span class="gallery-loader-label">${label}</span>
          <span class="gallery-loader-pct">8%</span>
        </div>
        <div class="gallery-loader-track"><div class="gallery-loader-fill"></div></div>
      </div>
      <div class="gallery-skeleton-grid" aria-hidden="true">
        <div class="gallery-skeleton-card"></div>
        <div class="gallery-skeleton-card"></div>
        <div class="gallery-skeleton-card"></div>
        <div class="gallery-skeleton-card"></div>
        <div class="gallery-skeleton-card"></div>
        <div class="gallery-skeleton-card"></div>
      </div>
    </div>`;
    galleryLoaderValue = 8;
  } else {
    const labelEl = gridEl.querySelector('.gallery-loader-label');
    if (labelEl) labelEl.textContent = t().loading;
  }
  galleryLoaderTarget = Math.max(galleryLoaderTarget, target);
  if (!galleryLoaderRaf) {
    galleryLoaderLastTs = 0;
    galleryLoaderRaf = requestAnimationFrame(tickGalleryLoader);
  }
}

function showMessage(key, isError, arg) {
  if (key === 'loading' && !isError) {
    showGalleryLoader(galleryLoaderTarget || 18);
    return;
  }
  stopGalleryLoader();
  lastMessage = { key, isError, arg };
  const entry = t()[key];
  const text = typeof entry === 'function' ? entry(formatRetryTime(arg)) : entry;
  folderListEl.style.display = 'none';
  gridEl.style.display = '';
  viewToolbarEl.style.display = activeFolderId === null ? 'none' : '';
  actionBarEl.style.display = activeFolderId === null ? 'none' : '';
  gridEl.innerHTML = `<p style="grid-column:1/-1; text-align:center; color:${isError ? '#ff6b6b' : 'rgba(223,246,242,0.5)'}; padding:40px;">${escapeHtml(text)}</p>`;
}

function showStatus(kind, text) {
  lastStatus = { kind, text };
  statusBanner.className = `status-banner active ${kind}`;
  statusBanner.textContent = text;
}

function hideStatus() {
  lastStatus = null;
  statusBanner.className = 'status-banner';
  statusBanner.textContent = '';
}

const BASE_TITLE = document.title;
let wakeLock = null;

function showProgress(label, ratio) {
  progressModal.classList.add('active');
  progressLabel.textContent = label;
  const percent = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  progressPercent.textContent = `${percent}%`;
  progressFill.style.width = `${percent}%`;
  progressBar.setAttribute('aria-valuenow', String(percent));
  // Visible in the tab strip, so progress can be followed from another tab.
  document.title = `${percent}% · ${t().tabTitle}`;
}

function hideProgress() {
  progressModal.classList.remove('active');
  progressFill.style.width = '0';
  progressBar.setAttribute('aria-valuenow', '0');
  document.title = BASE_TITLE;
}

// Closing or reloading the tab mid-download loses the in-memory files, so ask the browser to confirm.
function warnBeforeUnload(e) {
  e.preventDefault();
  e.returnValue = '';
}

async function holdScreenAwake() {
  try {
    if ('wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch (_) { /* not supported or denied: the download still works */ }
}

function releaseScreen() {
  try { if (wakeLock) wakeLock.release(); } catch (_) { /* ignore */ }
  wakeLock = null;
}

document.addEventListener('visibilitychange', () => {
  // The browser drops the wake lock when the tab is hidden; take it back when the person returns.
  if (busy && document.visibilityState === 'visible') holdScreenAwake();
});

const imageObjectUrls = new Set();
const thumbUrls = new Map();
let lightboxObjectUrl = null;
let lightboxFetchSequence = 0;

function revokeImageObjectUrls(keepThumbs = false) {
  if (!keepThumbs) {
    for (const url of imageObjectUrls) URL.revokeObjectURL(url);
    imageObjectUrls.clear();
    thumbUrls.clear();
  }
  if (lightboxObjectUrl) URL.revokeObjectURL(lightboxObjectUrl);
  lightboxObjectUrl = null;
  lightboxImg.removeAttribute('src');
}

async function fetchProtectedImage(imageId, variant, user, options = {}) {
  if (!user) throw new Error('A verified school account is required.');
  return fetchPhotoBlob(imageId, variant, () => user.getIdToken(), { ...options, userKey: user.uid });
}

function applyKnownThumbnail(imageEl) {
  const known = thumbUrls.get(imageEl.dataset.photoImage);
  if (!known) return false;
  imageEl.src = known;
  imageEl.dataset.loaded = 'true';
  return true;
}

async function loadThumbnail(imageEl) {
  if (imageEl.dataset.loading === 'true' || imageEl.dataset.loaded === 'true') return;
  if (applyKnownThumbnail(imageEl)) return;
  const directUrl = [...allImages, ...coverImages].find(image => image.id === imageEl.dataset.photoImage)?.thumbUrl;
  if (directUrl && imageEl.dataset.direct !== 'failed') {
    imageEl.referrerPolicy = 'no-referrer';
    imageEl.addEventListener('error', () => {
      imageEl.dataset.direct = 'failed';
      imageEl.dataset.loaded = 'false';
      loadThumbnail(imageEl);
    }, { once: true });
    imageEl.src = directUrl;
    imageEl.dataset.loaded = 'true';
    return;
  }
  imageEl.dataset.loading = 'true';
  const user = AuroraAuth.getUser();
  const generation = getPhotoCacheGeneration();
  try {
    if (!isPhotoCacheSessionCurrent(user, generation)) return;
    const imageId = imageEl.dataset.photoImage;
    let blob = await readCachedThumb(imageId, user.uid);
    if (!isPhotoCacheSessionCurrent(user, generation)) return;
    if (!blob) {
      blob = await fetchProtectedImage(imageId, 'thumb', user, {
        priority: true,
        isCancelled: () => !imageEl.isConnected || !isPhotoCacheSessionCurrent(user, generation)
      });
      if (!isPhotoCacheSessionCurrent(user, generation)) return;
      await storeCachedThumb(imageId, blob, generation, user.uid);
    }
    if (!isPhotoCacheSessionCurrent(user, generation)) return;
    const objectUrl = URL.createObjectURL(blob);
    if (!imageEl.isConnected || !isPhotoCacheSessionCurrent(user, generation)) { URL.revokeObjectURL(objectUrl); return; }
    const raced = thumbUrls.get(imageId);
    if (raced) { URL.revokeObjectURL(objectUrl); imageEl.src = raced; imageEl.dataset.loaded = 'true'; return; }
    imageObjectUrls.add(objectUrl);
    thumbUrls.set(imageId, objectUrl);
    imageEl.src = objectUrl;
    imageEl.dataset.loaded = 'true';
  } catch {
    if (imageEl.isConnected) imageEl.alt = `${imageEl.alt} (${t().unavailable})`;
  } finally {
    imageEl.dataset.loading = 'false';
  }
}

const thumbnailObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver(entries => entries.forEach(entry => {
    if (entry.isIntersecting) {
      thumbnailObserver.unobserve(entry.target);
      loadThumbnail(entry.target);
    }
  }), { rootMargin: '1500px' })
  : null;

function observeThumbnails(root = gridEl) {
  root.querySelectorAll('img[data-photo-image]').forEach(imageEl => {
    if (applyKnownThumbnail(imageEl)) return;
    if (thumbnailObserver) thumbnailObserver.observe(imageEl);
    else loadThumbnail(imageEl);
  });
}

async function initGallery() {
  galleryLoaded = true;
  const user = AuroraAuth.getUser();
  const cached = user ? readPhotoCache(user.uid) : null;
  if (cached) {
    stopGalleryLoader();
    setImages(cached.images);
    allFolders = cached.folders;
    renderFilters();
    renderGallery();
  } else {
    galleryLoaderTarget = 32;
    showMessage('loading', false);
  }
  try {
    const fresh = await preloadPhotos(user);
    if (!fresh || AuroraAuth.getUser()?.uid !== user?.uid) throw new Error('Could not load photos');
    if (!cached && gridEl.querySelector('.gallery-loader')) {
      galleryLoaderTarget = 100;
      galleryLoaderValue = 100;
      paintGalleryLoader();
      stopGalleryLoader();
    }
    const changed = !cached || JSON.stringify(cached.images) !== JSON.stringify(fresh.images)
      || JSON.stringify(cached.folders) !== JSON.stringify(fresh.folders);
    setImages(fresh.images);
    allFolders = fresh.folders;
    if (changed) {
      renderFilters();
      renderGallery();
    }
  } catch (err) {
    if (AuroraAuth.getUser()?.uid !== user?.uid) return;
    console.error("Failed to load gallery:", err);
    const notice = getPhotoBackendNotice();
    if (notice) {
      if (cached) {
        showStatus('error', t().backendDown(formatRetryTime(notice.retryAt)));
      } else {
        galleryLoaded = false;
        showMessage('backendDown', true, notice.retryAt);
      }
      return;
    }
    if (!cached) {
      galleryLoaded = false;
      showMessage('loadFail', true);
    }
  }
}

// Top-level folders follow the order the admin sets in the panel (unordered ones last, A-Z).
// Subfolders are always sorted by name: digit-leading names first in numeric order (001, 002, 10),
// then everything else alphabetically (abc, xyz). Subfolders are only listed inside their parent.
function parentOf(folder) {
  return folder?.parentId ? allFolders.find(f => f.id === folder.parentId) || null : null;
}

function folderDisplayName(folder, lang = currentLang) {
  if (!folder) return '';
  if (lang === 'zh') return folder.nameZh || folder.name || '';
  return folder.name || folder.nameZh || '';
}

function folderDisplayPath(folderId, fallbackPath = '') {
  if (!folderId) return fallbackPath || t().gallery;
  const trail = [];
  const seen = new Set();
  for (let f = allFolders.find(x => x.id === folderId); f && !seen.has(f.id); f = allFolders.find(x => x.id === f.parentId)) {
    seen.add(f.id);
    trail.unshift(folderDisplayName(f));
  }
  return trail.length ? trail.join('/') : (fallbackPath || t().gallery);
}

function childFolders(parentId) {
  const byName = (a, b) => {
    const na = String(folderDisplayName(a)).trim();
    const nb = String(folderDisplayName(b)).trim();
    const aNum = /^\d/.test(na);
    const bNum = /^\d/.test(nb);
    if (aNum !== bNum) return aNum ? -1 : 1;
    return na.localeCompare(nb, undefined, { numeric: true, sensitivity: 'base' })
      || na.localeCompare(nb)
      || (na < nb ? -1 : na > nb ? 1 : 0);
  };
  const orderOf = f => (Number.isFinite(f.order) ? f.order : Infinity);
  const byOrder = (a, b) => {
    const oa = orderOf(a), ob = orderOf(b);
    return oa !== ob ? (oa < ob ? -1 : 1) : byName(a, b);
  };
  return allFolders
    .filter(f => (parentOf(f)?.id ?? null) === parentId)
    .sort(parentId === null ? byOrder : byName);
}

function totalPhotoCount(folderId) {
  const ids = new Set([folderId]);
  const queue = [folderId];
  while (queue.length) {
    childFolders(queue.pop()).forEach(child => {
      if (ids.has(child.id)) return;
      ids.add(child.id);
      queue.push(child.id);
    });
  }
  return allImages.filter(img => ids.has(img.folderId)).length;
}

function isInsideFolder(folderId, ancestorId) {
  const seen = new Set();
  for (let f = allFolders.find(x => x.id === folderId); f && !seen.has(f.id); f = allFolders.find(x => x.id === f.parentId)) {
    if (f.id === ancestorId) return true;
    seen.add(f.id);
  }
  return false;
}

function hasUnsorted() {
  return allImages.some(img => !img.folderId);
}

function ensureActiveFolder() {
  const valid = (activeFolderId === UNSORTED && hasUnsorted())
    || allFolders.some(folder => folder.id === activeFolderId);
  if (!valid) activeFolderId = null;
}

function renderFilters() {
  ensureActiveFolder();
  if (activeFolderId === null) {
    filtersEl.innerHTML = `<h2 class="folder-title">📁 ${escapeHtml(t().folders)}</h2>`;
    return;
  }
  const folder = allFolders.find(f => f.id === activeFolderId);
  const name = activeFolderId === UNSORTED ? t().unsorted : folderDisplayName(folder);
  const parent = parentOf(folder);
  const backLabel = parent ? folderDisplayName(parent) : t().allFolders;
  filtersEl.innerHTML = `<button type="button" class="folder-back-btn" data-folder-back>← ${escapeHtml(backLabel)}</button><h2 class="folder-title">📁 ${escapeHtml(name)}</h2>`;
}

filtersEl.addEventListener('click', (e) => {
  if (!e.target.closest('[data-folder-back]')) return;
  openFolder(parentOf(allFolders.find(f => f.id === activeFolderId))?.id ?? null);
});

function openFolder(folderId) {
  activeFolderId = folderId;
  currentImageId = null;
  renderFilters();
  renderGallery();
  filtersEl.scrollIntoView({ block: 'nearest' });
}

function renderFolderList(parentId) {
  const entries = childFolders(parentId).map(folder => ({
    id: folder.id,
    name: folderDisplayName(folder),
    thumbId: folder.thumbImageId || null,
    count: totalPhotoCount(folder.id),
    subfolders: childFolders(folder.id).length
  }));
  if (parentId === null && hasUnsorted()) {
    entries.push({ id: UNSORTED, name: t().unsorted, thumbId: null, count: allImages.filter(img => !img.folderId).length, subfolders: 0 });
  }

  folderListEl.style.display = entries.length || parentId === null ? '' : 'none';
  if (entries.length === 0) {
    folderListEl.innerHTML = parentId === null ? `<p class="folder-empty">${escapeHtml(t().noFolders)}</p>` : '';
    return 0;
  }

  const chevron = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
  folderListEl.innerHTML = entries.map(entry => {
    const hasThumb = entry.thumbId && entry.id !== UNSORTED && [...allImages, ...coverImages].some(img => img.id === entry.thumbId && (img.folderId === entry.id || isInsideFolder(img.folderId, entry.id)));
    const thumb = hasThumb
      ? `<img data-photo-image="${escapeHtml(entry.thumbId)}" alt="" loading="lazy" draggable="false">`
      : '<span aria-hidden="true">📁</span>';
    const meta = [entry.subfolders ? t().folderCount(entry.subfolders) : '', t().photoCount(entry.count)].filter(Boolean).join(' · ');
    return `
    <button type="button" class="folder-row" data-folder-id="${escapeHtml(entry.id)}">
      <span class="folder-thumb">${thumb}</span>
      <span class="folder-info">
        <span class="folder-name">${escapeHtml(entry.name)}</span>
        <span class="folder-meta">${escapeHtml(meta)}</span>
      </span>
      <span class="folder-chevron">${chevron}</span>
    </button>`;
  }).join('');
  observeThumbnails(folderListEl);
  return entries.length;
}

folderListEl.addEventListener('click', (e) => {
  const row = e.target.closest('[data-folder-id]');
  if (row) openFolder(row.getAttribute('data-folder-id'));
});

function imageLabel(img) {
  return img.title || img.name || t().photo;
}

function compareImages(a, b) {
  let result;
  if (sortKey === 'size') result = (Number(a.bytes) || 0) - (Number(b.bytes) || 0);
  else if (sortKey === 'date') result = (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
  else result = imageLabel(a).localeCompare(imageLabel(b), undefined, { numeric: true, sensitivity: 'base' });
  if (result === 0) result = imageLabel(a).localeCompare(imageLabel(b), undefined, { numeric: true, sensitivity: 'base' });
  return sortDir === 'asc' ? result : -result;
}

function visibleImages() {
  if (activeFolderId === null) return [];
  const list = activeFolderId === UNSORTED
    ? allImages.filter(img => !img.folderId)
    : allImages.filter(img => img.folderId === activeFolderId);
  return list.slice().sort(compareImages);
}



function rowsHead() {
  const col = (key, cls, label) => `<button type="button" class="${cls} ${sortKey === key ? 'sorted' : ''}" data-sort="${key}">${escapeHtml(label)}${sortKey === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}</button>`;
  return `<div class="rows-head"><span></span>${col('name', 'col-name', t().colName)}${col('size', 'col-size', t().colSize)}<span class="col-folder">${escapeHtml(t().colFolder)}</span>${col('date', 'col-date', t().colDate)}</div>`;
}

function hidePhotoArea() {
  gridEl.style.display = 'none';
  gridEl.innerHTML = '';
  viewToolbarEl.style.display = 'none';
  actionBarEl.style.display = 'none';
}

function renderGallery() {
  revokeImageObjectUrls(true);
  ensureActiveFolder();
  if (activeFolderId === null) {
    currentImageId = null;
    hidePhotoArea();
    renderFolderList(null);
    updateToolbar();
    return;
  }
  const subfolderCount = activeFolderId === UNSORTED ? 0 : renderFolderList(activeFolderId);
  if (activeFolderId === UNSORTED) {
    folderListEl.style.display = 'none';
    folderListEl.innerHTML = '';
  }
  gridEl.style.display = '';
  viewToolbarEl.style.display = '';
  actionBarEl.style.display = '';
  const filtered = visibleImages();
  if (currentImageId && !filtered.some(img => img.id === currentImageId)) currentImageId = null;
  gridEl.classList.toggle('rows', viewMode === 'rows');

  if (filtered.length === 0) {
    if (subfolderCount) hidePhotoArea();
    else showMessage('empty', false);
    updateToolbar();
    return;
  }

  const stateClass = (img) => `${selectedImageIds.has(img.id) ? 'selected' : ''} ${currentImageId === img.id ? 'current' : ''}`;

  if (viewMode === 'rows') {
    gridEl.innerHTML = rowsHead() + filtered.map(img => {
      const label = escapeHtml(imageLabel(img));
      return `
      <div class="photo-row ${stateClass(img)}" data-img-id="${escapeHtml(img.id)}" tabindex="0" role="group" aria-label="${label}">
        <div class="row-thumb">${CHECK_BADGE}<img data-photo-image="${escapeHtml(img.id)}" alt="${label}" loading="lazy" draggable="false"><button class="photo-preview-btn row-preview-btn" type="button" data-preview-id="${escapeHtml(img.id)}" aria-label="${escapeHtml(t().preview)} ${label}" title="${escapeHtml(t().preview)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.5"/></svg></button></div>
        <div class="row-name" title="${label}">${label}</div>
        <div class="row-cell row-size">${escapeHtml(formatBytes(img.bytes))}</div>
        <div class="row-cell row-folder">${escapeHtml(folderDisplayPath(img.folderId, img.folderPath))}</div>
        <div class="row-cell row-date">${escapeHtml(formatDate(img.createdAt, currentLang === 'zh' ? 'zh-HK' : 'en-GB', { year: 'numeric', month: 'short', day: 'numeric' }, true))}</div>
      </div>`;
    }).join('');
  } else {
    gridEl.innerHTML = filtered.map(img => {
      const label = escapeHtml(imageLabel(img));
      const size = formatBytes(img.bytes);
      return `
      <div class="photo-card ${stateClass(img)}" data-img-id="${escapeHtml(img.id)}" tabindex="0" role="group" aria-label="${label}">
        ${CHECK_BADGE}
        <img data-photo-image="${escapeHtml(img.id)}" alt="${label}" loading="lazy" draggable="false">
        <div class="photo-overlay">
          <span class="photo-title">${label}</span>
          <span class="photo-folder">${escapeHtml(folderDisplayPath(img.folderId, img.folderPath))}${size !== '—' ? ` · ${escapeHtml(size)}` : ''}</span>
        </div>
        <button class="photo-preview-btn" type="button" data-preview-id="${escapeHtml(img.id)}" aria-label="${escapeHtml(t().preview)} ${label}" title="${escapeHtml(t().preview)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.5"/></svg></button>
      </div>`;
    }).join('');
  }

  observeThumbnails();
  updateToolbar();
}

function toggleSelection(id, element) {
  if (selectedImageIds.has(id)) selectedImageIds.delete(id);
  else selectedImageIds.add(id);
  currentImageId = id;
  gridEl.querySelectorAll('.current').forEach(el => el.classList.remove('current'));
  element.classList.toggle('selected', selectedImageIds.has(id));
  element.classList.add('current');
  element.setAttribute('aria-label', `${selectedImageIds.has(id) ? 'Selected' : 'Not selected'}: ${imageLabel(allImages.find(img => img.id === id) || {})}`);
  updateToolbar();
}

gridEl.addEventListener('click', (e) => {
  const head = e.target.closest('[data-sort]');
  if (head) {
    const key = head.getAttribute('data-sort');
    if (sortKey === key) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
    else { sortKey = key; sortDir = 'asc'; }
    savePrefs();
    syncViewControls();
    renderGallery();
    return;
  }
  const preview = e.target.closest('[data-preview-id]');
  if (preview) {
    const image = allImages.find(img => img.id === preview.dataset.previewId);
    if (image) openLightbox(image, previewList(image.id));
    return;
  }
  const item = e.target.closest('[data-img-id]');
  if (item) toggleSelection(item.getAttribute('data-img-id'), item);
});

gridEl.addEventListener('keydown', (e) => {
  const item = e.target.closest('[data-img-id]');
  if (!item || e.target !== item) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    toggleSelection(item.getAttribute('data-img-id'), item);
  }
});

function selectionList() {
  return allImages.filter(img => selectedImageIds.has(img.id)).sort(compareImages);
}

function previewList(startId) {
  const selected = selectionList();
  if (selected.length > 0 && (!startId || selectedImageIds.has(startId))) return selected;
  return visibleImages();
}

function previewTarget() {
  const selected = selectionList();
  if (selected.length > 0) {
    return (currentImageId && selectedImageIds.has(currentImageId)) ? currentImageId : selected[0].id;
  }
  const visible = visibleImages();
  if (currentImageId && visible.some(img => img.id === currentImageId)) return currentImageId;
  return null;
}

function syncViewControls() {
  viewGridBtn.classList.toggle('active', viewMode === 'grid');
  viewRowsBtn.classList.toggle('active', viewMode === 'rows');
  viewGridBtn.setAttribute('aria-pressed', String(viewMode === 'grid'));
  viewRowsBtn.setAttribute('aria-pressed', String(viewMode === 'rows'));
  sortSelect.value = sortKey;
  sortDirBtn.classList.toggle('desc', sortDir === 'desc');
  const dirLabel = sortDir === 'asc' ? t().ascending : t().descending;
  sortDirBtn.title = dirLabel;
  sortDirBtn.setAttribute('aria-label', dirLabel);
}

function updateControlLabels() {
  viewGridLabel.textContent = t().grid;
  viewRowsLabel.textContent = t().rows;
  sortLabel.textContent = t().sortBy;
  sortSelect.options[0].textContent = t().sortName;
  sortSelect.options[1].textContent = t().sortSize;
  sortSelect.options[2].textContent = t().sortDate;
  previewLabel.textContent = t().preview;
  lightboxPrev.setAttribute('aria-label', t().prev);
  lightboxNext.setAttribute('aria-label', t().next);
  syncViewControls();
}

viewGridBtn.addEventListener('click', () => { viewMode = 'grid'; savePrefs(); syncViewControls(); renderGallery(); });
viewRowsBtn.addEventListener('click', () => { viewMode = 'rows'; savePrefs(); syncViewControls(); renderGallery(); });
sortSelect.addEventListener('change', () => { sortKey = sortSelect.value; savePrefs(); syncViewControls(); renderGallery(); });
sortDirBtn.addEventListener('click', () => { sortDir = sortDir === 'asc' ? 'desc' : 'asc'; savePrefs(); syncViewControls(); renderGallery(); });

function updateToolbar() {
  const count = selectedImageIds.size;
  countEl.textContent = t().selected(count);
  countEl.classList.toggle('has-selection', count > 0);
  downloadLabel.textContent = t().downloadSelected(count);
  downloadBtn.disabled = busy || count === 0;
  clearBtn.disabled = busy || count === 0;
  previewBtn.disabled = !previewTarget();
  lightboxDownloadLabel.textContent = t().download;
  lightboxDownloadBtn.disabled = busy;
}

clearBtn.addEventListener('click', () => {
  selectedImageIds.clear();
  gridEl.querySelectorAll('[data-img-id]').forEach(el => {
    el.classList.remove('selected');
  });
  updateToolbar();
});

previewBtn.addEventListener('click', () => {
  const id = previewTarget();
  const img = id && allImages.find(x => x.id === id);
  if (img) openLightbox(img, previewList(id));
});

function rememberView(id, blob) {
  viewCache.delete(id);
  viewCache.set(id, blob);
  while (viewCache.size > VIEW_CACHE_MAX) viewCache.delete(viewCache.keys().next().value);
}

function loadViewBlob(img, user, options = {}) {
  const hit = viewCache.get(img.id);
  if (hit) return Promise.resolve(hit);
  return fetchProtectedImage(img.id, 'view', user, options).then(blob => { rememberView(img.id, blob); return blob; });
}

function prefetchNeighbours(index, sequence, user, generation) {
  [1, -1, 2].forEach(offset => {
    const next = lightboxList[index + offset];
    if (!next || viewCache.has(next.id)) return;
    loadViewBlob(next, user, {
      isCancelled: () => sequence !== lightboxFetchSequence || !isPhotoCacheSessionCurrent(user, generation)
    }).catch(() => { });
  });
}

async function openLightbox(img, list) {
  const sequence = ++lightboxFetchSequence;
  const user = AuroraAuth.getUser();
  const generation = getPhotoCacheGeneration();
  if (!isPhotoCacheSessionCurrent(user, generation)) return;
  if (Array.isArray(list)) lightboxList = list;
  else if (!lightboxList.some(x => x.id === img.id)) lightboxList = visibleImages();
  lightboxImage = img;
  currentImageId = img.id;
  if (lightboxObjectUrl) URL.revokeObjectURL(lightboxObjectUrl);
  lightboxObjectUrl = null;
  lightboxImg.removeAttribute('src');
  lightboxImg.alt = imageLabel(img);
  lightboxTitle.textContent = img.title || img.name || '';
  const index = lightboxList.findIndex(x => x.id === img.id);
  const size = formatBytes(img.bytes);
  lightboxMeta.textContent = size !== '—' ? size : '';
  lightboxCounter.textContent = index >= 0 ? `${index + 1} / ${lightboxList.length}` : '';
  lightboxPrev.disabled = index <= 0;
  lightboxNext.disabled = index < 0 || index >= lightboxList.length - 1;
  lightbox.classList.add('active');
  updateToolbar();

  const knownThumb = thumbUrls.get(img.id);
  const cachedView = viewCache.get(img.id);
  if (cachedView) {
    lightboxObjectUrl = URL.createObjectURL(cachedView);
    lightboxImg.src = lightboxObjectUrl;
    prefetchNeighbours(index, sequence, user, generation);
    return;
  }
  if (knownThumb) lightboxImg.src = knownThumb;

  const cancelled = () => sequence !== lightboxFetchSequence || !isPhotoCacheSessionCurrent(user, generation);
  const viewPromise = loadViewBlob(img, user, { priority: true, isCancelled: cancelled });
  try {
    if (!knownThumb) {
      const cachedThumb = await readCachedThumb(img.id, user.uid);
      if (cancelled()) return;
      if (cachedThumb && !lightboxImg.getAttribute('src')) {
        lightboxObjectUrl = URL.createObjectURL(cachedThumb);
        lightboxImg.src = lightboxObjectUrl;
      }
    }
    const blob = await viewPromise;
    if (cancelled()) return;
    const nextUrl = URL.createObjectURL(blob);
    if (lightboxObjectUrl) URL.revokeObjectURL(lightboxObjectUrl);
    lightboxObjectUrl = nextUrl;
    lightboxImg.src = nextUrl;
    prefetchNeighbours(index, sequence, user, generation);
  } catch {
    if (sequence === lightboxFetchSequence && !lightboxImg.getAttribute('src')) {
      lightboxTitle.textContent = `${img.title || img.name || t().photo} — ${t().unavailable}`;
    }
  }
}

function stepLightbox(offset) {
  if (!lightboxImage) return;
  const index = lightboxList.findIndex(x => x.id === lightboxImage.id);
  const next = lightboxList[index + offset];
  if (index < 0 || !next) return;
  openLightbox(next, lightboxList);
}

const closeLightbox = () => {
  lightboxFetchSequence++;
  lightboxImage = null;
  lightboxList = [];
  lightbox.classList.remove('active');
  if (lightboxObjectUrl) URL.revokeObjectURL(lightboxObjectUrl);
  lightboxObjectUrl = null;
  lightboxImg.removeAttribute('src');
  gridEl.querySelectorAll('.current').forEach(el => el.classList.remove('current'));
  const currentEl = currentImageId && gridEl.querySelector(`[data-img-id="${CSS.escape(currentImageId)}"]`);
  if (currentEl) currentEl.classList.add('current');
};
document.getElementById('lightbox-close').addEventListener('click', closeLightbox);
lightboxPrev.addEventListener('click', () => stepLightbox(-1));
lightboxNext.addEventListener('click', () => stepLightbox(1));
lightbox.addEventListener('click', (e) => { if (e.target === lightbox) closeLightbox(); });
lightboxDownloadBtn.addEventListener('click', () => {
  if (lightboxImage) requestDownload([lightboxImage]);
});

let touchStartX = null;
lightbox.addEventListener('touchstart', (e) => { touchStartX = e.touches[0]?.clientX ?? null; }, { passive: true });
lightbox.addEventListener('touchend', (e) => {
  if (touchStartX === null) return;
  const delta = (e.changedTouches[0]?.clientX ?? touchStartX) - touchStartX;
  touchStartX = null;
  if (Math.abs(delta) > 60) stepLightbox(delta < 0 ? 1 : -1);
}, { passive: true });

// ---- Consent gate: no download starts until the audit notice is accepted ----
function openConsent() {
  consentCheckbox.checked = false;
  consentAccept.disabled = true;
  consentCount.textContent = t().consentCount(pendingDownload ? pendingDownload.length : 0);
  consentModal.classList.add('active');
  setTimeout(() => consentCheckbox.focus(), 50);
}

function closeConsent() {
  consentModal.classList.remove('active');
  consentCheckbox.checked = false;
  consentAccept.disabled = true;
}

function requestDownload(images) {
  if (busy || !Array.isArray(images) || images.length === 0) return;
  pendingDownload = images.slice();
  openConsent();
}

consentCheckbox.addEventListener('change', () => { consentAccept.disabled = !consentCheckbox.checked; });
consentCancel.addEventListener('click', () => { pendingDownload = null; closeConsent(); });
consentModal.addEventListener('click', (e) => {
  if (e.target === consentModal) { pendingDownload = null; closeConsent(); }
});
consentAccept.addEventListener('click', () => {
  if (!consentCheckbox.checked || !pendingDownload) return;
  const images = pendingDownload;
  pendingDownload = null;
  closeConsent();
  runDownload(images);
});

document.addEventListener('keydown', (e) => {
  const lightboxOpen = lightbox.classList.contains('active');
  if (progressModal.classList.contains('active')) return;
  if (e.key === 'Escape') {
    if (consentModal.classList.contains('active')) { pendingDownload = null; closeConsent(); return; }
    closeLightbox();
    return;
  }
  if (!lightboxOpen || consentModal.classList.contains('active')) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); stepLightbox(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); stepLightbox(1); }
});

downloadBtn.addEventListener('click', () => {
  if (selectedImageIds.size === 0) return;
  requestDownload(allImages.filter(img => selectedImageIds.has(img.id)));
});

function safeBaseName(name) {
  return String(name || 'photo')
    .replace(/\.[^.]+$/, '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 80) || 'photo';
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function readBlobWithProgress(response, onProgress) {
  const total = Number(response.headers.get('Content-Length')) || 0;
  if (!response.body || !total) {
    const blob = await response.blob();
    onProgress(1);
    return blob;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (; ;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress(Math.min(1, received / total));
  }
  onProgress(1);
  return new Blob(chunks, { type: response.headers.get('Content-Type') || 'image/jpeg' });
}

async function fetchProtectedDownload(img, batchId, onProgress = () => { }) {
  let busyTries = 0;
  for (; ;) {
    const token = await AuroraAuth.getIdToken();
    const response = await apiFetch(`${API_BASE}/api/photo-download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ imageId: img.id, batchId, consent: true, consentVersion: CONSENT_VERSION }),
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer'
    });
    if (response.ok) return readBlobWithProgress(response, onProgress);
    const data = await response.json().catch(() => ({}));
    if (data.code === 'BUSY' && busyTries < BUSY_RETRY_LIMIT) {
      busyTries += 1;
      progressLabel.textContent = t().waiting;
      const seconds = Number(data.retryAfterSeconds) || 10;
      await new Promise(resolve => setTimeout(resolve, (seconds + Math.random() * 5) * 1000));
      continue;
    }
    throw new Error(t()[data.code] || data.error || `Could not download ${img.name || 'photo'} (${response.status})`);
  }
}

// Downloads one group of photos (at most PHOTOS_PER_ZIP) and saves it as soon as it is complete.
async function downloadGroup(group, offset, total, batchId, onRatio) {
  let completed = 0;
  let cursor = 0;
  let failure = null;
  const fractions = new Array(group.length).fill(0);
  const results = new Array(group.length);
  const report = () => onRatio(fractions.reduce((sum, f) => sum + f, 0) / total, offset + completed);
  const worker = async () => {
    while (!failure) {
      const i = cursor++;
      if (i >= group.length) return;
      try {
        results[i] = await fetchProtectedDownload(group[i], batchId, (f) => { fractions[i] = f; report(); });
      } catch (err) {
        failure = failure || err;
        return;
      }
      completed += 1;
      fractions[i] = 1;
      report();
    }
  };
  await Promise.all(Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, group.length) }, worker));
  if (failure) throw failure;
  return results;
}

async function runDownload(images) {
  if (busy) return;
  busy = true;
  hideStatus();
  updateToolbar();
  showProgress(t().preparing, 0);
  window.addEventListener('beforeunload', warnBeforeUnload);
  holdScreenAwake();

  const batchId = crypto.randomUUID();
  const groups = [];
  for (let i = 0; i < images.length; i += PHOTOS_PER_ZIP) groups.push(images.slice(i, i + PHOTOS_PER_ZIP));
  let saved = 0;
  try {
    showProgress(t().progress(0, images.length), 0);
    for (let g = 0; g < groups.length; g += 1) {
      const group = groups[g];
      const offset = g * PHOTOS_PER_ZIP;
      const results = await downloadGroup(group, offset, images.length, batchId, (groupRatio, doneCount) => {
        const overall = (offset / images.length) + groupRatio;
        showProgress(t().progress(doneCount, images.length), overall * 0.95);
      });
      if (images.length > 1) {
        const packagingRatio = (offset + group.length) / images.length;
        showProgress(t().packaging, Math.min(0.97, packagingRatio * 0.95));
        const zipBlob = await buildZip(results.map((blob, i) => ({
          name: `${String(offset + i + 1).padStart(3, '0')}-${safeBaseName(group[i].name)}-aurora.jpg`,
          blob
        })));
        const suffix = groups.length > 1 ? `-part-${g + 1}-of-${groups.length}` : '';
        saveBlob(zipBlob, `aurora-photos${suffix}.zip`);
        // Give the browser a moment between saves so it does not drop back-to-back downloads.
        if (g < groups.length - 1) await new Promise(resolve => setTimeout(resolve, 800));
      } else {
        saveBlob(results[0], `${safeBaseName(group[0].name)}-aurora.jpg`);
      }
      saved += group.length;
    }
    showProgress(t().packaging, 1);
    showStatus('success', t().done(images.length));
  } catch (err) {
    const note = saved > 0 ? ` ${t().partSaved(saved, images.length)}` : '';
    showStatus('error', `${t().failed(err.message)}${note}`);
  } finally {
    busy = false;
    window.removeEventListener('beforeunload', warnBeforeUnload);
    releaseScreen();
    setTimeout(hideProgress, 600);
    updateToolbar();
  }
}

// ---- Language (same mechanism as activities.html) ----
function setLanguage(lang) {
  currentLang = lang;
  localStorage.setItem('aurora_lang', lang);
  document.documentElement.lang = lang === 'zh' ? 'zh-Hant' : 'en';

  document.querySelectorAll('.i18n').forEach(el => {
    const text = el.getAttribute(`data-${lang}`);
    if (text) el.innerHTML = text;
  });

  const langText = document.getElementById('lang-text');
  if (langText) langText.textContent = lang === 'en' ? '繁體中文' : 'English';

  if (pendingDownload) consentCount.textContent = t().consentCount(pendingDownload.length);
  updateControlLabels();
  updateToolbar();
  if (allImages.length || allFolders.length) {
    renderFilters();
    renderGallery();
  } else if (lastMessage) {
    showMessage(lastMessage.key, lastMessage.isError, lastMessage.arg);
  }
  if (lastStatus && lastStatus.kind === 'success') hideStatus();
}

window.setLanguage = setLanguage;
setLanguage(currentLang);

// Paint the likely state right away instead of a blank page while Firebase loads.
// Registered at the bottom of the module so every let/const declaration is initialized
// even if Firebase Auth already resolved before this script finished evaluating.
const authHint = AuroraAuth.authHint();
if (authHint === true) {
  authContainer.style.display = 'none';
  galleryContent.style.display = 'block';
  showMessage('loading', false);
} else if (authHint === false) {
  galleryContent.style.display = 'none';
  authContainer.style.display = 'block';
}

AuroraAuth.onChange((user) => {
  if (user) {
    authContainer.style.display = 'none';
    galleryContent.style.display = 'block';
    if (!galleryLoaded) initGallery();
  } else {
    galleryContent.style.display = 'none';
    authContainer.style.display = 'block';
    galleryLoaded = false;
    setImages([]);
    allFolders = [];
    activeFolderId = null;
    currentImageId = null;
    selectedImageIds.clear();
    pendingDownload = null;
    lightboxImage = null;
    lightboxList = [];
    viewCache.clear();
    lightboxFetchSequence++;
    closeConsent();
    lightbox.classList.remove('active');
    revokeImageObjectUrls();
    hideProgress();
    hideStatus();
    updateToolbar();
  }
});