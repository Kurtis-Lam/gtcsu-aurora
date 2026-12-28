import { Timestamp } from 'firebase-admin/firestore';
import sharp from 'sharp';
import { getServices, withTimeout } from './firebase.js';
import {
  GALLERY_ID_PATTERN,
  IMAGE_DOC_ID_PATTERN,
  MAX_GALLERY_UPLOAD_BYTES,
  MAX_GALLERY_THUMB_BYTES,
  galleryVariantKey,
  formVariantKey,
  isJpegBuffer,
  safeDispositionFilename
} from './storage-helpers.js';

export { GALLERY_ID_PATTERN, IMAGE_DOC_ID_PATTERN, MAX_GALLERY_UPLOAD_BYTES, MAX_GALLERY_THUMB_BYTES };

sharp.cache(false);
sharp.concurrency(1);

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 40 * 1024 * 1024;
const MAX_PIXELS = 50_000_000;
const IMAGE_DOC_CACHE_MS = 15 * 60 * 1000;
const THUMB_URL_TTL_MS = 2 * 60 * 60 * 1000;
const THUMB_URL_CACHE_MS = 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 12000;
const imageDocCache = new Map();
const thumbUrlCache = new Map();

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

// ------------------------------------------------------ Firebase Storage ----

function isNotFoundError(error) {
  return error?.code === 404 || error?.code === 'STORAGE_NOT_FOUND' || /No such object/i.test(String(error?.message || ''));
}

export async function getSignedThumbUrl(publicId) {
  const key = galleryVariantKey(publicId, 'thumb');
  const cached = readCache(thumbUrlCache, key);
  if (cached) return cached;
  const { bucket } = getServices();
  const [url] = await bucket.file(key).getSignedUrl({
    version: 'v4',
    action: 'read',
    expires: Date.now() + THUMB_URL_TTL_MS
  });
  writeCache(thumbUrlCache, key, url, THUMB_URL_CACHE_MS);
  return url;
}

export async function getSignedThumbUrls(publicIds) {
  const { bucket } = getServices();
  const expires = Date.now() + THUMB_URL_TTL_MS;
  return Promise.all(publicIds.map(async (publicId) => {
    const key = galleryVariantKey(publicId, 'thumb');
    const cached = readCache(thumbUrlCache, key);
    if (cached) return cached;
    const [url] = await bucket.file(key).getSignedUrl({
      version: 'v4',
      action: 'read',
      expires
    });
    writeCache(thumbUrlCache, key, url, THUMB_URL_CACHE_MS);
    return url;
  }));
}

export async function createSignedUploadUrl(objectPath, { contentType, maxBytes, expiresMs = 15 * 60 * 1000 }) {
  const { bucket } = getServices();
  const extensionHeaders = {};
  if (Number.isSafeInteger(maxBytes) && maxBytes > 0) {
    extensionHeaders['x-goog-content-length-range'] = `1,${maxBytes}`;
  }
  const [url] = await bucket.file(objectPath).getSignedUrl({
    version: 'v4',
    action: 'write',
    expires: Date.now() + expiresMs,
    contentType,
    extensionHeaders
  });
  return url;
}

export async function createSignedReadUrl(objectPath, { expiresMs = 5 * 60 * 1000, downloadFilename = null } = {}) {
  const { bucket } = getServices();
  const options = {
    version: 'v4',
    action: 'read',
    expires: Date.now() + expiresMs
  };
  if (downloadFilename) {
    options.responseDisposition = `attachment; filename="${safeDispositionFilename(downloadFilename)}"`;
  }
  const [url] = await bucket.file(objectPath).getSignedUrl(options);
  return url;
}

export async function createGalleryUploadPayload(publicId, contentType) {
  const thumbKey = galleryVariantKey(publicId, 'thumb');
  const [uploadUrl, thumbUploadUrl] = await Promise.all([
    createSignedUploadUrl(publicId, { contentType, maxBytes: MAX_GALLERY_UPLOAD_BYTES }),
    createSignedUploadUrl(thumbKey, { contentType: 'image/jpeg', maxBytes: MAX_GALLERY_THUMB_BYTES })
  ]);
  return {
    publicId,
    uploadUrl,
    contentType,
    maxBytes: MAX_GALLERY_UPLOAD_BYTES,
    thumbUploadUrl,
    thumbContentType: 'image/jpeg',
    thumbMaxBytes: MAX_GALLERY_THUMB_BYTES
  };
}

