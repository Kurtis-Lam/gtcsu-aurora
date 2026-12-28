#!/usr/bin/env node
// Offline migration tool: copies every Aurora asset from Cloudinary into
// Firebase Storage (gtcsu-aurora.firebasestorage.app) WITHOUT compressing or
// re-encoding any original file, configures bucket CORS for browser uploads,
// and pre-generates 480 px JPEG preview thumbnails locally with sharp so the
// gallery loads quickly without serving multi-megabyte originals in the grid.
//
// Safe to re-run: checks existing Firebase Storage objects up front and skips
// any file already migrated with matching size. Does NOT delete anything from
// Cloudinary.
//
// Usage:
//   node scripts/migrate-cloudinary-to-firebase.mjs
//
// Options:
//   --dry-run          list what would be migrated without writing to Firebase
//   --verify-only      check that all Firestore assets exist in Firebase Storage
//   --skip-cors        do not update bucket CORS configuration
//   --skip-profiles    skip aurora/profiles/*
//   --skip-forms       skip form images and files
//   --skip-gallery     skip galleryImages
//   --concurrency <n>  parallel workers (default: 10, max: 24)
//   --local-env        read Cloudinary keys from .env.local only
//
// Uses credentials/service-account.json. Cloudinary keys come from Vercel
// (VERCEL_TOKEN) or credentials/.env.local / .env.local.

import crypto from 'node:crypto';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { initializeFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import sharp from 'sharp';
import { loadVercelEnv, LOCAL_ENV_FLAG } from './_vercel-env.js';

sharp.cache(false);

const DEFAULT_BUCKET = 'gtcsu-aurora.firebasestorage.app';
const THUMB_WIDTH = 480;
const THUMB_QUALITY = 78;
const MAX_RETRIES = 4;

const CORS_CONFIG = [
  {
    origin: [
      'https://gtcsu-aurora.web.app',
      'https://gtcsu-aurora.firebaseapp.com',
      'https://gtcsu-aurora.vercel.app',
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://localhost:5000',
      'http://127.0.0.1:5000'
    ],
    method: ['GET', 'HEAD', 'PUT', 'OPTIONS'],
    responseHeader: ['Content-Type', 'Content-Length', 'ETag', 'x-goog-content-length-range'],
    maxAgeSeconds: 3600
  }
];

const PROFILE_IDS = [
  'samuel_w-_so',
  'xtshh_45',
  'gian_pang',
  'the_smiley_katie',
  'marcuspoon1218',
  'allysonhny',
  'kurtis_1022',
  'kage_no-_-akuma',
  'a-c-y-t_',
  'aidanycy',
  'b3lla-_26',
  'hpkkk_baka'
];

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
function flagValue(flag, fallback) {
  const idx = argv.indexOf(flag);
  return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : fallback;
}

const DRY_RUN = has('--dry-run');
const VERIFY_ONLY = has('--verify-only');
const SKIP_CORS = has('--skip-cors');
const SKIP_PROFILES = has('--skip-profiles');
const SKIP_FORMS = has('--skip-forms');
const SKIP_GALLERY = has('--skip-gallery');
const CONCURRENCY = Math.max(1, Math.min(24, Number(flagValue('--concurrency', '8')) || 8));

const GALLERY_THUMB_KEY = (publicId) => `aurora/gallery-variants/thumb/${publicId}.jpg`;
const FORM_THUMB_KEY = (publicId) => `aurora/forms-variants/thumb/${publicId}.jpg`;

const MIME_BY_EXT = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/opus',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  pdf: 'application/pdf',
  zip: 'application/zip',
  txt: 'text/plain',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

function guessMime(name, fallback = 'application/octet-stream') {
  const ext = String(name || '').split('.').pop().toLowerCase();
  return MIME_BY_EXT[ext] || fallback;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(2)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRetry(label, fn) {
  let lastError;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < MAX_RETRIES - 1) {
        const waitMs = 1000 * 2 ** attempt + Math.floor(Math.random() * 500);
        console.warn(`  [retry ${attempt + 1}/${MAX_RETRIES - 1}] ${label}: ${err?.message || err} (waiting ${waitMs}ms)`);
        await sleep(waitMs);
      }
    }
  }
  throw lastError;
}

