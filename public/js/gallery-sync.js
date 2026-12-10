import {
  collection,
  getCountFromServer,
  getDocs,
  query,
  where,
  Timestamp
} from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { db } from './firebase-config.js';

const CACHE_KEY = 'aurora_admin_gallery_v1';
const FULL_RELOAD_MS = 7 * 24 * 60 * 60 * 1000;
const OVERLAP_MS = 2 * 1000;
const SETTLE_MS = 60 * 1000;

let state = null;

const millis = value => (value?.toMillis ? value.toMillis() : 0);

function toRow(snapshot) {
  const { createdAt, updatedAt, ...data } = snapshot.data();
  return { id: snapshot.id, ...data };
}

const latestChange = (snapshot, floor = 0) => snapshot.docs.reduce((latest, item) => {
  const data = item.data();
  return Math.max(latest, millis(data.createdAt), millis(data.updatedAt));
}, floor);

function readCache(uid) {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(CACHE_KEY) || 'null');
    if (!parsed || parsed.uid !== uid || !Array.isArray(parsed.rows)) return null;
    if (!Number.isFinite(parsed.watermark) || !Number.isFinite(parsed.fullAt)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveGalleryImages(rows) {
  if (!state) return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify({ ...state, rows }));
  } catch {
    try { window.localStorage.removeItem(CACHE_KEY); } catch {}
  }
}

export function clearGalleryCache() {
  state = null;
  try { window.localStorage.removeItem(CACHE_KEY); } catch {}
}

async function loadAll(uid) {
  const snapshot = await getDocs(collection(db, 'galleryImages'));
  const rows = snapshot.docs.map(toRow);
  state = { uid, fullAt: Date.now(), watermark: latestChange(snapshot) };
  saveGalleryImages(rows);
  return rows;
}

export async function loadGalleryImages(uid) {
  const cached = readCache(uid);
  if (!cached || Date.now() - cached.fullAt >= FULL_RELOAD_MS) return loadAll(uid);

  const rows = new Map(cached.rows.map(row => [row.id, row]));
  let watermark = cached.watermark;
  const pullChanges = async () => {
    const overlap = Date.now() - watermark < SETTLE_MS ? OVERLAP_MS : 0;
    const since = Timestamp.fromMillis(Math.max(0, watermark - overlap));
    const snapshot = await getDocs(query(collection(db, 'galleryImages'), where('updatedAt', '>', since)));
    snapshot.docs.forEach(item => rows.set(item.id, toRow(item)));
    watermark = latestChange(snapshot, watermark);
  };

  await pullChanges();
  const total = (await getCountFromServer(collection(db, 'galleryImages'))).data().count;
  if (rows.size < total) await pullChanges();
  if (rows.size !== total) return loadAll(uid);

  state = { uid, fullAt: cached.fullAt, watermark };
  const result = [...rows.values()];
  saveGalleryImages(result);
  return result;
}