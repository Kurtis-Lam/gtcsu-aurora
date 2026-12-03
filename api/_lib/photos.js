import { v2 as cloudinary } from 'cloudinary';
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
const IMAGE_DOC_CACHE_MS = 60 * 1000;
const VARIANT_CACHE_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 2000;
const imageDocCache = new Map();
const variantUrlCache = new Map();

const INDEX_COLLECTION = 'apiCache';
const INDEX_DOC_ID = 'galleryIndex';
const INDEX_MEMORY_MS = 5 * 60 * 1000;
const INDEX_STORE_MS = 30 * 60 * 1000;
const INDEX_MAX_BYTES = 800 * 1024;
let indexMemory = null;
let indexInflight = null;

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
  if (!IMAGE_DOC_ID_PATTERN.test(document.id) || typeof data.publicId !== 'string' || !GALLERY_ID_PATTERN.test(data.publicId)) return null;
  return {
    id: document.id,
    publicId: data.publicId,
    name: safeString(data.name, 200, 'photo'),
    title: safeString(data.title, 200, 'Untitled'),
    folderId: safeString(data.folderId, 128) || null,
    folderPath: safeString(data.folderPath, 300, 'Uncategorized'),
    bytes: Number.isSafeInteger(data.bytes) && data.bytes > 0 ? data.bytes : 0,
    createdAt: typeof data.createdAt?.toMillis === 'function' ? data.createdAt.toMillis() : 0
  };
}

function makeIndex(images) {
  return { images, byId: new Map(images.map((image) => [image.id, image])) };
}

async function readStoredIndex(db, now) {
  const stored = await db.collection(INDEX_COLLECTION).doc(INDEX_DOC_ID).get();
  if (!stored.exists) return null;
  const data = stored.data() || {};
  if (!Array.isArray(data.images) || !Number.isFinite(data.builtAt) || now - data.builtAt >= INDEX_STORE_MS) return null;
  try {
    const aggregate = await db.collection('galleryImages').count().get();
    if (aggregate.data().count !== data.count) return null;
  } catch (error) {
    console.error('gallery index count check failed:', error?.code || '', error?.message || error);
  }
  return data.images;
}

async function rebuildIndex(db, now) {
  const snapshot = await withTimeout(db.collection('galleryImages').get(), 10000, 'gallery listing');
  const images = snapshot.docs.flatMap((document) => {
    const entry = toIndexEntry(document);
    return entry ? [entry] : [];
  });
  if (Buffer.byteLength(JSON.stringify(images), 'utf8') < INDEX_MAX_BYTES) {
    try {
      await db.collection(INDEX_COLLECTION).doc(INDEX_DOC_ID).set({ builtAt: now, count: snapshot.size, images });
    } catch (error) {
      console.error('gallery index store failed:', error?.code || '', error?.message || error);
    }
  }
  return images;
}

async function resolveIndex(db) {
  const now = Date.now();
  try {
    const stored = await withTimeout(readStoredIndex(db, now), 8000, 'gallery index read');
    const images = stored || await rebuildIndex(db, now);
    indexMemory = { at: now, ...makeIndex(images) };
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

export async function invalidateGalleryIndex(db) {
  indexMemory = null;
  imageDocCache.clear();
  try {
    await db.collection(INDEX_COLLECTION).doc(INDEX_DOC_ID).delete();
  } catch (error) {
    console.error('gallery index invalidation failed:', error?.code || '', error?.message || error);
  }
}

export async function getGalleryImageForDelivery(imageId) {
  if (typeof imageId !== 'string' || !IMAGE_DOC_ID_PATTERN.test(imageId)) return null;
  const cachedImage = readCache(imageDocCache, imageId);
  if (cachedImage) return cachedImage;
  try {
    const index = await loadGalleryIndex(getServices().db);
    const entry = index.byId.get(imageId);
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

export async function fetchCloudinaryImage(url, maxBytes = MAX_IMAGE_BYTES) {
  if (!isCloudinaryUrl(url)) throw new Error('Image provider URL is not trusted');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_IMAGE_BYTES) {
    throw new Error('Invalid image size limit');
  }

  const upstream = await fetch(url, {
    signal: AbortSignal.timeout(20000),
    redirect: 'error',
    headers: { Accept: 'image/jpeg' }
  });
  if (!upstream.ok) throw new Error(`Image provider returned ${upstream.status}`);
  if (!isCloudinaryUrl(upstream.url || url)) throw new Error('Image provider returned an untrusted URL');

  const upstreamType = (upstream.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  if (upstreamType !== 'image/jpeg' && upstreamType !== 'image/jpg') {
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
  return { buffer: Buffer.concat(chunks, totalBytes), contentType: 'image/jpeg' };
}

export async function fetchDownloadSource(image) {
  const sourceUrl = cloudinary.url(image.publicId, {
    type: 'authenticated',
    sign_url: true,
    secure: true,
    resource_type: 'image',
    transformation: [
      { width: 3000, crop: 'limit' },
      { quality: 95, format: 'jpg' }
    ]
  });
  return fetchCloudinaryImage(sourceUrl);
}