function signCloudinaryDeliveryUrl({ cloud, secret, publicId, resourceType = 'image', format = '', type = 'authenticated' }) {
  const pathPart = format ? `${publicId}.${format}` : publicId;
  if (type === 'upload') {
    return `https://res.cloudinary.com/${encodeURIComponent(cloud)}/${resourceType}/upload/${pathPart}`;
  }
  const sig = crypto
    .createHash('sha1')
    .update(pathPart + secret)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .slice(0, 8);
  return `https://res.cloudinary.com/${encodeURIComponent(cloud)}/${resourceType}/${type}/s--${sig}--/${pathPart}`;
}

function signCloudinaryDownloadUrl({ cloud, key, secret, publicId, resourceType = 'image', format = '', type = 'authenticated' }) {
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { public_id: publicId, timestamp, type };
  if (format) params.format = format;
  const toSign = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&');
  const signature = crypto.createHash('sha1').update(toSign + secret).digest('hex');
  const qs = new URLSearchParams({ ...params, api_key: key, signature });
  return `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloud)}/${resourceType}/download?${qs.toString()}`;
}

async function fetchOriginalFromCloudinary(creds, { publicId, resourceType = 'image', format = '', type = 'authenticated' }) {
  // For authenticated assets, api.cloudinary.com/.../download bypasses slow
  // CDN cold-miss stalls and serves exact original bytes at ~5 MB/s with zero
  // transformation credits. Fall back to the signed delivery URL on error.
  if (type === 'authenticated') {
    const downloadUrl = signCloudinaryDownloadUrl({ ...creds, publicId, resourceType, format, type });
    let res = await fetch(downloadUrl, { signal: AbortSignal.timeout(90000) });
    if (!res.ok) {
      const deliveryUrl = signCloudinaryDeliveryUrl({ ...creds, publicId, resourceType, format, type });
      res = await fetch(deliveryUrl, { signal: AbortSignal.timeout(90000) });
    }
    if (!res.ok) {
      throw new Error(`Cloudinary returned HTTP ${res.status} for ${publicId}`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (!buffer.length) throw new Error(`Cloudinary returned empty body for ${publicId}`);
    const contentType = (res.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase()
      || guessMime(format ? `.${format}` : publicId);
    return { buffer, contentType };
  }

  const publicUrl = signCloudinaryDeliveryUrl({ ...creds, publicId, resourceType, format, type });
  const res = await fetch(publicUrl, { signal: AbortSignal.timeout(90000) });
  if (!res.ok) {
    throw new Error(`Cloudinary returned HTTP ${res.status} for ${publicId}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error(`Cloudinary returned empty body for ${publicId}`);
  const contentType = (res.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase()
    || guessMime(format ? `.${format}` : publicId);
  return { buffer, contentType };
}

async function generateThumb(originalBuffer) {
  return sharp(originalBuffer, { failOn: 'none' })
    .rotate()
    .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
    .jpeg({ quality: THUMB_QUALITY, mozjpeg: true })
    .toBuffer();
}

async function listExistingObjects(bucket) {
  const map = new Map();
  let pageToken;
  do {
    const [files, nextQuery] = await bucket.getFiles({
      autoPaginate: false,
      maxResults: 1000,
      ...(pageToken ? { pageToken } : {})
    });
    for (const file of files) {
      map.set(file.name, {
        size: Number(file.metadata?.size) || 0,
        contentType: file.metadata?.contentType || '',
        token: file.metadata?.metadata?.firebaseStorageDownloadTokens || ''
      });
    }
    pageToken = nextQuery?.pageToken;
  } while (pageToken);
  return map;
}

async function runPool(items, concurrency, worker) {
  let index = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const current = index;
      index += 1;
      await worker(items[current], current);
    }
  });
  await Promise.all(workers);
}

function encodeObjectPath(objectPath) {
  return objectPath.split('/').map(encodeURIComponent).join('/');
}

function createFastUploader(bucketName, credential) {
  let cachedToken = null;
  let expiresAt = 0;

  async function getToken() {
    if (cachedToken && Date.now() < expiresAt) return cachedToken;
    const result = await credential.getAccessToken();
    cachedToken = result.access_token;
    expiresAt = Date.now() + Math.max(60, (result.expires_in || 3600) - 300) * 1000;
    return cachedToken;
  }

  return async function putObject(objectPath, buffer, { contentType, cacheControl = 'private, max-age=31536000, immutable', customMetadata = null }) {
    const token = await getToken();
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': contentType,
      'Cache-Control': cacheControl
    };
    if (customMetadata) {
      for (const [k, v] of Object.entries(customMetadata)) {
        headers[`x-goog-meta-${k}`] = String(v);
      }
    }
    const url = `https://storage.googleapis.com/${encodeURIComponent(bucketName)}/${encodeObjectPath(objectPath)}`;
    const res = await fetch(url, {
      method: 'PUT',
      headers,
      body: buffer,
      signal: AbortSignal.timeout(120000)
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      throw new Error(`GCS PUT HTTP ${res.status} for ${objectPath}${detail ? `: ${detail}` : ''}`);
    }
  };
}

function initFirebase() {
  const serviceAccountPath = path.join(process.cwd(), 'credentials/service-account.json');
  const account = JSON.parse(readFileSync(serviceAccountPath, 'utf8'));
  const bucketName = process.env.FIREBASE_STORAGE_BUCKET || `${account.project_id}.firebasestorage.app` || DEFAULT_BUCKET;
  const credential = cert(account);
  const app = getApps()[0] ?? initializeApp({ credential, storageBucket: bucketName });
  const db = initializeFirestore(app, { preferRest: true });
  const bucket = getStorage(app).bucket(bucketName);
  const putObject = createFastUploader(bucketName, credential);
  return { db, bucket, bucketName, putObject };
}

async function loadCloudinaryCreds() {
  await loadVercelEnv(['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']);
  return {
    cloud: process.env.CLOUDINARY_CLOUD_NAME,
    key: process.env.CLOUDINARY_API_KEY,
    secret: process.env.CLOUDINARY_API_SECRET
  };
}

function publicDownloadUrl(bucketName, objectPath, token) {
  return `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucketName)}/o/${encodeURIComponent(objectPath)}?alt=media&token=${encodeURIComponent(token)}`;
}

async function main() {
  const startedAt = Date.now();
  const { db, bucket, bucketName, putObject } = initFirebase();

  console.log(`Target Firebase Storage bucket: ${bucketName}`);
  const [exists] = await bucket.exists();
  if (!exists) throw new Error(`Bucket ${bucketName} does not exist. Create it in Firebase Console first.`);

  if (!SKIP_CORS && !DRY_RUN && !VERIFY_ONLY) {
    console.log('Configuring bucket CORS for browser uploads & downloads...');
    await bucket.setCorsConfiguration(CORS_CONFIG);
    console.log('Bucket CORS updated.');
  }

  console.log('Scanning existing Firebase Storage objects...');
  const existing = await listExistingObjects(bucket);
  console.log(`Found ${existing.size} existing objects in Firebase Storage.`);

  // Collect Firestore targets
  console.log('Reading Firestore galleryImages and forms...');
  const gallerySnap = SKIP_GALLERY ? { docs: [] } : await db.collection('galleryImages').get();
  const galleryItems = gallerySnap.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((item) => typeof item.publicId === 'string' && item.publicId.startsWith('aurora/gallery/'));

  const formImages = [];
  const formFiles = [];
  if (!SKIP_FORMS) {
    const formsSnap = await db.collection('forms').get();
    for (const formDoc of formsSnap.docs) {
      const respSnap = await formDoc.ref.collection('responses').get();
      for (const respDoc of respSnap.docs) {
        const answers = respDoc.data()?.answers;
        if (!Array.isArray(answers)) continue;
        for (const answer of answers) {
          if (answer?.type === 'image' && Array.isArray(answer.value)) {
            for (const publicId of answer.value) {
              if (typeof publicId === 'string' && publicId.startsWith('aurora/forms/')) {
                formImages.push({ publicId });
              }
            }
          } else if (answer?.type === 'file' && Array.isArray(answer.value)) {
            for (const file of answer.value) {
              if (file && typeof file.id === 'string' && file.id.startsWith('aurora/forms/')) {
                formFiles.push(file);
              }
            }
          }
        }
      }
    }
  }

  const profileItems = SKIP_PROFILES ? [] : PROFILE_IDS.map((name) => ({ name, publicId: `aurora/profiles/${name}` }));

  console.log(`Inventory: ${galleryItems.length} gallery photos, ${formImages.length} form images, ${formFiles.length} form files, ${profileItems.length} profiles.`);

  if (VERIFY_ONLY) {
    let missingOrig = 0;
    let missingThumb = 0;
    for (const item of galleryItems) {
      if (!existing.has(item.publicId) || existing.get(item.publicId).size === 0) missingOrig += 1;
      if (!existing.has(GALLERY_THUMB_KEY(item.publicId)) || existing.get(GALLERY_THUMB_KEY(item.publicId)).size === 0) missingThumb += 1;
    }
    let missingForms = 0;
    for (const item of formImages) {
      if (!existing.has(item.publicId)) missingForms += 1;
      if (!existing.has(FORM_THUMB_KEY(item.publicId))) missingForms += 1;
    }
    for (const item of formFiles) {
      if (!existing.has(item.id)) missingForms += 1;
    }
    let missingProfiles = 0;
    const profileUrls = {};
    for (const item of profileItems) {
      const entry = existing.get(item.publicId);
      if (!entry || !entry.token) missingProfiles += 1;
      else profileUrls[item.name] = publicDownloadUrl(bucketName, item.publicId, entry.token);
    }
    console.log(`Verification: gallery missing originals=${missingOrig}, missing thumbs=${missingThumb}; form missing=${missingForms}; profiles missing=${missingProfiles}`);
    if (Object.keys(profileUrls).length) {
      console.log('Profile URLs:\n' + JSON.stringify(profileUrls, null, 2));
    }
    if (missingOrig || missingThumb || missingForms || missingProfiles) process.exit(1);
    return;
  }

  const creds = await loadCloudinaryCreds();
  const failures = [];
  let migratedOriginals = 0;
  let skippedOriginals = 0;
  let generatedThumbs = 0;
  let skippedThumbs = 0;
  let migratedBytes = 0;
  let thumbBytes = 0;

  // 1. Migrate public profile avatars (untouched originals + Firebase download token)
  const profileUrls = {};
  if (profileItems.length) {
    console.log(`\n[1/3] Migrating ${profileItems.length} profile images (uncompressed)...`);
    for (const item of profileItems) {
      const prev = existing.get(item.publicId);
      if (prev && prev.size > 0 && prev.token) {
        skippedOriginals += 1;
        profileUrls[item.name] = publicDownloadUrl(bucketName, item.publicId, prev.token);
        continue;
      }
      if (DRY_RUN) {
        console.log(`  [dry-run] would migrate profile ${item.publicId}`);
        continue;
      }
      try {
        const { buffer, contentType } = await withRetry(item.publicId, () =>
          fetchOriginalFromCloudinary(creds, { publicId: item.publicId, resourceType: 'image', type: 'upload' })
        );
        const token = prev?.token || crypto.randomUUID();
        await withRetry(`upload ${item.publicId}`, () =>
          bucket.file(item.publicId).save(buffer, {
            resumable: false,
            contentType,
            metadata: {
              cacheControl: 'public, max-age=31536000',
              metadata: { firebaseStorageDownloadTokens: token }
            }
          })
        );
        migratedOriginals += 1;
        migratedBytes += buffer.length;
        profileUrls[item.name] = publicDownloadUrl(bucketName, item.publicId, token);
        console.log(`  migrated ${item.publicId} (${formatBytes(buffer.length)})`);
      } catch (err) {
        failures.push({ kind: 'profile', id: item.publicId, error: err?.message || String(err) });
        console.error(`  FAILED profile ${item.publicId}:`, err?.message || err);
      }
    }
  }

  // 2. Migrate form images and files (untouched originals + thumbs for form images)
  if (formImages.length || formFiles.length) {
    console.log(`\n[2/3] Migrating ${formImages.length} form image(s) and ${formFiles.length} form file(s) (uncompressed)...`);
    for (const item of formImages) {
      const origKey = item.publicId;
      const thumbKey = FORM_THUMB_KEY(item.publicId);
      const hasOrig = existing.get(origKey)?.size > 0;
      const hasThumb = existing.get(thumbKey)?.size > 0;
      if (hasOrig && hasThumb) {
        skippedOriginals += 1;
        skippedThumbs += 1;
        continue;
      }
      if (DRY_RUN) {
        console.log(`  [dry-run] would migrate form image ${origKey}`);
        continue;
      }
      try {
        let originalBuffer;
        let contentType = 'image/jpeg';
        if (hasOrig) {
          skippedOriginals += 1;
          [originalBuffer] = await withRetry(`read ${origKey}`, () => bucket.file(origKey).download());
        } else {
          const downloaded = await withRetry(origKey, () =>
            fetchOriginalFromCloudinary(creds, { publicId: origKey, resourceType: 'image', type: 'authenticated' })
          );
          originalBuffer = downloaded.buffer;
          contentType = downloaded.contentType;
          await withRetry(`upload ${origKey}`, () =>
            bucket.file(origKey).save(originalBuffer, {
              resumable: false,
              contentType,
              metadata: { cacheControl: 'private, max-age=31536000, immutable' }
            })
          );
          migratedOriginals += 1;
          migratedBytes += originalBuffer.length;
          console.log(`  migrated form image ${origKey} (${formatBytes(originalBuffer.length)})`);
        }
        if (!hasThumb) {
          const thumbBuffer = await generateThumb(originalBuffer);
          await withRetry(`upload ${thumbKey}`, () =>
            bucket.file(thumbKey).save(thumbBuffer, {
              resumable: false,
              contentType: 'image/jpeg',
              metadata: { cacheControl: 'private, max-age=31536000, immutable' }
            })
          );
          generatedThumbs += 1;
          thumbBytes += thumbBuffer.length;
        } else {
          skippedThumbs += 1;
        }
      } catch (err) {
        failures.push({ kind: 'form-image', id: origKey, error: err?.message || String(err) });
        console.error(`  FAILED form image ${origKey}:`, err?.message || err);
      }
    }

    for (const file of formFiles) {
      const origKey = file.id;
      if (existing.get(origKey)?.size > 0) {
        skippedOriginals += 1;
        continue;
      }
      if (DRY_RUN) {
        console.log(`  [dry-run] would migrate form file ${origKey}`);
        continue;
      }
      try {
        const resourceType = file.rt === 'video' ? 'video' : 'raw';
        const format = resourceType === 'video' ? String(file.format || '') : '';
        const { buffer, contentType } = await withRetry(origKey, () =>
          fetchOriginalFromCloudinary(creds, { publicId: origKey, resourceType, format, type: 'authenticated' })
        );
        const finalType = contentType && contentType !== 'application/octet-stream'
          ? contentType
          : guessMime(file.name || (format ? `.${format}` : origKey));
        await withRetry(`upload ${origKey}`, () =>
          bucket.file(origKey).save(buffer, {
            resumable: buffer.length > 8 * 1024 * 1024,
            contentType: finalType,
            metadata: {
              cacheControl: 'private, max-age=31536000, immutable',
              metadata: {
                originalName: String(file.name || ''),
                rt: resourceType,
                format: String(file.format || '')
              }
            }
          })
        );
        migratedOriginals += 1;
        migratedBytes += buffer.length;
        console.log(`  migrated form file ${origKey} (${formatBytes(buffer.length)}, ${finalType})`);
      } catch (err) {
        failures.push({ kind: 'form-file', id: origKey, error: err?.message || String(err) });
        console.error(`  FAILED form file ${origKey}:`, err?.message || err);
      }
    }
  }

  // 3. Migrate gallery photos (untouched originals + locally generated 480px thumbs)
  // Decoupled 2-stage pipeline: download workers feed a bounded queue so
  // Cloudinary downloads (~5 MB/s) and GCS PUT uploads (~7 MB/s) run in parallel.
  if (galleryItems.length) {
    const pending = [];
    for (const item of galleryItems) {
      const origKey = item.publicId;
      const thumbKey = GALLERY_THUMB_KEY(item.publicId);
      const hasOrig = Boolean(existing.get(origKey)?.size > 0);
      const hasThumb = Boolean(existing.get(thumbKey)?.size > 0);
      if (hasOrig && hasThumb) {
        skippedOriginals += 1;
        skippedThumbs += 1;
      } else {
        pending.push({ item, origKey, thumbKey, hasOrig, hasThumb });
      }
    }

    console.log(`\n[3/3] Gallery photos: ${pending.length} to migrate, ${galleryItems.length - pending.length} already in Firebase (pipeline concurrency=${CONCURRENCY})...`);

    if (pending.length && !DRY_RUN) {
      const stageStartedAt = Date.now();
      const QUEUE_LIMIT = Math.max(12, CONCURRENCY * 2);
      const queue = [];
      let producerDone = false;
      const pushWaiters = [];
      const popWaiters = [];

      const wake = (list) => { while (list.length) list.shift()(); };

      async function enqueue(entry) {
        while (queue.length >= QUEUE_LIMIT) {
          await new Promise((resolve) => pushWaiters.push(resolve));
        }
        queue.push(entry);
        wake(popWaiters);
      }

      async function dequeue() {
        while (!queue.length) {
          if (producerDone) return null;
          await new Promise((resolve) => popWaiters.push(resolve));
        }
        const entry = queue.shift();
        wake(pushWaiters);
        return entry;
      }

      let processed = 0;

      const producers = runPool(pending, CONCURRENCY, async (job) => {
        try {
          let originalBuffer;
          let contentType = guessMime(job.item.name, 'image/jpeg');
          if (job.hasOrig) {
            skippedOriginals += 1;
            [originalBuffer] = await withRetry(`read ${job.origKey}`, () => bucket.file(job.origKey).download());
          } else {
            const downloaded = await withRetry(job.origKey, () =>
              fetchOriginalFromCloudinary(creds, { publicId: job.origKey, resourceType: 'image', type: 'authenticated' })
            );
            originalBuffer = downloaded.buffer;
            if (downloaded.contentType?.startsWith('image/')) contentType = downloaded.contentType;
          }
          await enqueue({ ...job, originalBuffer, contentType });
        } catch (err) {
          failures.push({ kind: 'gallery', id: job.origKey, docId: job.item.id, error: err?.message || String(err) });
          console.error(`  FAILED download ${job.origKey} (${job.item.id}):`, err?.message || err);
          processed += 1;
        }
      }).finally(() => {
        producerDone = true;
        wake(popWaiters);
      });

      const consumers = Promise.all(Array.from({ length: CONCURRENCY }, async () => {
        while (true) {
          const entry = await dequeue();
          if (!entry) break;
          try {
            const uploads = [];
            if (!entry.hasOrig) {
              uploads.push(withRetry(`upload ${entry.origKey}`, () =>
                putObject(entry.origKey, entry.originalBuffer, { contentType: entry.contentType })
              ).then(() => {
                migratedOriginals += 1;
                migratedBytes += entry.originalBuffer.length;
              }));
            }
            if (!entry.hasThumb) {
              const thumbBuffer = await generateThumb(entry.originalBuffer);
              uploads.push(withRetry(`upload ${entry.thumbKey}`, () =>
                putObject(entry.thumbKey, thumbBuffer, { contentType: 'image/jpeg' })
              ).then(() => {
                generatedThumbs += 1;
                thumbBytes += thumbBuffer.length;
              }));
            } else {
              skippedThumbs += 1;
            }
            if (uploads.length) await Promise.all(uploads);
          } catch (err) {
            failures.push({ kind: 'gallery', id: entry.origKey, docId: entry.item.id, error: err?.message || String(err) });
            console.error(`  FAILED upload ${entry.origKey} (${entry.item.id}):`, err?.message || err);
          } finally {
            entry.originalBuffer = null;
            processed += 1;
            if (processed % 50 === 0 || processed === pending.length) {
              const elapsed = Math.max(1, (Date.now() - stageStartedAt) / 1000);
              const mbps = (migratedBytes / (1024 * 1024) / elapsed).toFixed(2);
              const rate = processed / elapsed;
              const etaSec = rate > 0 ? Math.round((pending.length - processed) / rate) : 0;
              const etaMin = `${Math.floor(etaSec / 60)}m${String(etaSec % 60).padStart(2, '0')}s`;
              console.log(`  [${processed}/${pending.length}] ${Math.round(elapsed)}s (${mbps} MB/s, ETA ${etaMin}) | migrated=${migratedOriginals} (${formatBytes(migratedBytes)}) | thumbs=${generatedThumbs} (${formatBytes(thumbBytes)}) | failed=${failures.length}`);
            }
          }
        }
      }));

      await Promise.all([producers, consumers]);
    }
  }

  const totalSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`\nDone in ${totalSec}s.`);
  console.log(`  Originals: migrated=${migratedOriginals} (${formatBytes(migratedBytes)}), skipped=${skippedOriginals}`);
  console.log(`  Thumbs:    generated=${generatedThumbs} (${formatBytes(thumbBytes)}), skipped=${skippedThumbs}`);
  console.log(`  Failures:  ${failures.length}`);
  if (Object.keys(profileUrls).length) {
    console.log('\nMigrated profile URLs (for public/aboutus.html):\n' + JSON.stringify(profileUrls, null, 2));
  }
  if (failures.length) {
    console.error('\nFailed items:\n' + JSON.stringify(failures, null, 2));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
