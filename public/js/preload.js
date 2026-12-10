import { collection, getDocs, query, where, Timestamp } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { db, auth } from './firebase-config.js';
import { API_BASE, apiFetch } from './api-config.js';

const NEWS_KEY = 'aurora_news_cache_v1';
const RECEIPTS_KEY = 'aurora_news_receipts_v1:';
const NEWS_FRESH_MS = 10 * 60 * 1000;
const RECEIPTS_FRESH_MS = 10 * 60 * 1000;
const PHOTOS_FRESH_MS = 5 * 60 * 1000;
const PHOTOS_KEY = 'aurora_photos_cache_v1:';
const THUMB_CACHE = 'aurora-photo-thumbs-v1';
const BACKEND_NOTICE_KEY = 'aurora_photo_backend_notice_v1';
const BACKEND_RECHECK_MS = 5 * 60 * 1000;
const BACKEND_DOWN_CODES = new Set(['QUOTA_EXCEEDED', 'BACKEND_UNAVAILABLE']);
let photoCacheGeneration = 0;
let backendNotice = null;

const ts = value => (value?.toMillis ? value.toMillis() : (Number(value) || 0));

function storage(kind) {
  try {
    return kind === 'session' ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- news ----

export function readNewsCache() {
  const store = storage('local');
  if (!store) return null;
  try {
    const parsed = JSON.parse(store.getItem(NEWS_KEY) || 'null');
    if (!parsed || !Array.isArray(parsed.items)) return null;
    return parsed.items.map(item => ({
      ...item,
      updatedAt: Timestamp.fromMillis(item.updatedAt || 0),
      publishedAt: item.publishedAt ? Timestamp.fromMillis(item.publishedAt) : null
    }));
  } catch {
    return null;
  }
}

export function writeNewsCache(articles) {
  const store = storage('local');
  if (!store || !Array.isArray(articles)) return;
  try {
    const items = articles.map(article => ({
      id: article.id,
      titleEn: article.titleEn ?? '',
      titleZh: article.titleZh ?? '',
      bodyEn: article.bodyEn ?? '',
      bodyZh: article.bodyZh ?? '',
      formId: typeof article.formId === 'string' ? article.formId : null,
      formTitle: typeof article.formTitle === 'string' ? article.formTitle : null,
      revision: Number(article.revision) || 1,
      updatedAt: ts(article.updatedAt),
      publishedAt: ts(article.publishedAt)
    }));
    store.setItem(NEWS_KEY, JSON.stringify({ savedAt: Date.now(), items }));
  } catch {}
}

export function newsCacheAge() {
  const store = storage('local');
  if (!store) return Infinity;
  try {
    const parsed = JSON.parse(store.getItem(NEWS_KEY) || 'null');
    const savedAt = Number(parsed?.savedAt);
    return Number.isFinite(savedAt) ? Date.now() - savedAt : Infinity;
  } catch {
    return Infinity;
  }
}

let newsPromise = null;
export function preloadNews({ maxAgeMs = NEWS_FRESH_MS } = {}) {
  if (newsCacheAge() < maxAgeMs) return Promise.resolve(readNewsCache());
  if (!newsPromise) {
    newsPromise = getDocs(query(collection(db, 'news'), where('status', '==', 'published'), where('deleted', '==', false)))
      .then(snapshot => {
        const articles = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
        writeNewsCache(articles);
        return articles;
      })
      .catch(() => null)
      .finally(() => { newsPromise = null; });
  }
  return newsPromise;
}

function readReceiptsEntry(uid) {
  const store = storage('local');
  if (!store || !uid) return null;
  try {
    const parsed = JSON.parse(store.getItem(RECEIPTS_KEY + uid) || 'null');
    if (!parsed || !Number.isFinite(parsed.savedAt) || typeof parsed.reads !== 'object' || !parsed.reads) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function readReceiptsCache(uid) {
  const entry = readReceiptsEntry(uid);
  return entry ? new Map(Object.entries(entry.reads).map(([id, revision]) => [id, Number(revision) || 0])) : null;
}

export function writeReceiptsCache(uid, reads) {
  const store = storage('local');
  if (!store || !uid) return;
  try {
    store.setItem(RECEIPTS_KEY + uid, JSON.stringify({ savedAt: Date.now(), reads: Object.fromEntries(reads) }));
  } catch {}
}

const receiptPromises = new Map();
export function preloadReceipts(user, { maxAgeMs = RECEIPTS_FRESH_MS } = {}) {
  if (!user) return Promise.resolve(new Map());
  const entry = readReceiptsEntry(user.uid);
  if (entry && Date.now() - entry.savedAt < maxAgeMs) return Promise.resolve(readReceiptsCache(user.uid));
  if (!receiptPromises.has(user.uid)) {
    const request = getDocs(query(collection(db, 'newsReads'), where('uid', '==', user.uid)))
      .then(snapshot => {
        const reads = new Map(snapshot.docs.map(item => [item.data().newsId, Number(item.data().revision) || 0]));
        writeReceiptsCache(user.uid, reads);
        return reads;
      })
      .catch(() => (entry ? readReceiptsCache(user.uid) : null))
      .finally(() => receiptPromises.delete(user.uid));
    receiptPromises.set(user.uid, request);
  }
  return receiptPromises.get(user.uid);
}

// -------------------------------------------------------------- photos ----

export function readPhotoCache(uid) {
  const store = storage('session');
  if (!store || !uid) return null;
  try {
    const parsed = JSON.parse(store.getItem(PHOTOS_KEY + uid) || 'null');
    if (!parsed || !Array.isArray(parsed.images) || !Array.isArray(parsed.folders)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writePhotoCache(uid, images, folders) {
  const store = storage('session');
  if (!store || !uid) return;
  try {
    store.setItem(PHOTOS_KEY + uid, JSON.stringify({ savedAt: Date.now(), images, folders }));
  } catch {}
}

export function thumbCacheKey(imageId, uid = auth.currentUser?.uid) {
  if (!uid) return null;
  return `${API_BASE}/api/photo-image?imageId=${encodeURIComponent(imageId)}&variant=thumb&cacheUid=${encodeURIComponent(uid)}`;
}

export async function readCachedThumb(imageId, uid = auth.currentUser?.uid) {
  if (!('caches' in window) || !uid) return null;
  try {
    const cache = await caches.open(THUMB_CACHE);
    const hit = await cache.match(thumbCacheKey(imageId, uid));
    return hit ? await hit.blob() : null;
  } catch {
    return null;
  }
}

export function getPhotoCacheGeneration() {
  return photoCacheGeneration;
}

export function isPhotoCacheSessionCurrent(user, generation = photoCacheGeneration) {
  return !!user && generation === photoCacheGeneration && auth.currentUser?.uid === user.uid;
}

export async function storeCachedThumb(imageId, blob, generation = photoCacheGeneration, uid = auth.currentUser?.uid) {
  if (!('caches' in window) || !blob || generation !== photoCacheGeneration || auth.currentUser?.uid !== uid) return;
  try {
    const cache = await caches.open(THUMB_CACHE);
    if (generation !== photoCacheGeneration || auth.currentUser?.uid !== uid) return;
    const key = thumbCacheKey(imageId, uid);
    if (!key) return;
    await cache.put(key, new Response(blob, { headers: { 'Content-Type': blob.type || 'image/jpeg' } }));
    // A logout can race with an in-flight Cache API write. Recheck after the
    // write and remove the entry if the session changed while it was pending.
    if (generation !== photoCacheGeneration || auth.currentUser?.uid !== uid) {
      await cache.delete(key);
    }
  } catch {}
}

export async function clearPhotoCaches() {
  photoCacheGeneration += 1;
  photoPromiseFor = null;
  photoPromise = null;
  try {
    const store = storage('session');
    if (store) {
      for (let index = store.length - 1; index >= 0; index -= 1) {
        const key = store.key(index);
        if (key?.startsWith(PHOTOS_KEY)) store.removeItem(key);
      }
    }
    if ('caches' in window) await caches.delete(THUMB_CACHE);
  } catch {}
}

function loadBackendNotice() {
  if (backendNotice) return backendNotice;
  const store = storage('local');
  try {
    const parsed = JSON.parse(store?.getItem(BACKEND_NOTICE_KEY) || 'null');
    if (parsed && Number.isFinite(parsed.retryAt) && Number.isFinite(parsed.recheckAt)) backendNotice = parsed;
  } catch {}
  return backendNotice;
}

function setBackendNotice(notice) {
  backendNotice = notice;
  const store = storage('local');
  try {
    if (notice) store?.setItem(BACKEND_NOTICE_KEY, JSON.stringify(notice));
    else store?.removeItem(BACKEND_NOTICE_KEY);
  } catch {}
}

export function getPhotoBackendNotice() {
  const notice = loadBackendNotice();
  return notice && notice.retryAt > Date.now() ? { retryAt: notice.retryAt, code: notice.code } : null;
}

async function recordBackendDown(response) {
  try {
    const data = await response.clone().json();
    if (!BACKEND_DOWN_CODES.has(data?.code)) return;
    const retryAt = Number(data.retryAt) || Date.now() + BACKEND_RECHECK_MS;
    setBackendNotice({ code: data.code, retryAt, recheckAt: Math.min(retryAt, Date.now() + BACKEND_RECHECK_MS) });
  } catch {}
}

let photoPromiseFor = null;
let photoPromise = null;

async function fetchPhotoList(token) {
  let response = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      response = await apiFetch(`${API_BASE}/api/list-photos`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer'
      });
      if (response.ok || ![429, 502, 503, 504].includes(response.status)) return response;
      if (response.status === 503) {
        await recordBackendDown(response);
        if (getPhotoBackendNotice()) return response;
      }
    } catch (error) {
      if (attempt === 3) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 900 * 2 ** attempt));
  }
  return response;
}

export function preloadPhotos(user) {
  if (!user) return Promise.resolve(null);
  if (photoPromiseFor === user.uid && photoPromise) return photoPromise;
  const pausedNotice = loadBackendNotice();
  if (pausedNotice && pausedNotice.recheckAt > Date.now()) return Promise.resolve(null);
  photoPromiseFor = user.uid;
  const generation = photoCacheGeneration;
  const request = (async () => {
    try {
      if (!isPhotoCacheSessionCurrent(user, generation)) return null;
      const cached = readPhotoCache(user.uid);
      if (cached && Date.now() - (Number(cached.savedAt) || 0) < PHOTOS_FRESH_MS) {
        return { images: cached.images, folders: cached.folders };
      }
      const foldersRequest = getDocs(collection(db, 'galleryFolders'));
      foldersRequest.catch(() => {});
      const token = await user.getIdToken();
      const [response, foldersSnap] = await Promise.all([
        fetchPhotoList(token),
        foldersRequest
      ]);
      if (!response.ok || !isPhotoCacheSessionCurrent(user, generation)) return null;
      if (loadBackendNotice()) setBackendNotice(null);
      const data = await response.json();
      if (!isPhotoCacheSessionCurrent(user, generation)) return null;
      const images = Array.isArray(data.images) ? data.images : [];
      const folders = foldersSnap.docs.map(d => ({ id: d.id, ...d.data() }));
      if (!isPhotoCacheSessionCurrent(user, generation)) return null;
      writePhotoCache(user.uid, images, folders);
      return { images, folders };
    } catch {
      return null;
    }
  })();
  const tracked = request.then(result => {
    if (!result && photoPromise === tracked) {
      photoPromise = null;
      photoPromiseFor = null;
    }
    return result;
  });
  photoPromise = tracked;
  return tracked;
}