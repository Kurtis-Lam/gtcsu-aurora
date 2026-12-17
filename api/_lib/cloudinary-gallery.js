import { v2 as cloudinary } from 'cloudinary';
import { Timestamp } from 'firebase-admin/firestore';
import { getServices, withTimeout } from './firebase.js';

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

export const GALLERY_ID_PATTERN = /^aurora\/gallery\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
export const IMAGE_DOC_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const cloudinaryClient = cloudinary;

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_ORIGINAL_BYTES = 60 * 1024 * 1024;
const JPEG_TYPES = ['image/jpeg', 'image/jpg'];
const ORIGINAL_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
const IMAGE_DOC_CACHE_MS = 15 * 60 * 1000;
const VARIANT_CACHE_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 2000;
const imageDocCache = new Map();
const variantUrlCache = new Map();

const INDEX_COLLECTION = 'apiCache';
const INDEX_DOC_ID = 'galleryIndex';
const INDEX_VERSION = 2;
const INDEX_MEMORY_MS = 5 * 60 * 1000;
const INDEX_FRESH_MS = 5 * 60 * 1000;
const INDEX_REBUILD_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const DELIVERY_MEMORY_MS = 15 * 60 * 1000;
const INDEX_FULL_REBUILD_MS = 7 * 24 * 60 * 60 * 1000;
const INDEX_CHUNK_SIZE = 1000;
const INDEX_OVERLAP_MS = 2 * 1000;
const SETTLE_MS = 60 * 1000;
let indexMemory = null;
let indexInflight = null;
let deliveryMemory = null;
let deliveryInflight = null;