export async function readStorageObject(objectPath, maxBytes = MAX_IMAGE_BYTES) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_DOWNLOAD_BYTES) {
    throw new Error('Invalid image size limit');
  }
  const { bucket } = getServices();
  const file = bucket.file(objectPath);
  let metadata;
  try {
    [metadata] = await file.getMetadata();
  } catch (error) {
    if (isNotFoundError(error)) {
      const notFound = new Error('Storage object not found');
      notFound.code = 'STORAGE_NOT_FOUND';
      throw notFound;
    }
    throw error;
  }
  const size = Number(metadata?.size) || 0;
  if (size <= 0) throw new Error('Storage object is empty');
  if (size > maxBytes) throw new Error('Image exceeds size limit');
  const [buffer] = await file.download();
  if (!buffer.length) throw new Error('Storage object is empty');
  return {
    buffer,
    contentType: String(metadata?.contentType || 'application/octet-stream').split(';', 1)[0].trim().toLowerCase(),
    size
  };
}

async function renderJpegVariant(originalBuffer, variant) {
  const width = variant === 'thumb' ? 480 : 1800;
  const quality = variant === 'thumb' ? 78 : 84;
  return sharp(originalBuffer, {
    limitInputPixels: MAX_PIXELS,
    failOn: 'none',
    animated: false,
    pages: 1
  })
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize({ width, withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
}

async function getOrCreateVariant(originalKey, variantKey, variant) {
  const { bucket } = getServices();
  try {
    const cached = await readStorageObject(variantKey, MAX_IMAGE_BYTES);
    return { buffer: cached.buffer, contentType: 'image/jpeg' };
  } catch (error) {
    if (!isNotFoundError(error)) throw error;
  }

  const original = await readStorageObject(originalKey, MAX_DOWNLOAD_BYTES);
  const buffer = await renderJpegVariant(original.buffer, variant);

  // Cache the generated derivative back into Firebase Storage so future
  // requests avoid decoding the full-resolution original again.
  await bucket.file(variantKey).save(buffer, {
    resumable: false,
    contentType: 'image/jpeg',
    metadata: { cacheControl: 'private, max-age=31536000, immutable' }
  }).catch((error) => {
    console.warn(`variant cache save failed (${variantKey}):`, error?.message || error);
  });

  return { buffer, contentType: 'image/jpeg' };
}

export async function getGalleryVariant(image, variant) {
  const variantKey = galleryVariantKey(image.publicId, variant);
  return getOrCreateVariant(image.publicId, variantKey, variant);
}

export async function getFormImageVariant(publicId, variant) {
  const variantKey = formVariantKey(publicId, variant);
  return getOrCreateVariant(publicId, variantKey, variant);
}

export async function fetchDownloadSource(image) {
  const original = await readStorageObject(image.publicId, MAX_DOWNLOAD_BYTES);
  if (isJpegBuffer(original.buffer)) {
    return { buffer: original.buffer, contentType: 'image/jpeg' };
  }
  const buffer = await sharp(original.buffer, {
    limitInputPixels: MAX_PIXELS,
    failOn: 'none',
    animated: false,
    pages: 1
  })
    .rotate()
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 95 })
    .toBuffer();
  return { buffer, contentType: 'image/jpeg' };
}

export async function deleteGalleryObjects(publicIds) {
  const { bucket } = getServices();
  const outcome = {};
  const unique = [...new Set(publicIds)].filter((id) => typeof id === 'string' && GALLERY_ID_PATTERN.test(id));
  const CONCURRENCY = 10;
  let index = 0;

  async function worker() {
    while (index < unique.length) {
      const publicId = unique[index];
      index += 1;
      const keys = [publicId, galleryVariantKey(publicId, 'thumb'), galleryVariantKey(publicId, 'view')];
      try {
        await Promise.all(keys.map((key) => bucket.file(key).delete({ ignoreNotFound: true })));
        thumbUrlCache.delete(galleryVariantKey(publicId, 'thumb'));
        outcome[publicId] = 'deleted';
      } catch (error) {
        console.error(`delete storage object failed (${publicId}):`, error?.message || error);
        outcome[publicId] = 'error';
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, unique.length) }, worker));
  return outcome;
}

export async function deleteFormStoragePrefix(prefix) {
  const { bucket } = getServices();
  const prefixes = [
    prefix,
    `aurora/forms-variants/thumb/${prefix}`,
    `aurora/forms-variants/view/${prefix}`
  ];
  for (const item of prefixes) {
    await bucket.deleteFiles({ prefix: item, force: true });
  }
}