function readCache(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

function writeCache(map, key, value, ttlMs) {
  if (map.size >= CACHE_MAX_ENTRIES) map.clear();
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

export async function getGalleryImage(imageId) {
  if (typeof imageId !== 'string' || !IMAGE_DOC_ID_PATTERN.test(imageId)) return null;
  const cachedImage = readCache(imageDocCache, imageId);
  if (cachedImage) return cachedImage;
  const snapshot = await getServices().db.collection('galleryImages').doc(imageId).get();
  if (!snapshot.exists) return null;
  const data = snapshot.data() || {};
  if (typeof data.publicId !== 'string' || !GALLERY_ID_PATTERN.test(data.publicId)) return null;
  const image = { ...data, id: snapshot.id };
  writeCache(imageDocCache, imageId, image, IMAGE_DOC_CACHE_MS);
  return image;
}

function safeString(value, maxLength, fallback = '') {
  return typeof value === 'string' ? value.slice(0, maxLength) : fallback;
}

function toIndexEntry(document) {
  const data = document.data() || {};
  if (!IMAGE_DOC_ID_PATTERN.test(document.id) || typeof data.publicId !== 'string' || !GALLERY_ID_PATTERN.test(data.publicId)) {
    return { id: document.id, invalid: true };
  }
  return {
    id: document.id,
    publicId: data.publicId,
    name: safeString(data.name, 200, 'photo'),
    title: safeString(data.title, 200, 'Untitled'),
    folderId: safeString(data.folderId, 128) || null,
    folderPath: safeString(data.folderPath, 300, 'Uncategorized'),
    bytes: Number.isSafeInteger(data.bytes) && data.bytes > 0 ? data.bytes : 0,
    thumbnailOnly: data.thumbnailOnly === true,
    createdAt: typeof data.createdAt?.toMillis === 'function' ? data.createdAt.toMillis() : 0
  };
}

function makeIndex(entries) {
  const images = entries.filter((entry) => !entry.invalid).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { images, byId: new Map(images.map((image) => [image.id, image])) };
}

function latestChange(documents, floor = 0) {
  return documents.reduce((latest, document) => {
    const data = document.data() || {};
    return Math.max(latest, data.createdAt?.toMillis?.() || 0, data.updatedAt?.toMillis?.() || 0);
  }, floor);
}

const indexRef = (db) => db.collection(INDEX_COLLECTION).doc(INDEX_DOC_ID);
const chunkRef = (db, position) => db.collection(INDEX_COLLECTION).doc(`${INDEX_DOC_ID}_${position}`);

async function readStoredIndex(db) {
  const stored = await indexRef(db).get();
  if (!stored.exists) return null;
  const meta = stored.data() || {};
  if (meta.version !== INDEX_VERSION || !Number.isSafeInteger(meta.chunks) || meta.chunks < 0) return null;
  const snapshots = meta.chunks
    ? await db.getAll(...Array.from({ length: meta.chunks }, (_, position) => chunkRef(db, position)))
    : [];
  if (snapshots.some((snapshot) => !snapshot.exists)) return null;
  try {
    return { ...meta, entries: snapshots.flatMap((snapshot) => JSON.parse(snapshot.data().json)) };
  } catch {
    return null;
  }
}

async function writeStoredIndex(db, { entries, watermark, fullAt, checkedAt }) {
  const chunks = Math.ceil(entries.length / INDEX_CHUNK_SIZE);
  try {
    const batch = db.batch();
    for (let position = 0; position < chunks; position += 1) {
      const part = entries.slice(position * INDEX_CHUNK_SIZE, (position + 1) * INDEX_CHUNK_SIZE);
      batch.set(chunkRef(db, position), { json: JSON.stringify(part) });
    }
    batch.set(indexRef(db), { version: INDEX_VERSION, chunks, watermark, fullAt, checkedAt });
    await batch.commit();
  } catch (error) {
    console.error('gallery index store failed:', error?.code || '', error?.message || error);
  }
}

async function rebuildIndex(db, now) {
  const snapshot = await withTimeout(db.collection('galleryImages').get(), 20000, 'gallery listing');
  const entries = snapshot.docs.map(toIndexEntry);
  await writeStoredIndex(db, { entries, watermark: latestChange(snapshot.docs), fullAt: now, checkedAt: now });
  return entries;
}

async function refreshIndex(db, stored, now) {
  const entries = new Map(stored.entries.map((entry) => [entry.id, entry]));
  let watermark = Number(stored.watermark) || 0;
  let changed = false;

  const pullChanges = async () => {
    const overlap = now - watermark < SETTLE_MS ? INDEX_OVERLAP_MS : 0;
    const since = Timestamp.fromMillis(Math.max(0, watermark - overlap));
    const snapshot = await db.collection('galleryImages').where('updatedAt', '>', since).get();
    for (const document of snapshot.docs) {
      const entry = toIndexEntry(document);
      if (JSON.stringify(entries.get(entry.id)) !== JSON.stringify(entry)) changed = true;
      entries.set(entry.id, entry);
    }
    watermark = latestChange(snapshot.docs, watermark);
  };

  await pullChanges();
  const total = (await db.collection('galleryImages').count().get()).data().count;
  if (entries.size < total) await pullChanges();
  if (entries.size !== total) {
    if (now - (Number(stored.fullAt) || 0) >= INDEX_REBUILD_COOLDOWN_MS) return rebuildIndex(db, now);
    console.error('gallery index count mismatch; full rebuild deferred', entries.size, total);
  }

  const list = [...entries.values()];
  if (changed) {
    await writeStoredIndex(db, { entries: list, watermark, fullAt: stored.fullAt, checkedAt: now });
  } else {
    await indexRef(db).update({ checkedAt: now, watermark })
      .catch((error) => console.error('gallery index touch failed:', error?.code || '', error?.message || error));
  }
  return list;
}

async function resolveIndex(db) {
  const now = Date.now();
  try {
    const stored = await withTimeout(readStoredIndex(db), 8000, 'gallery index read');
    let entries;
    if (!stored || now - stored.fullAt >= INDEX_FULL_REBUILD_MS) entries = await rebuildIndex(db, now);
    else if (now - stored.checkedAt < INDEX_FRESH_MS) entries = stored.entries;
    else entries = await withTimeout(refreshIndex(db, stored, now), 20000, 'gallery index refresh');
    indexMemory = { at: now, ...makeIndex(entries) };
    return indexMemory;
  } catch (error) {
    if (indexMemory) {
      console.error('gallery index serving stale cache:', error?.code || '', error?.message || error);
      return indexMemory;
    }
    throw error;
  }
}

export async function loadGalleryIndex(db) {
  if (indexMemory && Date.now() - indexMemory.at < INDEX_MEMORY_MS) return indexMemory;
  if (!indexInflight) indexInflight = resolveIndex(db).finally(() => { indexInflight = null; });
  return indexInflight;
}

export async function removeFromGalleryIndex(db, imageIds) {
  indexMemory = null;
  deliveryMemory = null;
  imageDocCache.clear();
  try {
    const stored = await readStoredIndex(db);
    if (!stored) return;
    const gone = new Set(imageIds);
    await writeStoredIndex(db, { ...stored, entries: stored.entries.filter((entry) => !gone.has(entry.id)) });
  } catch (error) {
    console.error('gallery index removal failed:', error?.code || '', error?.message || error);
  }
}

async function loadDeliveryMap(db) {
  const now = Date.now();
  const candidates = [indexMemory, deliveryMemory].filter((memory) => memory && now - memory.at < DELIVERY_MEMORY_MS);
  if (candidates.length) return candidates.sort((a, b) => b.at - a.at)[0].byId;
  if (!deliveryInflight) {
    deliveryInflight = (async () => {
      const stored = await withTimeout(readStoredIndex(db), 8000, 'gallery index read');
      const byId = stored ? makeIndex(stored.entries).byId : new Map();
      deliveryMemory = { at: Date.now(), byId };
      return byId;
    })().finally(() => { deliveryInflight = null; });
  }
  return deliveryInflight;
}

export async function getGalleryImageForDelivery(imageId) {
  if (typeof imageId !== 'string' || !IMAGE_DOC_ID_PATTERN.test(imageId)) return null;
  const cachedImage = readCache(imageDocCache, imageId);
  if (cachedImage) return cachedImage;
  try {
    const byId = await loadDeliveryMap(getServices().db);
    const entry = byId.get(imageId);
    if (entry) return { id: entry.id, publicId: entry.publicId };
  } catch (error) {
    console.error('gallery index unavailable for delivery:', error?.code || '', error?.message || error);
  }
  return getGalleryImage(imageId);
}

function fixedTransformation(variant) {
  if (variant === 'thumb') {
    return [
      { width: 480, crop: 'limit' },
      { quality: 'auto:eco', format: 'jpg' }
    ];
  }
  return [
    { width: 1800, crop: 'limit' },
    { quality: 'auto:good', format: 'jpg' }
  ];
}

export function getSignedThumbUrl(publicId) {
  return cloudinary.url(publicId, {
    type: 'authenticated',
    sign_url: true,
    secure: true,
    resource_type: 'image',
    transformation: fixedTransformation('thumb')
  });
}

export async function getOrCreatePhotoVariantUrl(image, variant) {
  if (!['thumb', 'view'].includes(variant)) throw new Error('Unsupported photo variant');
  const memoryKey = `${image.id}_${variant}_${image.publicId}`;
  const memoryUrl = readCache(variantUrlCache, memoryKey);
  if (memoryUrl) return memoryUrl;
  const signedUrl = cloudinary.url(image.publicId, {
    type: 'authenticated',
    sign_url: true,
    secure: true,
    resource_type: 'image',
    transformation: fixedTransformation(variant)
  });
  writeCache(variantUrlCache, memoryKey, signedUrl, VARIANT_CACHE_MS);
  return signedUrl;
}

function isCloudinaryUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.hostname === 'res.cloudinary.com';
  } catch {
    return false;
  }
}

async function fetchFromCloudinary(url, { maxBytes, accept, allowedTypes, timeoutMs }) {
  if (!isCloudinaryUrl(url)) throw new Error('Image provider URL is not trusted');

  const upstream = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
    headers: { Accept: accept }
  });
  if (!upstream.ok) throw new Error(`Image provider returned ${upstream.status}`);
  if (!isCloudinaryUrl(upstream.url || url)) throw new Error('Image provider returned an untrusted URL');

  const upstreamType = (upstream.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  if (!allowedTypes.includes(upstreamType)) {
    throw new Error('Image provider returned an unexpected image format');
  }

  const contentLength = upstream.headers.get('content-length');
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength) || Number(contentLength) > maxBytes) {
      throw new Error('Image exceeds size limit');
    }
  }
  if (!upstream.body) throw new Error('Image provider returned an empty response');

  const reader = upstream.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error('Image exceeds size limit');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) throw new Error('Image provider returned an empty response');
  return { buffer: Buffer.concat(chunks, totalBytes), contentType: upstreamType };
}

export async function fetchCloudinaryImage(url, maxBytes = MAX_IMAGE_BYTES) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_IMAGE_BYTES) {
    throw new Error('Invalid image size limit');
  }
  const delivered = await fetchFromCloudinary(url, {
    maxBytes,
    accept: 'image/jpeg',
    allowedTypes: JPEG_TYPES,
    timeoutMs: 20000
  });
  return { buffer: delivered.buffer, contentType: 'image/jpeg' };
}

export async function fetchDownloadSource(image) {
  const sourceUrl = cloudinary.url(image.publicId, {
    type: 'authenticated',
    sign_url: true,
    secure: true,
    resource_type: 'image'
  });
  return fetchFromCloudinary(sourceUrl, {
    maxBytes: MAX_ORIGINAL_BYTES,
    accept: 'image/jpeg,image/png,image/webp',
    allowedTypes: ORIGINAL_TYPES,
    timeoutMs: 40000
  });
}